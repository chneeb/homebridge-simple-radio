import {
  connect,
  discover,
  TimingServer,
  toTarget,
  type AirPlayDiscoveryResult,
  type AirPlaySession,
  type AirPlayTarget,
  type AudioPlayback,
} from '@apple-protocols/airplay';
import { reporter } from '@apple-protocols/core';
import { Plist } from '@apple-protocols/core/encoding';
import type { AirPlayAdapter, DiscoveredTarget, Playback, PlayOptions, ReceiverCommand, TargetSelector } from '../adapter.js';
import { Mp3RadioSource } from './mp3-radio-source.js';

export type AdapterLog = {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  debug(msg: string): void;
};

export type AirPlay2AdapterOptions = {
  readonly log: AdapterLog;
  /** 0–100; 0 mutes. Mapped onto AirPlay's -30…0 dB range. Default 35. */
  readonly volume?: number;
  /** Time allowed for TCP + pairing with the receiver. Default 10 s. */
  readonly connectTimeoutMs?: number;
  /** Linear gain on the decoded audio, 0–1. For silent testing only. Default 1. */
  readonly gain?: number;
};

/** DACP-style values and MediaRemote command numbers that end a live stream (pause, play/pause, stop). */
const STOP_COMMANDS = new Set(['paus', 'pause', 'stop', 'playpause']);
const STOP_MODERN_COMMANDS = new Set([1, 2, 3]);
/**
 * MediaRemote NextTrack (4) / PreviousTrack (5), or a DACP-style value ("nextitem", "previtem" and
 * abbreviations: a HomePod mini sends "nitm"/4 for "Hey Siri, next", like "paus" for pause). Skip-by-seconds commands are not skips.
 */
function skipCommand(value: string, modern: number): ReceiverCommand | undefined {
  if (modern === 4) return 'next';
  if (modern === 5) return 'previous';
  if (/^(next|nxt|nitm)/i.test(value)) return 'next';
  if (/^(prev|prv|pitm)/i.test(value)) return 'previous';
  return undefined;
}

/** Same cadence as the library's keepalive on the audio session. */
const PARENT_KEEPALIVE_MS = 2000;
/** Pause commands this soon after a stream starts are not from the user. */
const STARTUP_COMMAND_GRACE_MS = 3000;

/** How long a discovered address is trusted before rediscovering. HomePods keep DHCP leases for long. */
const TARGET_CACHE_MS = 30 * 60_000;

/**
 * AirPlay 2 via @apple-protocols/airplay: MP3 stream → PCM → HomePod.
 * Each play() opens its own AirPlay session (transient pairing, NTP timing).
 */
export class AirPlay2Adapter implements AirPlayAdapter {
  readonly #log: AdapterLog;
  readonly #volumeDb: number;
  readonly #connectTimeoutMs: number;
  readonly #gain: number;
  readonly #active = new Set<AirPlay2Playback>();
  /** Playbacks by the logger id their sessions log under, to route receiver commands. */
  readonly #byLogId = new Map<string, AirPlay2Playback>();
  #playSeq = 0;
  #cache = new Map<string, { target: AirPlayTarget; name: string; at: number }>();

  constructor(options: AirPlay2AdapterOptions) {
    this.#log = options.log;
    this.#volumeDb = volumeToDb(options.volume ?? 35);
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.#gain = options.gain ?? 1;

    // The library is silent by default; route its warnings and errors into the Homebridge log.
    reporter.setSink(entry => {
      // Receiver commands (e.g. from "Hey Siri, stop") only reach us through the log: the
      // library keeps an audio session's event channel private.
      if (entry.args[1] === 'Received command:' && entry.deviceId) {
        this.#onReceiverCommand(entry.deviceId, entry.args[2], entry.args[3]);
        return;
      }
      const msg = `[airplay] ${entry.args.map(a => (a instanceof Error ? a.message : String(a))).join(' ')}`;
      // The library tries to send TEARDOWN on a connection that stop() or a receiver takeover
      // already closed. Expected; real failures surface through Playback.ended.
      if (msg.includes('Cannot write to a disconnected connection')) this.#log.debug(msg);
      else if (entry.group === 'error') this.#log.error(msg);
      else if (entry.group === 'warn') this.#log.warn(msg);
      else this.#log.debug(msg);
    }, { silenceConsole: true, groups: ['error', 'warn', 'info', 'net'] });
  }

  async discoverTargets(): Promise<DiscoveredTarget[]> {
    const results = await discover({ useCache: false });
    const now = Date.now();
    for (const r of results) this.#cache.set(cacheKey(displayName(r)), { target: toTarget(r), name: displayName(r), at: now });
    return results.map(r => ({
      id: r.id,
      name: displayName(r),
      address: r.address,
      ...(r.txt.model && { model: r.txt.model }),
    }));
  }

  async play(selector: TargetSelector, url: string, options: PlayOptions = {}): Promise<Playback> {
    const { signal, onCommand } = options;
    const source = new Mp3RadioSource({ url, gain: this.#gain, log: m => this.#log.debug(`[stream] ${m}`) });
    const timing = new TimingServer();
    let session: AirPlaySession | undefined;
    const onAbort = () => void source.stop();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      // 1. The stream first: a broken URL must not take over (and interrupt) the HomePod.
      await source.start();
      signal?.throwIfAborted();

      // 2. Then the receiver. A cached address that stopped answering gets one rediscovery.
      await timing.listen();
      const logId = `simple-radio#${++this.#playSeq}`;
      session = await this.#connectWithRetry(selector, timing, logId, signal);
      this.#keepParentAlive(session);
      signal?.throwIfAborted();

      // 3. Stream.
      const audio = await session.streamAudio(source, { volumeDb: this.#volumeDb });
      const playback = new AirPlay2Playback(session, audio, source, timing, url, onCommand, () => {
        this.#active.delete(playback);
        this.#byLogId.delete(logId);
      });
      this.#active.add(playback);
      this.#byLogId.set(logId, playback);
      return playback;
    } catch (err) {
      await source.stop();
      await session?.close().catch(() => {});
      timing.close();
      throw err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#active].map(p => p.stop()));
    reporter.clearSink();
  }

  /**
   * "Hey Siri, stop" (or pause from Control Center) does not stop AirPlay audio on the HomePod:
   * it sends the sender a media command, e.g.
   *   { type: 'sendMediaRemoteCommand', value: 'paus', modernMediaRemoteCommand: '1', params: {…} }
   * A live radio cannot pause, so pause, stop and play/pause all stop the stream.
   */
  #onReceiverCommand(logId: string, type: unknown, data: unknown): void {
    const playback = this.#byLogId.get(logId);
    if (type !== 'sendMediaRemoteCommand') {
      this.#log.debug(`HomePod command ${String(type)} for ${playback?.url ?? logId}: ${describePlist(data)}`);
      return;
    }
    const d = (data ?? {}) as Record<string, unknown>;
    const value = String(d.value ?? '');
    const modern = Number(d.modernMediaRemoteCommand);
    const isStop = STOP_COMMANDS.has(value) || STOP_MODERN_COMMANDS.has(modern);
    const skip = skipCommand(value, modern);
    const label = `${value || '?'}/${Number.isNaN(modern) ? '?' : modern}`;
    if (!playback) {
      this.#log.debug(`HomePod media command ${label} for a finished session; ignored`);
    } else if (skip) {
      this.#log.info(`HomePod asked for ${skip} (${label})`);
      playback.command(skip);
    } else if (!isStop) {
      // e.g. "dvlc" (device volume changed) when the volume is adjusted: nothing to do.
      this.#log.debug(`HomePod media command ${label} ignored (only stop/pause is supported)`);
    } else if (playback.ageMs < STARTUP_COMMAND_GRACE_MS) {
      // Right after a session starts (notably during a station switch) the HomePod sends a pause
      // that is not from the user; observed in testing.
      this.#log.info(`HomePod media command ${label} ignored: stream started ${playback.ageMs} ms ago`);
    } else {
      this.#log.info(`HomePod asked to ${label} (e.g. "Hey Siri, stop"): stopping ${playback.url}`);
      void playback.stopByReceiver();
    }
  }

  /**
   * The audio stream runs on a child session that sends its own /feedback keepalive, but it ends
   * when the parent session from connect() ends — and the parent sends none. The HomePod closes
   * that idle connection after ~90–100 s, taking the stream with it. Keep the parent alive the
   * same way: POST /feedback every 2 s until the session ends.
   */
  #keepParentAlive(session: AirPlaySession): void {
    let first = true;
    let failures = 0;
    const timer = setInterval(async () => {
      try {
        const res = await session.control.feedback();
        if (first) {
          first = false;
          this.#log.debug(`Parent session keepalive: HomePod answered ${res.status}`);
        }
        failures = 0;
      } catch (err) {
        if (session.signal.aborted) return;
        if (++failures === 3) this.#log.warn(`Parent session keepalive failing: ${(err as Error).message}`);
      }
    }, PARENT_KEEPALIVE_MS);
    session.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  }

  async #connectWithRetry(selector: TargetSelector, timing: TimingServer, logId: string, signal?: AbortSignal): Promise<AirPlaySession> {
    const first = await this.#resolve(selector, false);
    try {
      return await this.#connect({ ...first.target, id: logId }, first.name, timing, signal);
    } catch (err) {
      if (signal?.aborted || selector.address) throw err;
      this.#log.debug(`Connecting to ${first.name} at ${first.target.address} failed (${(err as Error).message}); rediscovering`);
      const fresh = await this.#resolve(selector, true);
      if (fresh.target.address === first.target.address) throw err;
      return this.#connect({ ...fresh.target, id: logId }, fresh.name, timing, signal);
    }
  }

  async #connect(target: AirPlayTarget, name: string, timing: TimingServer, signal?: AbortSignal): Promise<AirPlaySession> {
    // connect()'s signal ends the whole session when aborted, not just the handshake: the
    // timeout must be a timer that is cleared once connected.
    const sessionAbort = new AbortController();
    const onAbort = () => sessionAbort.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; sessionAbort.abort(); }, this.#connectTimeoutMs);
    try {
      return await connect(target, { timing, signal: sessionAbort.signal });
    } catch (err) {
      if (timedOut) throw new Error(`${name} (${target.address}) did not answer within ${this.#connectTimeoutMs / 1000}s`);
      throw new Error(`Could not connect to ${name} (${target.address}): ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async #resolve(selector: TargetSelector, refresh: boolean): Promise<{ target: AirPlayTarget; name: string }> {
    if (selector.address) {
      return { target: { address: selector.address, port: 7000, ...(selector.name && { id: selector.name }) }, name: selector.name ?? selector.address };
    }
    const name = selector.name!;
    const cached = this.#cache.get(cacheKey(name));
    if (!refresh && cached && Date.now() - cached.at < TARGET_CACHE_MS) return cached;

    const found = await this.discoverTargets();
    const hit = this.#cache.get(cacheKey(name));
    if (!hit) {
      const list = found.map(t => `${t.name} (${t.address})`).join(', ') || 'none';
      throw new Error(`AirPlay receiver "${name}" not found. Visible receivers: ${list}`);
    }
    return hit;
  }
}

class AirPlay2Playback implements Playback {
  readonly ended: Promise<void>;
  readonly url: string;
  readonly #onCommand?: (command: ReceiverCommand) => void;
  readonly #session: AirPlaySession;
  readonly #audio: AudioPlayback;
  readonly #source: Mp3RadioSource;
  readonly #timing: TimingServer;
  readonly #startedAt = Date.now();
  #stopping = false;

  constructor(
    session: AirPlaySession,
    audio: AudioPlayback,
    source: Mp3RadioSource,
    timing: TimingServer,
    url: string,
    onCommand: ((command: ReceiverCommand) => void) | undefined,
    onDone: () => void,
  ) {
    this.url = url;
    this.#onCommand = onCommand;
    this.#session = session;
    this.#audio = audio;
    this.#source = source;
    this.#timing = timing;

    const cleanup = async () => {
      onDone();
      await source.stop();
      await session.close().catch(() => {});
      timing.close();
    };
    this.ended = audio.ended.then(
      async () => {
        await cleanup();
        if (!this.#stopping) throw new Error('Stream ended (the station closed the connection)');
      },
      async err => {
        await cleanup();
        if (this.#stopping) return;
        const reason = session.closeReason === 'remote'
          ? 'the HomePod closed the connection (another device may have taken over)'
          : session.closeReason === 'timeout'
            ? 'the HomePod stopped answering'
            : (err as Error).message;
        throw new Error(reason);
      },
    );
    this.ended.catch(() => {}); // RadioManager listens; avoid unhandled rejections before it does
  }

  command(command: ReceiverCommand): void {
    if (!this.#stopping) this.#onCommand?.(command);
  }

  get ageMs(): number {
    return Date.now() - this.#startedAt;
  }

  /** The receiver asked us to stop: end normally (ended resolves), so the switch turns off without an error. */
  async stopByReceiver(): Promise<void> {
    await this.stop();
  }

  async stop(): Promise<void> {
    if (!this.#stopping) {
      this.#stopping = true;
      this.#audio.stop();
      await this.#session.close().catch(() => {});
    }
    await this.ended.catch(() => {});
  }
}

/** 0–100 % → AirPlay dB: 0 mutes (-144), 1–100 maps linearly onto -30…0 like iOS. */
export function volumeToDb(volume: number): number {
  const v = Math.min(100, Math.max(0, volume));
  return v === 0 ? -144 : -30 + (30 * v) / 100;
}

/** Compact JSON of a plist value; nested binary plists are decoded, other binary data shown as hex. */
function describePlist(value: unknown): string {
  const seen = (v: unknown, depth: number): unknown => {
    if (depth > 6) return '…';
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
      const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      if (Buffer.from(bytes.subarray(0, 8)).toString('latin1') === 'bplist00') {
        try { return { bplist: seen(Plist.parse(bytes.slice().buffer), depth + 1) }; } catch { /* fall through */ }
      }
      return `<${bytes.length} bytes ${Buffer.from(bytes.subarray(0, 48)).toString('hex')}${bytes.length > 48 ? '…' : ''}>`;
    }
    if (typeof v === 'bigint') return v.toString();
    if (Array.isArray(v)) return v.map(x => seen(x, depth + 1));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, seen(x, depth + 1)]));
    }
    return v;
  };
  try { return JSON.stringify(seen(value, 0)); } catch { return String(value); }
}

function displayName(result: AirPlayDiscoveryResult): string {
  // fqdn looks like "Living-Room._airplay._tcp.local"; fall back to the host name.
  const instance = result.fqdn.includes('._airplay.') ? result.fqdn.split('._airplay.')[0]! : result.id;
  return instance.replace(/\.local\.?$/, '');
}

function cacheKey(name: string): string {
  return name.toLowerCase().replace(/\.local\.?$/, '');
}
