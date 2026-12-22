import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LinearResampler } from '../src/airplay/resampler.js';

function sine(freq: number, rate: number, n: number, offset = 0): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * freq * (i + offset)) / rate));
}

test('passthrough at equal rates', () => {
  const r = new LinearResampler(44100, 44100);
  const input = [sine(440, 44100, 100)];
  assert.equal(r.process(input)[0], input[0]);
});

test('48k → 44.1k: output length matches the ratio over many blocks', () => {
  const r = new LinearResampler(48000, 44100);
  let inTotal = 0, outTotal = 0;
  for (let b = 0; b < 100; b++) {
    const n = 1152; // one MP3 frame
    outTotal += r.process([sine(440, 48000, n, inTotal)])[0]!.length;
    inTotal += n;
  }
  const expected = (inTotal * 44100) / 48000;
  assert.ok(Math.abs(outTotal - expected) <= 1, `${outTotal} vs ${expected}`);
});

test('48k → 44.1k: continuous across block boundaries (matches a 440 Hz sine at 44.1k)', () => {
  const r = new LinearResampler(48000, 44100);
  const out: number[] = [];
  let inTotal = 0;
  for (const n of [1152, 1000, 7, 1152, 2000]) {
    out.push(...r.process([sine(440, 48000, n, inTotal)])[0]!);
    inTotal += n;
  }
  const ideal = sine(440, 44100, out.length);
  const maxErr = Math.max(...out.map((v, i) => Math.abs(v - ideal[i]!)));
  assert.ok(maxErr < 0.01, `max error ${maxErr}`);
});

test('stereo channels are processed independently', () => {
  const r = new LinearResampler(48000, 44100);
  const [l, rr] = r.process([new Float32Array(480).fill(0.5), new Float32Array(480).fill(-0.25)]);
  assert.ok(l!.every(v => Math.abs(v - 0.5) < 1e-6));
  assert.ok(rr!.every(v => Math.abs(v + 0.25) < 1e-6));
});
