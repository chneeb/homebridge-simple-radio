import { EventEmitter } from 'node:events';
import type { AirPlayAdapter, Playback, ReceiverCommand, TargetSelector } from './adapter.js';
import type { StationConfig } from './config.js';

type Events = {
  /** The active station changed: its id, or undefined when nothing plays. */
  change: [activeStationId: string | undefined];
};

export type ManagerLog = {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  debug(msg: string): void;
};

/**
 * Playback state for one receiver. All operations run one at a time in request order, so
 * concurrent Siri/Home requests cannot interleave. Invariants:
 * - at most one station is active;
 * - `activeStationId` is only set after the adapter reported a successful start;
 * - stopping a station that is not active does nothing (a stale switch never stops another one);
 * - a start that is superseded by a later start before it runs is skipped;
 * - "next"/"previous" from the receiver cycle through `stations` in config order, wrapping around;
 * - switching is make-before-break: the new station is started first and the old one stopped
 *   after, so a station that fails to start leaves the current one playing.
 *
 * "Active" means this plugin started it and has not seen it end. If someone takes the HomePod
 * over from another device, the adapter's `ended` settles and the station turns off.
 */
export class RadioManager extends EventEmitter<Events> {
  readonly #adapter: AirPlayAdapter;
  readonly #target: TargetSelector;
  readonly #log: ManagerLog;
  readonly #stations: readonly StationConfig[];
  readonly #shutdown = new AbortController();
  #queue: Promise<unknown> = Promise.resolve();
  #active?: { station: StationConfig; playback: Playback };
  #startSeq = 0;
  /** The playback being replaced while a new start is in flight; its takeover end is expected. */
  #replacing?: Playback;

  constructor(adapter: AirPlayAdapter, target: TargetSelector, log: ManagerLog, stations: readonly StationConfig[] = []) {
    super();
    this.#adapter = adapter;
    this.#target = target;
    this.#log = log;
    this.#stations = stations;
  }

  get activeStationId(): string | undefined {
    return this.#active?.station.id;
  }

  /** Plays `station`, replacing whatever plays. Rejects when it could not be started. */
  start(station: StationConfig): Promise<void> {
    const seq = ++this.#startSeq;
    return this.#enqueue(async () => {
      if (seq !== this.#startSeq) {
        this.#log.debug(`Skipping start of ${station.name}: superseded by a newer request`);
        return;
      }
      if (this.#active?.station.id === station.id) return;

      const previous = this.#active;
      this.#log.info(previous ? `Switching from ${previous.station.name} to ${station.name}` : `Starting ${station.name}`);
      this.#replacing = previous?.playback;
      let playback: Playback;
      try {
        playback = await this.#adapter.play(this.#target, station.url, {
          signal: this.#shutdown.signal,
          onCommand: command => this.#onReceiverCommand(station, command),
        });
      } finally {
        this.#replacing = undefined;
      }
      if (this.#shutdown.signal.aborted) {
        await playback.stop();
        return;
      }
      // The receiver may already have dropped the previous session on takeover; stop it anyway.
      const old = this.#active;
      this.#active = { station, playback };
      this.#watch(station, playback);
      if (old) {
        await old.playback.stop().catch(err => this.#log.warn(`Stopping ${old.station.name} failed: ${(err as Error).message}`));
      }
      this.emit('change', station.id);
    });
  }

  /** Stops `stationId` if it is the active station; otherwise does nothing. */
  stop(stationId: string): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#active?.station.id !== stationId) return;
      await this.#stopActive();
    });
  }

  /** Stops playback and refuses further requests. */
  shutdown(): Promise<void> {
    this.#shutdown.abort(new Error('Shutting down'));
    return this.#enqueue(() => this.#stopActive(), true);
  }

  /** "next"/"previous" from the receiver while `from` is playing: move to the neighbouring station. */
  #onReceiverCommand(from: StationConfig, command: ReceiverCommand): void {
    if (this.#active?.station.id !== from.id) return; // stale: that station no longer plays
    const index = this.#stations.findIndex(s => s.id === from.id);
    if (index === -1 || this.#stations.length < 2) {
      this.#log.info(`"${command}" ignored: no other station to switch to`);
      return;
    }
    const step = command === 'next' ? 1 : -1;
    const to = this.#stations[(index + step + this.#stations.length) % this.#stations.length]!;
    this.#log.info(`Receiver asked for ${command}: ${from.name} → ${to.name}`);
    this.start(to).catch(err => this.#log.error(`Could not switch to ${to.name}: ${(err as Error).message}`));
  }

  #enqueue(task: () => Promise<void>, evenIfShutdown = false): Promise<void> {
    const run = async () => {
      if (this.#shutdown.signal.aborted && !evenIfShutdown) throw new Error('Radio is shutting down');
      await task();
    };
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #stopActive(): Promise<void> {
    const active = this.#active;
    if (!active) return;
    this.#active = undefined;
    this.#log.info(`Stopping ${active.station.name}`);
    try {
      await active.playback.stop();
    } catch (err) {
      this.#log.warn(`Stopping ${active.station.name} failed: ${(err as Error).message}`);
    }
    this.emit('change', undefined);
  }

  #watch(station: StationConfig, playback: Playback): void {
    const onEnd = (err?: Error) => {
      if (this.#active?.playback !== playback) return; // stopped or replaced by us
      this.#active = undefined;
      if (this.#replacing === playback) this.#log.debug(`${station.name} ended while being replaced`);
      else if (err) this.#log.error(`${station.name} stopped: ${err.message}`);
      else this.#log.info(`${station.name} stopped on the receiver`);
      this.emit('change', undefined);
    };
    playback.ended.then(() => onEnd(), err => onEnd(err as Error));
  }
}
