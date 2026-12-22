import type { AirPlayAdapter, DiscoveredTarget, Playback, PlayOptions, ReceiverCommand, TargetSelector } from './adapter.js';

export type MockAdapterOptions = {
  /** Simulated time to open the stream and connect. Default 300 ms. */
  readonly startDelayMs?: number;
  /** URLs containing this text fail to start, to try out error handling. Default "fail". */
  readonly failUrlsContaining?: string;
  readonly log?: (msg: string) => void;
};

/** Plays nothing; logs what a real adapter would do. Lets the HomeKit side be tested without audio. */
export class MockAirPlayAdapter implements AirPlayAdapter {
  readonly #opt: Required<Omit<MockAdapterOptions, 'log'>>;
  readonly #log: (msg: string) => void;
  readonly #active = new Set<MockPlayback>();

  constructor(options: MockAdapterOptions = {}) {
    this.#opt = {
      startDelayMs: options.startDelayMs ?? 300,
      failUrlsContaining: options.failUrlsContaining ?? 'fail',
    };
    this.#log = options.log ?? (() => {});
  }

  /** Running playbacks, for tests. */
  get active(): ReadonlySet<MockPlayback> {
    return this.#active;
  }

  async discoverTargets(): Promise<DiscoveredTarget[]> {
    return [{ id: 'mock-homepod', name: 'Mock HomePod', address: '127.0.0.1', model: 'AudioAccessory5,1' }];
  }

  async play(target: TargetSelector, url: string, options: PlayOptions = {}): Promise<Playback> {
    const where = target.name ?? target.address;
    this.#log(`[mock] opening ${url} for ${where}`);
    await delay(this.#opt.startDelayMs, options.signal);
    if (this.#opt.failUrlsContaining && url.includes(this.#opt.failUrlsContaining)) {
      throw new Error(`[mock] simulated failure for ${url}`);
    }
    const playback = new MockPlayback(url, options.onCommand, () => {
      this.#active.delete(playback);
      this.#log(`[mock] stopped ${url} on ${where}`);
    });
    this.#active.add(playback);
    this.#log(`[mock] playing ${url} on ${where} (no audio)`);
    return playback;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#active].map(p => p.stop()));
  }
}

export class MockPlayback implements Playback {
  readonly url: string;
  readonly ended: Promise<void>;
  #resolve!: () => void;
  #reject!: (err: Error) => void;
  #done = false;
  readonly #onDone: () => void;
  readonly #onCommand?: (command: ReceiverCommand) => void;

  constructor(url: string, onCommand: ((command: ReceiverCommand) => void) | undefined, onDone: () => void) {
    this.url = url;
    this.#onCommand = onCommand;
    this.#onDone = onDone;
    this.ended = new Promise<void>((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    this.ended.catch(() => {}); // callers may not listen
  }

  async stop(): Promise<void> {
    if (this.#done) return;
    this.#done = true;
    this.#onDone();
    this.#resolve();
  }

  /** Simulates the receiver sending "next" or "previous". */
  command(command: ReceiverCommand): void {
    if (!this.#done) this.#onCommand?.(command);
  }

  /** Simulates the stream or session dying on its own. */
  fail(error = new Error('[mock] stream failed')): void {
    if (this.#done) return;
    this.#done = true;
    this.#onDone();
    this.#reject(error);
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}
