/**
 * POC step 3: play a live MP3 radio stream on an AirPlay 2 receiver.
 *
 *   npm run radio -- --station dlf --dry-run --seconds 20 --wav /tmp/dlf.wav   # no HomePod: decode, pace, write WAV
 *   npm run radio -- --station paradise --target Living-Room --gain 0           # silent stream to the HomePod
 *   npm run radio -- --station dlf --target Living-Room --volume=-30 --gain 0.3 # quiet
 *   npm run radio -- --url https://example.org/stream.mp3 --target Living-Room --seconds 0   # until Ctrl+C
 */
import { open, type FileHandle } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AUDIO_SAMPLE_RATE,
  connect,
  TimingServer,
  toTarget,
  type AirPlaySession,
  type AirPlayTarget,
  type AudioPlayback,
} from '@apple-protocols/airplay';
import { Mp3RadioSource } from './radio/mp3-radio-source.ts';
import { displayName, findTarget } from './targets.ts';

const CONNECT_TIMEOUT_MS = 10_000;

const STATIONS: Record<string, string> = {
  dlf: 'https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3',
  paradise: 'https://stream.radioparadise.com/mp3-128',
  gong: 'https://radiogong-live.cast.addradio.de/radiogong/live/mp3/high',
  antenne: 'https://stream.antenne.de/antenne',
  bayern3: 'https://dispatcher.rndfnk.com/br/br3/live/mp3/mid',
};

const { values: args } = parseArgs({
  options: {
    station: { type: 'string' },
    url: { type: 'string', short: 'u' },
    target: { type: 'string', short: 't' },
    address: { type: 'string', short: 'a' },
    port: { type: 'string', default: '7000' },
    'dry-run': { type: 'boolean', default: false },
    wav: { type: 'string' },
    seconds: { type: 'string', short: 's', default: '30' },
    volume: { type: 'string', short: 'v', default: '-25' },
    gain: { type: 'string', short: 'g', default: '1' },
  },
});

const url = args.url ?? (args.station ? STATIONS[args.station] : undefined);
if (!url) {
  console.error(`Pass --url <mp3 stream> or --station <${Object.keys(STATIONS).join('|')}>.`);
  process.exit(2);
}
const dryRun = args['dry-run'];
if (!dryRun && !args.target && !args.address) {
  console.error('Pass --target <name>, --address <ip>, or --dry-run.');
  process.exit(2);
}
if (args.wav && !dryRun) {
  console.error('--wav only works with --dry-run.');
  process.exit(2);
}
const seconds = Number(args.seconds);
const volumeDb = Number(args.volume);
const gain = Number(args.gain);
if (!(seconds >= 0) || !(volumeDb <= 0 && volumeDb >= -144) || !(gain >= 0 && gain <= 1)) {
  console.error('Invalid --seconds (0 = until Ctrl+C), --volume (dB, -144..0, write as --volume=-30) or --gain (0..1).');
  process.exit(2);
}

const t0 = Date.now();
const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(2)}s] ${msg}`);

const source = new Mp3RadioSource({ url, gain, log: m => log(`radio: ${m}`) });
const stopController = new AbortController();
let interrupted = false;
process.on('SIGINT', () => {
  if (interrupted) process.exit(130);
  interrupted = true;
  log('SIGINT: stopping...');
  stopController.abort();
});
if (seconds > 0) setTimeout(() => stopController.abort(), seconds * 1000).unref();

function logStats(extra = ''): void {
  const s = source.stats;
  log(`stats: ${s.state} buf=${s.bufferedSeconds.toFixed(2)}s in=${s.inputSampleRate ?? '?'}Hz/${s.inputChannels ?? '?'}ch ` +
    `rx=${(s.bytesReceived / 1024).toFixed(0)}KiB served=${(s.framesServed / AUDIO_SAMPLE_RATE).toFixed(1)}s ` +
    `underruns=${s.underruns} silence=${(s.silenceFrames / AUDIO_SAMPLE_RATE).toFixed(2)}s ` +
    `dropped=${(s.droppedFrames / AUDIO_SAMPLE_RATE).toFixed(2)}s decodeErr=${s.decodeErrors}${extra}`);
}


/** Consumes the source like the AirPlay sender does (352 frames, wall-clock paced), optionally into a WAV file. */
async function runDry(): Promise<number> {
  let wav: WavWriter | undefined;
  try {
    log(`Dry run: ${url}`);
    await source.start();
    if (args.wav) wav = await WavWriter.create(args.wav);
    const start = performance.now();
    let frames = 0;
    let nextStats = 5000;
    while (!stopController.signal.aborted) {
      const pcm = await source.readFrames(352);
      if (!pcm) { log('Source ended'); break; }
      await wav?.writeBigEndian(pcm);
      frames += 352;
      const elapsed = performance.now() - start;
      if (elapsed >= nextStats) { logStats(); nextStats += 5000; }
      const due = (frames / AUDIO_SAMPLE_RATE) * 1000 - elapsed;
      if (due > 0) await sleep(due);
    }
    logStats();
    return 0;
  } catch (err) {
    log(`FAILED: ${(err as Error).name}: ${(err as Error).message}`);
    return 1;
  } finally {
    await source.stop();
    if (wav) { await wav.close(); log(`Wrote ${args.wav}`); }
  }
}

async function runAirPlay(): Promise<number> {
  let target: AirPlayTarget;
  const timing = new TimingServer();
  let session: AirPlaySession | undefined;
  let playback: AudioPlayback | undefined;
  let statsTimer: NodeJS.Timeout | undefined;
  let connectTimedOut = false;
  try {
    if (args.address) {
      target = { address: args.address, port: Number(args.port) };
    } else {
      log(`Discovering "${args.target}"...`);
      const result = await findTarget(args.target!);
      target = toTarget(result);
      log(`Found ${displayName(result)} at ${result.address}`);
    }

    // Check the stream first: a broken URL must not take over (and interrupt) the receiver.
    log(`Opening ${url}...`);
    await source.start();

    await timing.listen();
    log('Connecting to receiver...');
    // connect()'s signal ends the whole session when aborted, not just the handshake, so the
    // timeout is a timer that is cleared once connected; stopping still ends the session.
    const sessionAbort = new AbortController();
    stopController.signal.addEventListener('abort', () => sessionAbort.abort(), { once: true });
    const connectTimer = setTimeout(() => { connectTimedOut = true; sessionAbort.abort(); }, CONNECT_TIMEOUT_MS);
    try {
      session = await connect(target, { timing, signal: sessionAbort.signal });
    } finally {
      clearTimeout(connectTimer);
    }
    session.on('closed', (reason, error) => log(`Session closed: ${reason}${error ? ` (${error.message})` : ''}`));
    log(`Connected. Streaming at ${volumeDb} dB, gain ${gain}...`);

    playback = await session.streamAudio(source, { volumeDb, signal: stopController.signal });
    log(gain === 0 ? 'Streaming (silent, gain 0).' : 'Streaming — radio should be audible now.');

    statsTimer = setInterval(() => {
      const p = playback!.stats;
      logStats(` | rtp packets=${p.packetsSent} retxReq=${p.retransmitRequests} loss=${(p.packetLossRate * 100).toFixed(2)}%`);
    }, 5000);

    const stopped = new Promise<'stopped'>(resolve => stopController.signal.addEventListener('abort', () => resolve('stopped'), { once: true }));
    const outcome = await Promise.race([playback.ended.then(() => 'ended' as const), stopped]);
    if (outcome === 'stopped') {
      playback.stop();
      await playback.ended.catch(() => {});
      log('Stopped.');
    } else {
      log('Stream ended.');
    }
    logStats();
    return 0;
  } catch (err) {
    if (stopController.signal.aborted) { log('Stopped.'); return 0; }
    if (connectTimedOut) {
      log(`FAILED: receiver did not answer within ${CONNECT_TIMEOUT_MS / 1000}s`);
      return 1;
    }
    log(`FAILED: ${(err as Error).name}: ${(err as Error).message}`);
    logStats();
    return 1;
  } finally {
    clearInterval(statsTimer);
    playback?.stop();
    await source.stop();
    await session?.close().catch(() => {});
    timing.close();
    log('Cleaned up.');
  }
}

/** Minimal 44.1 kHz stereo 16-bit WAV writer; converts the big-endian AirPlay PCM to little-endian. */
class WavWriter {
  #bytes = 0;
  private constructor(private readonly file: FileHandle) {}

  static async create(path: string): Promise<WavWriter> {
    const file = await open(path, 'w');
    await file.write(Buffer.alloc(44)); // header placeholder
    return new WavWriter(file);
  }

  async writeBigEndian(pcm: Buffer): Promise<void> {
    const le = Buffer.from(pcm);
    le.swap16();
    await this.file.write(le);
    this.#bytes += le.length;
  }

  async close(): Promise<void> {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + this.#bytes, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
    h.writeUInt32LE(AUDIO_SAMPLE_RATE, 24); h.writeUInt32LE(AUDIO_SAMPLE_RATE * 4, 28);
    h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(this.#bytes, 40);
    await this.file.write(h, 0, 44, 0);
    await this.file.close();
  }
}

process.exitCode = dryRun ? await runDry() : await runAirPlay();
setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
