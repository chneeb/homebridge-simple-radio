/**
 * End-to-end check of the real AirPlay adapter through the RadioManager, silent by default.
 *
 *   node --import tsx scripts/airplay-smoke.ts [target-name] [--gain 0.2] [--volume 1]
 */
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { AirPlay2Adapter } from '../src/airplay/airplay2-adapter.js';
import { RadioManager } from '../src/radio-manager.js';
import type { StationConfig } from '../src/config.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { gain: { type: 'string', default: '0' }, volume: { type: 'string', default: '1' }, hold: { type: 'string', default: '10' } },
});
const targetName = positionals[0] ?? 'Living-Room';
const hold = Number(values.hold) * 1000;

const t0 = Date.now();
const out = (lvl: string) => (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(2)}s] ${lvl.padEnd(5)} ${m}`);
const log = { info: out('info'), warn: out('WARN'), error: out('ERROR'), debug: out('debug') };

const DLF: StationConfig = { id: 'dlf', name: 'Deutschlandfunk', url: 'https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3' };
const ANTENNE: StationConfig = { id: 'antenne', name: 'Antenne Bayern', url: 'https://stream.antenne.de/antenne' };
const BR3: StationConfig = { id: 'br3', name: 'Bayern 3', url: 'https://dispatcher.rndfnk.com/br/br3/live/mp3/mid' };
const BROKEN: StationConfig = { id: 'broken', name: 'Broken', url: 'https://stream.radioparadise.com/does-not-exist' };

const adapter = new AirPlay2Adapter({ log, volume: Number(values.volume), gain: Number(values.gain) });
const manager = new RadioManager(adapter, { name: targetName }, log);
manager.on('change', id => log.info(`>>> active: ${id ?? '(none)'}`));

const step = async (label: string, fn: () => Promise<unknown>) => {
  log.info(`--- ${label}`);
  const s = Date.now();
  try { await fn(); log.info(`    ok (${Date.now() - s} ms)`); }
  catch (err) { log.info(`    rejected (${Date.now() - s} ms): ${(err as Error).message}`); }
};

let failures = 0;
const expect = (cond: boolean, what: string) => { if (!cond) { failures++; log.error(`EXPECTATION FAILED: ${what}`); } };

await step('discover', async () => log.info(JSON.stringify(await adapter.discoverTargets())));
await step('start Deutschlandfunk', () => manager.start(DLF));
expect(manager.activeStationId === 'dlf', 'DLF active');
await sleep(hold);
expect(manager.activeStationId === 'dlf', 'DLF still active after hold');
await step('switch to Antenne Bayern (make-before-break)', () => manager.start(ANTENNE));
expect(manager.activeStationId === 'antenne', 'Antenne active');
await sleep(hold);
expect(manager.activeStationId === 'antenne', 'Antenne still active after hold');
await step('switch to broken URL (should fail, Antenne keeps playing)', () => manager.start(BROKEN));
await sleep(3000);
expect(manager.activeStationId === 'antenne', 'Antenne still active after failed switch');
await step('stop Antenne', () => manager.stop('antenne'));
expect(manager.activeStationId === undefined, 'nothing active');
await step('start Bayern 3', () => manager.start(BR3));
expect(manager.activeStationId === 'br3', 'BR3 active');
await sleep(5000);
await step('shutdown', async () => { await manager.shutdown(); await adapter.dispose(); });
expect(manager.activeStationId === undefined, 'nothing active after shutdown');

log.info(failures ? `${failures} expectation(s) failed` : 'all expectations met');
setTimeout(() => process.exit(failures ? 1 : 0), 300).unref();
