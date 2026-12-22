/**
 * Long silent run with full library logging and a protocol trace, to diagnose session drops.
 *
 *   node --import tsx scripts/long-run.ts [target] [--url …] [--minutes 6] [--gain 0] [--volume 1]
 */
import { parseArgs } from 'node:util';
import { reporter } from '@apple-protocols/core';
import { AirPlay2Adapter } from '../src/airplay/airplay2-adapter.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: 'string', default: 'https://dispatcher.rndfnk.com/br/br3/live/mp3/mid' },
    minutes: { type: 'string', default: '6' },
    gain: { type: 'string', default: '0' },
    volume: { type: 'string', default: '1' },
  },
});
const target = positionals[0] ?? 'Living-Room';
const t0 = Date.now();
const ts = () => `[${((Date.now() - t0) / 1000).toFixed(2).padStart(7)}s]`;
const out = (lvl: string) => (m: string) => console.log(`${ts()} ${lvl.padEnd(5)} ${m}`);
const log = { info: out('info'), warn: out('WARN'), error: out('ERROR'), debug: out('debug') };

const adapter = new AirPlay2Adapter({ log, volume: Number(values.volume), gain: Number(values.gain) });

// Replace the adapter's sink: every group, plus protocol traffic (except the audio/timing firehose).
const fmt = (a: unknown) => (a instanceof Error ? a.message : typeof a === 'object' ? safeJson(a) : String(a));
reporter.all();
reporter.setSink(e => console.log(`${ts()} lib:${e.group.padEnd(5)} ${e.args.map(fmt).join(' ')}`), { silenceConsole: true });
reporter.setTrafficSink(e => {
  if (/Timing server|audio/i.test(e.summary)) return;
  console.log(`${ts()} wire:${e.protocol}:${e.direction} ${e.summary}${e.decoded ? ' ' + safeJson(e.decoded).slice(0, 400) : ''}`);
});

function safeJson(v: unknown): string {
  try { return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x instanceof ArrayBuffer || ArrayBuffer.isView(x) ? `<${(x as ArrayBuffer).byteLength}b>` : x)); }
  catch { return String(v); }
}

log.info(`Playing ${values.url} on ${target} for up to ${values.minutes} min (gain ${values.gain}, volume ${values.volume})`);
const playback = await adapter.play({ name: target }, values.url);
log.info('PLAYING');
const timer = setTimeout(() => { log.info('time limit reached, stopping'); void playback.stop(); }, Number(values.minutes) * 60_000);
const heartbeat = setInterval(() => log.info('still playing'), 30_000);
try {
  await playback.ended;
  log.info('ENDED normally');
} catch (err) {
  log.info(`ENDED with error: ${(err as Error).message}`);
} finally {
  clearTimeout(timer);
  clearInterval(heartbeat);
  await adapter.dispose();
  setTimeout(() => process.exit(0), 300).unref();
}
