import { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE, type AudioSource } from '@apple-protocols/airplay';

/**
 * Generates a sine tone in the format `streamAudio()` expects:
 * interleaved 44.1 kHz stereo PCM, signed 16-bit big-endian.
 *
 * Returns null once `durationSeconds` worth of frames has been produced, so the
 * library's normal end-of-source path (TEARDOWN) is exercised too.
 */
export class SineSource implements AudioSource {
  readonly #frequency: number;
  readonly #amplitude: number;
  readonly #totalFrames: number;
  readonly #fadeFrames: number;
  #frame = 0;
  #stopped = false;

  constructor(options: { frequency?: number; durationSeconds: number; amplitude?: number }) {
    this.#frequency = options.frequency ?? 440;
    // Keep well below full scale; the volume is also set via volumeDb.
    this.#amplitude = Math.round(32767 * (options.amplitude ?? 0.3));
    this.#totalFrames = Math.round(options.durationSeconds * AUDIO_SAMPLE_RATE);
    // Short linear fade in/out so the tone starts and stops without a click.
    this.#fadeFrames = Math.max(1, Math.min(Math.round(0.05 * AUDIO_SAMPLE_RATE), Math.floor(this.#totalFrames / 2)));
  }

  get duration(): number {
    return this.#totalFrames / AUDIO_SAMPLE_RATE;
  }

  get framesProduced(): number {
    return this.#frame;
  }

  async start(): Promise<void> {
    this.#stopped = false;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
  }

  async reset(): Promise<void> {
    this.#frame = 0;
  }

  async readFrames(count: number): Promise<Buffer | null> {
    if (this.#stopped || this.#frame >= this.#totalFrames) return null;

    const frames = Math.min(count, this.#totalFrames - this.#frame);
    const bytesPerFrame = 2 * AUDIO_CHANNELS;
    const buffer = Buffer.alloc(frames * bytesPerFrame);
    const step = (2 * Math.PI * this.#frequency) / AUDIO_SAMPLE_RATE;

    for (let i = 0; i < frames; i++) {
      const n = this.#frame + i;
      const gain = Math.min(1, n / this.#fadeFrames, (this.#totalFrames - n) / this.#fadeFrames);
      const sample = Math.round(this.#amplitude * gain * Math.sin(step * n));
      for (let ch = 0; ch < AUDIO_CHANNELS; ch++) {
        buffer.writeInt16BE(sample, i * bytesPerFrame + ch * 2);
      }
    }

    this.#frame += frames;
    return buffer;
  }
}
