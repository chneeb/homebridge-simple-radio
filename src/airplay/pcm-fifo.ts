/** A byte FIFO of PCM chunks. Reads and drops work in whole frames. */
export class PcmFifo {
  readonly #frameSize: number;
  #chunks: Buffer[] = [];
  #head = 0; // read offset into #chunks[0]
  #bytes = 0;

  constructor(frameSize: number) {
    this.#frameSize = frameSize;
  }

  get frames(): number {
    return Math.floor(this.#bytes / this.#frameSize);
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.#bytes += chunk.length;
  }

  /** Removes and returns up to `frames` frames, or an empty buffer when there are none. */
  read(frames: number): Buffer {
    const wanted = Math.min(frames, this.frames) * this.#frameSize;
    const out = Buffer.allocUnsafe(wanted);
    let written = 0;
    while (written < wanted) {
      const chunk = this.#chunks[0]!;
      const n = Math.min(chunk.length - this.#head, wanted - written);
      chunk.copy(out, written, this.#head, this.#head + n);
      written += n;
      this.#advance(n);
    }
    return out;
  }

  /** Discards the oldest `frames` frames. */
  drop(frames: number): void {
    let remaining = Math.min(frames, this.frames) * this.#frameSize;
    while (remaining > 0) {
      const n = Math.min(this.#chunks[0]!.length - this.#head, remaining);
      remaining -= n;
      this.#advance(n);
    }
  }

  clear(): void {
    this.#chunks = [];
    this.#head = 0;
    this.#bytes = 0;
  }

  #advance(n: number): void {
    this.#head += n;
    this.#bytes -= n;
    if (this.#head === this.#chunks[0]!.length) {
      this.#chunks.shift();
      this.#head = 0;
    }
  }
}
