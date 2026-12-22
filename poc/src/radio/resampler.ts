/**
 * Streaming linear-interpolation resampler for planar float audio.
 *
 * Good enough for speech and casual listening from 48 kHz to 44.1 kHz streams. A proper
 * windowed-sinc filter would remove the slight aliasing; revisit if it is audible.
 * Passes audio through untouched when the rates match.
 */
export class LinearResampler {
  readonly inRate: number;
  readonly outRate: number;
  readonly #step: number; // input samples per output sample
  #pos = 0; // position of the next output sample, relative to the current block (may be negative: -1 = last sample of the previous block)
  #last: number[] = [];

  constructor(inRate: number, outRate: number) {
    this.inRate = inRate;
    this.outRate = outRate;
    this.#step = inRate / outRate;
  }

  get passthrough(): boolean {
    return this.inRate === this.outRate;
  }

  process(channels: Float32Array[]): Float32Array[] {
    if (this.passthrough || channels.length === 0) return channels;
    const inLen = channels[0]!.length;
    if (inLen === 0) return channels.map(() => new Float32Array(0));

    // Output samples whose position p satisfies p <= inLen - 1, starting at #pos.
    const outLen = Math.max(0, Math.floor((inLen - 1 - this.#pos) / this.#step) + 1);
    const out = channels.map(() => new Float32Array(outLen));

    for (let c = 0; c < channels.length; c++) {
      const input = channels[c]!;
      const prev = this.#last[c] ?? input[0]!;
      const output = out[c]!;
      let p = this.#pos;
      for (let i = 0; i < outLen; i++, p += this.#step) {
        const i0 = Math.floor(p);
        const frac = p - i0;
        const a = i0 < 0 ? prev : input[i0]!;
        const b = input[Math.min(i0 + 1, inLen - 1)]!;
        output[i] = a + (b - a) * frac;
      }
      this.#last[c] = input[inLen - 1]!;
    }

    this.#pos = this.#pos + outLen * this.#step - inLen;
    return out;
  }
}
