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
import type { AirPlayAdapter, DiscoveredTarget, Playback, TargetSelector } from '../adapter.js';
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
  #cache = new Map<string, { target: AirPlayTarget; name: string; at: number }>();

  constructor(options: AirPlay2AdapterOptions) {
    this.#log = options.log;
    this.#volumeDb = volumeToDb(options.volume ?? 35);
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.#gain = options.gain ?? 1;

    // The library is silent by default; route its warnings and errors into the Homebridge log.
    reporter.setSink(entry => {
      const msg = `[airplay] ${entry.args.map(a => (a instanceof Error ? a.message : String(a))).join(' ')}`;
      // The library tries to send TEARDOWN on a connection that stop() or a receiver takeover
      // already closed. Expected; real failures surface through Playback.ended.
      if (msg.includes('Cannot write to a disconnected connection')) this.#log.debug(msg);
      else if (entry.group === 'error') this.#log.error(msg);
      else if (entry.group === 'warn') this.#log.warn(msg);
      else this.#log.debug(msg);
    }, { silenceConsole: true, groups: ['error', 'warn', 'info'] });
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

  async play(selector: TargetSelector, url: string, options: { signal?: AbortSignal } = {}): Promise<Playback> {
    const { signal } = options;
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
      session = await this.#connectWithRetry(selector, timing, signal);
      signal?.throwIfAborted();

      // 3. Stream.
      const audio = await session.streamAudio(source, { volumeDb: this.#volumeDb });
      const playback = new AirPlay2Playback(session, audio, source, timing, () => this.#active.delete(playback));
      this.#active.add(playback);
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

  async #connectWithRetry(selector: TargetSelector, timing: TimingServer, signal?: AbortSignal): Promise<AirPlaySession> {
    const first = await this.#resolve(selector, false);
    try {
      return await this.#connect(first.target, first.name, timing, signal);
    } catch (err) {
      if (signal?.aborted || selector.address) throw err;
      this.#log.debug(`Connecting to ${first.name} at ${first.target.address} failed (${(err as Error).message}); rediscovering`);
      const fresh = await this.#resolve(selector, true);
      if (fresh.target.address === first.target.address) throw err;
      return this.#connect(fresh.target, fresh.name, timing, signal);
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
  readonly #session: AirPlaySession;
  readonly #audio: AudioPlayback;
  readonly #source: Mp3RadioSource;
  readonly #timing: TimingServer;
  #stopping = false;

  constructor(session: AirPlaySession, audio: AudioPlayback, source: Mp3RadioSource, timing: TimingServer, onDone: () => void) {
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
        const reason = session.closeReason === 'remote' ? 'the HomePod ended the session (another device may have taken over)' : (err as Error).message;
        throw new Error(reason);
      },
    );
    this.ended.catch(() => {}); // RadioManager listens; avoid unhandled rejections before it does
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

function displayName(result: AirPlayDiscoveryResult): string {
  // fqdn looks like "Living-Room._airplay._tcp.local"; fall back to the host name.
  const instance = result.fqdn.includes('._airplay.') ? result.fqdn.split('._airplay.')[0]! : result.id;
  return instance.replace(/\.local\.?$/, '');
}

function cacheKey(name: string): string {
  return name.toLowerCase().replace(/\.local\.?$/, '');
}
