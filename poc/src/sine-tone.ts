/**
 * POC step 2: stream a generated sine tone to an AirPlay 2 receiver (HomePod mini).
 * Proves discovery → transient pairing → encrypted session → timing → PCM stream → stop,
 * without any decoder in the way.
 *
 *   npm run tone -- --target "HomePod"            # match by name/host/address substring
 *   npm run tone -- --address 192.168.1.50        # skip discovery
 *   npm run tone -- --target Kitchen --seconds 60 --freq 330 --volume=-30
 *   npm run tone -- --target Kitchen --seconds 3 --volume=-30 --amplitude 0.05   # quiet
 *   npm run tone -- --target Kitchen --amplitude 0                               # silent pipeline test
 *   npm run tone -- --target Kitchen --ptp        # experimental PTP timing instead of NTP
 *
 * Ctrl+C stops early and should still leave the HomePod in a clean state.
 */
import { parseArgs } from 'node:util';
import {
  connect,
  PtpMaster,
  TimingServer,
  toTarget,
  type AirPlaySession,
  type AirPlayTarget,
  type AudioPlayback,
} from '@apple-protocols/airplay';
import { SineSource } from './sine-source.ts';
import { displayName, findTarget } from './targets.ts';

const { values: args } = parseArgs({
  options: {
    target: { type: 'string', short: 't' },
    address: { type: 'string', short: 'a' },
    port: { type: 'string', default: '7000' },
    seconds: { type: 'string', short: 's', default: '20' },
    freq: { type: 'string', short: 'f', default: '440' },
    volume: { type: 'string', short: 'v', default: '-25' },
    amplitude: { type: 'string', default: '0.3' },
    ptp: { type: 'boolean', default: false },
  },
});

if (!args.target && !args.address) {
  console.error('Pass --target <name substring> or --address <ip>. Run `npm run discover` to list receivers.');
  process.exit(2);
}

const seconds = Number(args.seconds);
const frequency = Number(args.freq);
const volumeDb = Number(args.volume);
const amplitude = Number(args.amplitude);
if (!(seconds > 0) || !(frequency > 0) || !(volumeDb <= 0 && volumeDb >= -144) || !(amplitude >= 0 && amplitude <= 1)) {
  console.error('Invalid --seconds, --freq, --volume (dB, -144..0) or --amplitude (0..1).');
  process.exit(2);
}

const t0 = Date.now();
const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(2)}s] ${msg}`);

let target: AirPlayTarget;
if (args.address) {
  target = { address: args.address, port: Number(args.port) };
  log(`Using explicit address ${args.address}:${target.port}`);
} else {
  log(`Discovering "${args.target}"...`);
  const result = await findTarget(args.target!);
  target = toTarget(result);
  log(`Found ${displayName(result)} at ${result.address}:${result.service.port}`);
}

const timing = new TimingServer();
let ptp: PtpMaster | undefined;
let session: AirPlaySession | undefined;
let playback: AudioPlayback | undefined;
let interrupted = false;

async function cleanup(): Promise<void> {
  playback?.stop();
  await session?.close().catch(err => log(`session.close() failed: ${err}`));
  ptp?.stop();
  timing.close();
}

process.on('SIGINT', () => {
  if (interrupted) process.exit(130);
  interrupted = true;
  log('SIGINT: stopping stream...');
  playback?.stop();
});

try {
  await timing.listen();
  log(`NTP timing server on UDP ${timing.port}`);

  if (args.ptp) {
    ptp = new PtpMaster(target.address);
    const ports = await ptp.start();
    log(`PTP master on UDP ${ports.eventPort}/${ports.generalPort} (experimental)`);
  }

  log('Connecting (transient pairing, no stored credentials)...');
  session = await connect(target, { timing });
  log(`Connected. URL playback supported: ${session.supportsUrlPlayback}`);
  session.on('closed', (reason, error) => log(`Session closed: ${reason}${error ? ` (${error.message})` : ''}`));

  const source = new SineSource({ frequency, durationSeconds: seconds, amplitude });
  log(amplitude === 0
    ? `Starting ${seconds}s of digital silence at ${volumeDb} dB...`
    : `Starting ${frequency} Hz tone for ${seconds}s at ${volumeDb} dB, amplitude ${amplitude}...`);
  playback = await session.streamAudio(source, { volumeDb, ptpMaster: ptp });
  log(amplitude === 0 ? 'Stream set up (silent).' : 'Stream set up — you should hear the tone now.');

  const statsTimer = setInterval(() => {
    const s = playback!.stats;
    log(`stats: packets=${s.packetsSent} bytes=${s.totalBytesSent} retransmitReq=${s.retransmitRequests} loss=${(s.packetLossRate * 100).toFixed(2)}%`);
  }, 5000);

  try {
    await playback.ended;
    log(`Stream ended normally after ${(source.framesProduced / 44100).toFixed(1)}s of audio.`);
  } catch (err) {
    log(interrupted ? 'Stream stopped by user.' : `Stream failed: ${(err as Error).message}`);
    if (!interrupted) process.exitCode = 1;
  } finally {
    clearInterval(statsTimer);
  }
} catch (err) {
  const e = err as Error;
  log(`FAILED: ${e.name}: ${e.message}`);
  process.exitCode = 1;
} finally {
  await cleanup();
  log('Cleaned up.');
  // mDNS/UDP sockets may keep the loop alive.
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
}
