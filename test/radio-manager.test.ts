import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StationConfig } from '../src/config.js';
import { MockAirPlayAdapter, type MockPlayback } from '../src/mock-adapter.js';
import { RadioManager } from '../src/radio-manager.js';

const A: StationConfig = { id: 'a', name: 'Station A', url: 'https://example.org/a.mp3' };
const B: StationConfig = { id: 'b', name: 'Station B', url: 'https://example.org/b.mp3' };
const C: StationConfig = { id: 'c', name: 'Station C', url: 'https://example.org/c.mp3' };
const BROKEN: StationConfig = { id: 'x', name: 'Broken', url: 'https://example.org/fail.mp3' };

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function setup(startDelayMs = 5) {
  const adapter = new MockAirPlayAdapter({ startDelayMs });
  const manager = new RadioManager(adapter, { name: 'Living-Room' }, quiet, [A, B, C]);
  const changes: Array<string | undefined> = [];
  manager.on('change', id => changes.push(id));
  const playing = () => [...adapter.active].map(p => p.url);
  return { adapter, manager, changes, playing };
}

test('ON starts the station', async () => {
  const { manager, playing, changes } = setup();
  await manager.start(A);
  assert.equal(manager.activeStationId, 'a');
  assert.deepEqual(playing(), [A.url]);
  assert.deepEqual(changes, ['a']);
});

test('OFF stops the active station', async () => {
  const { manager, playing } = setup();
  await manager.start(A);
  await manager.stop('a');
  assert.equal(manager.activeStationId, undefined);
  assert.deepEqual(playing(), []);
});

test('starting B stops A; only one plays', async () => {
  const { manager, playing, changes } = setup();
  await manager.start(A);
  await manager.start(B);
  assert.equal(manager.activeStationId, 'b');
  assert.deepEqual(playing(), [B.url]);
  assert.deepEqual(changes, ['a', 'b']);
});

test('switching is make-before-break: A plays until B has started', async () => {
  const { adapter, manager, playing } = setup(20);
  await manager.start(A);
  const switching = manager.start(B);
  await new Promise(r => setTimeout(r, 5)); // B is inside adapter.play()
  assert.deepEqual(playing(), [A.url]);
  assert.equal(manager.activeStationId, 'a');
  await switching;
  assert.deepEqual(playing(), [B.url]);
  assert.equal(adapter.active.size, 1);
});

test('turning off stale A does not stop B', async () => {
  const { manager, playing } = setup();
  await manager.start(A);
  await manager.start(B);
  await manager.stop('a');
  assert.equal(manager.activeStationId, 'b');
  assert.deepEqual(playing(), [B.url]);
});

test('starting the active station again is a no-op', async () => {
  const { manager, changes } = setup();
  await manager.start(A);
  await manager.start(A);
  assert.deepEqual(changes, ['a']);
});

test('rapid requests are serialized; superseded starts are skipped', async () => {
  const { adapter, manager, playing } = setup(20);
  let maxConcurrent = 0;
  const origPlay = adapter.play.bind(adapter);
  let inFlight = 0;
  adapter.play = async (...args) => {
    inFlight++;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    try { return await origPlay(...args); } finally { inFlight--; }
  };

  const started: string[] = [];
  const origStart = adapter.play;
  adapter.play = async (t, url, o) => { started.push(url); return origStart(t, url, o); };

  await Promise.all([manager.start(A), manager.start(B), manager.start(C)]);
  assert.equal(maxConcurrent, 1);
  assert.equal(manager.activeStationId, 'c');
  assert.deepEqual(playing(), [C.url]);
  // All three arrived before the queue ran: A and B were superseded and never started.
  assert.deepEqual(started, [C.url]);
});

test('a request arriving while a start is in flight waits for it, then replaces it', async () => {
  const { manager, playing } = setup(20);
  const first = manager.start(A);
  await new Promise(r => setTimeout(r, 5)); // A is now inside adapter.play()
  await Promise.all([first, manager.start(B)]);
  assert.equal(manager.activeStationId, 'b');
  assert.deepEqual(playing(), [B.url]);
});

test('ON then OFF in quick succession ends OFF', async () => {
  const { manager, playing } = setup(20);
  await Promise.all([manager.start(A), manager.stop('a')]);
  assert.equal(manager.activeStationId, undefined);
  assert.deepEqual(playing(), []);
});

test('a failed start rejects and leaves nothing active', async () => {
  const { manager, playing, changes } = setup();
  await assert.rejects(manager.start(BROKEN), /simulated failure/);
  assert.equal(manager.activeStationId, undefined);
  assert.deepEqual(playing(), []);
  assert.deepEqual(changes, []);
});

test('a failed switch from A to a broken station keeps A playing', async () => {
  const { manager, playing, changes } = setup();
  await manager.start(A);
  await assert.rejects(manager.start(BROKEN));
  assert.equal(manager.activeStationId, 'a');
  assert.deepEqual(playing(), [A.url]);
  assert.deepEqual(changes, ['a']);
});

test('A ending during its replacement (receiver takeover) is not an error and B still starts', async () => {
  const errors: string[] = [];
  const adapter = new MockAirPlayAdapter({ startDelayMs: 20 });
  const manager = new RadioManager(adapter, { name: 'x' }, { ...quiet, error: m => errors.push(m) });
  await manager.start(A);
  const [a] = [...adapter.active] as [MockPlayback];
  const switching = manager.start(B);
  await new Promise(r => setTimeout(r, 5));
  a.fail(new Error('session closed by receiver'));
  await switching;
  assert.equal(manager.activeStationId, 'b');
  assert.deepEqual(errors, []);
});

test('the manager keeps working after a failure', async () => {
  const { manager } = setup();
  await assert.rejects(manager.start(BROKEN));
  await manager.start(A);
  assert.equal(manager.activeStationId, 'a');
});

test('a stream that dies on its own turns the station off', async () => {
  const { adapter, manager, changes } = setup();
  await manager.start(A);
  const [playback] = [...adapter.active] as [MockPlayback];
  playback.fail();
  await new Promise(r => setImmediate(r));
  assert.equal(manager.activeStationId, undefined);
  assert.deepEqual(changes, ['a', undefined]);
});

test('an old playback ending late does not affect the new station', async () => {
  const { adapter, manager } = setup();
  await manager.start(A);
  const [oldPlayback] = [...adapter.active] as [MockPlayback];
  await manager.start(B);
  oldPlayback.fail(); // already stopped: ignored
  await new Promise(r => setImmediate(r));
  assert.equal(manager.activeStationId, 'b');
});

test('shutdown stops playback and refuses new requests', async () => {
  const { manager, playing } = setup();
  await manager.start(A);
  await manager.shutdown();
  assert.deepEqual(playing(), []);
  await assert.rejects(manager.start(B), /shutting down/);
});

test('shutdown during a start does not leave it playing', async () => {
  const { manager, playing } = setup(30);
  const starting = manager.start(A);
  await new Promise(r => setTimeout(r, 5));
  await manager.shutdown();
  await starting.catch(() => {});
  assert.deepEqual(playing(), []);
  assert.equal(manager.activeStationId, undefined);
});

const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));
const current = (adapter: MockAirPlayAdapter) => [...adapter.active][0] as MockPlayback;

test('"next" from the receiver moves to the next station in config order', async () => {
  const { adapter, manager, playing } = setup();
  await manager.start(A);
  current(adapter).command('next');
  await settle();
  assert.equal(manager.activeStationId, 'b');
  assert.deepEqual(playing(), [B.url]);
});

test('"next" wraps from the last station to the first', async () => {
  const { adapter, manager } = setup();
  await manager.start(C);
  current(adapter).command('next');
  await settle();
  assert.equal(manager.activeStationId, 'a');
});

test('"previous" wraps from the first station to the last', async () => {
  const { adapter, manager } = setup();
  await manager.start(A);
  current(adapter).command('previous');
  await settle();
  assert.equal(manager.activeStationId, 'c');
});

test('repeated "next" steps through all stations', async () => {
  const { adapter, manager } = setup();
  await manager.start(A);
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    current(adapter).command('next');
    await settle();
    seen.push(manager.activeStationId!);
  }
  assert.deepEqual(seen, ['b', 'c', 'a']);
});

test('a command from a replaced playback is ignored', async () => {
  const { adapter, manager } = setup();
  await manager.start(A);
  const old = current(adapter);
  await manager.start(B);
  old.command('next'); // A's session is stopped; MockPlayback ignores it, and so would the manager
  await settle();
  assert.equal(manager.activeStationId, 'b');
});

test('"next" with a single configured station is a no-op', async () => {
  const adapter = new MockAirPlayAdapter({ startDelayMs: 5 });
  const manager = new RadioManager(adapter, { name: 'x' }, quiet, [A]);
  await manager.start(A);
  current(adapter).command('next');
  await settle();
  assert.equal(manager.activeStationId, 'a');
  assert.equal(adapter.active.size, 1);
});

test('"next" to a station that fails keeps the current one playing', async () => {
  const adapter = new MockAirPlayAdapter({ startDelayMs: 5 });
  const errors: string[] = [];
  const manager = new RadioManager(adapter, { name: 'x' }, { ...quiet, error: m => errors.push(m) }, [A, BROKEN]);
  await manager.start(A);
  current(adapter).command('next');
  await settle();
  assert.equal(manager.activeStationId, 'a');
  assert.match(errors.join(), /Could not switch to Broken/);
});
