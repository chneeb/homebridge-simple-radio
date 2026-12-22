import { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE, type AudioSource } from '@apple-protocols/airplay';
import { MPEGDecoder } from 'mpg123-decoder';
import { PcmFifo } from './pcm-fifo.js';
import { LinearResampler } from './resampler.js';

const FRAME_SIZE = 2 * AUDIO_CHANNELS; // s16 stereo
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export type Mp3RadioSourceOptions = {
  readonly url: string;
  /** Seconds of audio to collect before start() resolves. Default 2. */
  readonly prebufferSeconds?: number;
  /** After an underrun, seconds to collect again before audio resumes. Default 1. */
  readonly rebufferSeconds?: number;
  /**
   * Above this, the oldest audio is dropped, trimming back to half. Many servers send a burst of
   * ~10 s on connect, and the sender's and the station's clocks drift apart slowly. Default 20.
   */
  readonly maxBufferSeconds?: number;
  /** Linear gain applied to the decoded audio; 0 streams silence. Default 1. */
  readonly gain?: number;
  /** Time allowed for the HTTP response headers. Default 10 s. */
  readonly connectTimeoutMs?: number;
  /** Time allowed until the prebuffer is full. Default 15 s. */
  readonly prebufferTimeoutMs?: number;
  /** No new bytes from the server for this long fails the source. Default 15 s. */
  readonly stallTimeoutMs?: number;
  readonly log?: (msg: string) => void;
};

export type Mp3RadioStats = {
  readonly state: 'idle' | 'connecting' | 'buffering' | 'playing' | 'rebuffering' | 'ended' | 'failed' | 'stopped';
  readonly inputSampleRate: number | undefined;
  readonly inputChannels: number | undefined;
  readonly bytesReceived: number;
  readonly framesDecoded: number;
  readonly framesServed: number;
  readonly bufferedSeconds: number;
  readonly underruns: number;
  readonly silenceFrames: number;
  readonly droppedFrames: number;
  readonly decodeErrors: number;
};

export class RadioStreamError extends Error {
  override name = 'RadioStreamError';
}

/**
 * A live MP3 HTTP stream as an AirPlay `AudioSource`: fetch → mpg123 (WASM) → resample to
 * 44.1 kHz → s16be stereo → FIFO.
 *
 * `readFrames()` never waits: the AirPlay sender paces itself by wall clock and calls it every
 * ~8 ms, so a slow read would make it fall behind. On underrun it returns silence and keeps
 * returning silence until `rebufferSeconds` are available again.
 */
export class Mp3RadioSource implements AudioSource {
  readonly #opt: Required<Omit<Mp3RadioSourceOptions, 'log'>>;
  readonly #log: (msg: string) => void;
  readonly #fifo = new PcmFifo(FRAME_SIZE);
  #abort?: AbortController;
  #decoder?: MPEGDecoder;
  #resampler?: LinearResampler;
  #state: Mp3RadioStats['state'] = 'idle';
  #error?: Error;
  /** A network error that arrived while audio was still buffered; raised once the buffer is played out. */
  #pendingError?: Error;
  #starting?: Promise<void>;
  #lastDataAt = 0;
  #bufferWaiters: Array<() => void> = [];

  #inputSampleRate?: number;
  #inputChannels?: number;
  #bytesReceived = 0;
  #framesDecoded = 0;
  #framesServed = 0;
  #underruns = 0;
  #silenceFrames = 0;
  #droppedFrames = 0;
  #decodeErrors = 0;

  constructor(options: Mp3RadioSourceOptions) {
    const url = new URL(options.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new RadioStreamError(`Unsupported URL scheme ${url.protocol}`);
    }
    this.#opt = {
      url: url.href,
      prebufferSeconds: options.prebufferSeconds ?? 2,
      rebufferSeconds: options.rebufferSeconds ?? 1,
      maxBufferSeconds: options.maxBufferSeconds ?? 20,
      gain: options.gain ?? 1,
      connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
      prebufferTimeoutMs: options.prebufferTimeoutMs ?? 15_000,
      stallTimeoutMs: options.stallTimeoutMs ?? 15_000,
    };
    this.#log = options.log ?? (() => {});
  }

  /** Live streams have no end; the AirPlay 2 sender does not use this. */
  get duration(): number {
    return Infinity;
  }

  get stats(): Mp3RadioStats {
    return {
      state: this.#state,
      inputSampleRate: this.#inputSampleRate,
      inputChannels: this.#inputChannels,
      bytesReceived: this.#bytesReceived,
      framesDecoded: this.#framesDecoded,
      framesServed: this.#framesServed,
      bufferedSeconds: this.#fifo.frames / AUDIO_SAMPLE_RATE,
      underruns: this.#underruns,
      silenceFrames: this.#silenceFrames,
      droppedFrames: this.#droppedFrames,
      decodeErrors: this.#decodeErrors,
    };
  }

  /**
   * Connects and prebuffers. Idempotent: call it yourself before `streamAudio()` to check the
   * stream before taking over the receiver; the sender's own call then reuses the same promise.
   */
  start(): Promise<void> {
    return (this.#starting ??= this.#start());
  }

  async #start(): Promise<void> {
    this.#state = 'connecting';
    this.#abort = new AbortController();

    this.#decoder = new MPEGDecoder();
    await this.#decoder.ready;

    const connectTimer = setTimeout(() => this.#abort?.abort(new RadioStreamError('Timed out waiting for the stream server')), this.#opt.connectTimeoutMs);
    let response: Response;
    try {
      // No Icy-MetaData header: the server then sends plain MP3 without interleaved metadata.
      response = await fetch(this.#opt.url, { signal: this.#abort.signal, headers: { 'User-Agent': 'homebridge-simple-radio' } });
    } catch (err) {
      throw this.#fail(this.#abort.signal.reason instanceof Error ? this.#abort.signal.reason : new RadioStreamError(`Could not connect: ${describeError(err)}`));
    } finally {
      clearTimeout(connectTimer);
    }

    if (!response.ok || !response.body) {
      throw this.#fail(new RadioStreamError(`Server answered ${response.status} ${response.statusText}`));
    }
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (/aac|mp4|ogg|opus|flac|mpegurl|scpls|x-scpls|html/.test(type)) {
      await response.body.cancel().catch(() => {});
      throw this.#fail(new RadioStreamError(`Unsupported stream type "${type}": only MP3 (audio/mpeg) streams are supported`));
    }
    if (type !== 'audio/mpeg' && type !== 'audio/mp3') {
      this.#log(`Warning: unexpected content-type "${type || '(none)'}", trying to decode as MP3`);
    }

    this.#state = 'buffering';
    this.#lastDataAt = Date.now();
    void this.#pump(response.body);

    await this.#waitForBuffer(this.#opt.prebufferSeconds, this.#opt.prebufferTimeoutMs);
    this.#state = 'playing';
    this.#log(`Prebuffered ${this.stats.bufferedSeconds.toFixed(1)}s (${this.#inputSampleRate} Hz, ${this.#inputChannels} ch)`);
  }

  async readFrames(count: number): Promise<Buffer | null> {
    switch (this.#state) {
      case 'stopped':
        return null;
      case 'failed':
        throw this.#error!;
      case 'ended':
        if (this.#fifo.frames === 0) {
          if (this.#pendingError) throw this.#fail(this.#pendingError);
          return null;
        }
        break;
      case 'rebuffering':
        if (this.#fifo.frames >= this.#opt.rebufferSeconds * AUDIO_SAMPLE_RATE) {
          this.#log(`Resumed after rebuffering`);
          this.#state = 'playing';
        }
        break;
      case 'playing':
        if (this.#fifo.frames === 0) {
          this.#underruns++;
          this.#state = 'rebuffering';
          this.#log(`Underrun #${this.#underruns}: playing silence while rebuffering`);
        }
        break;
    }

    if (this.#state === 'rebuffering') {
      if (Date.now() - this.#lastDataAt > this.#opt.stallTimeoutMs) {
        throw this.#fail(new RadioStreamError(`Stream stalled: no data for ${this.#opt.stallTimeoutMs / 1000}s`));
      }
      this.#silenceFrames += count;
      return Buffer.alloc(count * FRAME_SIZE);
    }

    const data = this.#fifo.read(count);
    this.#framesServed += data.length / FRAME_SIZE;
    return data;
  }

  async reset(): Promise<void> {
    throw new RadioStreamError('A live radio source cannot be rewound; create a new one.');
  }

  async stop(): Promise<void> {
    if (this.#state === 'stopped') return;
    if (this.#state !== 'failed') this.#state = 'stopped';
    this.#abort?.abort();
    this.#fifo.clear();
    this.#decoder?.free();
    this.#decoder = undefined;
    this.#notifyBuffer();
  }

  async #pump(body: ReadableStream<Uint8Array>): Promise<void> {
    try {
      for await (const chunk of body) {
        if (this.#state === 'stopped' || this.#state === 'failed') return;
        this.#bytesReceived += chunk.length;
        this.#lastDataAt = Date.now();
        this.#decodeChunk(chunk);
      }
      if (this.#state !== 'stopped' && this.#state !== 'failed') {
        this.#log('Server closed the stream');
        this.#state = 'ended';
        this.#notifyBuffer();
      }
    } catch (err) {
      if (this.#state === 'stopped' || this.#state === 'failed') return;
      const reason = this.#abort?.signal.reason;
      const error = reason instanceof Error ? reason : new RadioStreamError(`Stream read failed: ${describeError(err)}`);
      if (this.#fifo.frames > 0 && this.#state !== 'connecting' && this.#state !== 'buffering') {
        // Play out what is buffered, then fail.
        this.#log(`${error.message}; playing out ${this.stats.bufferedSeconds.toFixed(1)}s of buffered audio`);
        this.#pendingError = error;
        this.#state = 'ended';
        this.#notifyBuffer();
      } else {
        this.#fail(error);
      }
    }
  }

  #decodeChunk(chunk: Uint8Array): void {
    const decoded = this.#decoder!.decode(chunk);
    if (decoded.errors.length > 0) {
      this.#decodeErrors += decoded.errors.length;
      if (this.#decodeErrors <= 5) this.#log(`Decode error: ${decoded.errors[0]!.message}`);
    }
    if (decoded.samplesDecoded === 0) return;

    if (this.#inputSampleRate !== decoded.sampleRate) {
      if (this.#inputSampleRate !== undefined) this.#log(`Sample rate changed ${this.#inputSampleRate} → ${decoded.sampleRate}`);
      this.#inputSampleRate = decoded.sampleRate;
      this.#resampler = new LinearResampler(decoded.sampleRate, AUDIO_SAMPLE_RATE);
      if (!this.#resampler.passthrough) this.#log(`Resampling ${decoded.sampleRate} → ${AUDIO_SAMPLE_RATE} Hz`);
    }
    this.#inputChannels = decoded.channelData.length;

    const left = decoded.channelData[0]!.subarray(0, decoded.samplesDecoded);
    const right = (decoded.channelData[1] ?? decoded.channelData[0]!).subarray(0, decoded.samplesDecoded);
    const [l, r] = this.#resampler!.process([left, right]) as [Float32Array, Float32Array];

    // Interleave into native-endian int16, then one native byte swap to big-endian. Bursts of
    // 30 s arrive in one go on connect; per-sample Buffer writes would block the event loop
    // long enough to make a running AirPlay stream fall behind.
    const gain = this.#opt.gain;
    const samples = new Int16Array(l.length * 2);
    for (let i = 0; i < l.length; i++) {
      samples[2 * i] = toInt16(l[i]! * gain);
      samples[2 * i + 1] = toInt16(r[i]! * gain);
    }
    const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    if (LITTLE_ENDIAN) pcm.swap16();
    this.#fifo.push(pcm);
    this.#framesDecoded += l.length;

    const max = this.#opt.maxBufferSeconds * AUDIO_SAMPLE_RATE;
    if (this.#fifo.frames > max) {
      // One cut back to half the cap, rather than nibbling at every packet.
      const excess = this.#fifo.frames - Math.round(max / 2);
      this.#fifo.drop(excess);
      this.#droppedFrames += excess;
      this.#log(`Buffer above ${this.#opt.maxBufferSeconds}s: dropped ${(excess / AUDIO_SAMPLE_RATE).toFixed(2)}s`);
    }
    this.#notifyBuffer();
  }

  #waitForBuffer(seconds: number, timeoutMs: number): Promise<void> {
    const needed = seconds * AUDIO_SAMPLE_RATE;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(this.#fail(new RadioStreamError(`No playable audio within ${timeoutMs / 1000}s (got ${this.#bytesReceived} bytes, ${this.#framesDecoded} frames decoded)`)));
      }, timeoutMs);
      const check = () => {
        if (this.#state === 'failed') { cleanup(); reject(this.#error); return true; }
        if (this.#state === 'stopped') { cleanup(); reject(new RadioStreamError('Stopped while buffering')); return true; }
        if (this.#fifo.frames >= needed || (this.#state === 'ended' && this.#fifo.frames > 0)) { cleanup(); resolve(); return true; }
        if (this.#state === 'ended') { cleanup(); reject(this.#fail(this.#pendingError ?? new RadioStreamError('Stream ended before any audio was decoded'))); return true; }
        return false;
      };
      const waiter = () => { if (!check()) this.#bufferWaiters.push(waiter); };
      const cleanup = () => {
        clearTimeout(timer);
        this.#bufferWaiters = this.#bufferWaiters.filter(w => w !== waiter);
      };
      waiter();
    });
  }

  #notifyBuffer(): void {
    const waiters = this.#bufferWaiters;
    this.#bufferWaiters = [];
    for (const w of waiters) w();
  }

  #fail(error: Error): Error {
    if (this.#state !== 'failed' && this.#state !== 'stopped') {
      this.#error = error;
      this.#state = 'failed';
      this.#abort?.abort();
      this.#notifyBuffer();
    }
    return this.#error ?? error;
  }
}

/** The message of an error plus its cause chain: undici puts the real reason ("ENOTFOUND …") in `cause`. */
function describeError(err: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = err; e instanceof Error && parts.length < 4; e = e.cause) {
    const code = (e as NodeJS.ErrnoException).code;
    parts.push(code && !e.message.includes(code) ? `${e.message} (${code})` : e.message);
  }
  return parts.join(': ') || String(err);
}

function toInt16(x: number): number {
  const v = Math.round(x * 32767);
  return v > 32767 ? 32767 : v < -32768 ? -32768 : v;
}
