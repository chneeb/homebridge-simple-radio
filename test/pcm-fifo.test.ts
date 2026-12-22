import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PcmFifo } from '../src/airplay/pcm-fifo.js';

const frames = (...values: number[]) => Buffer.from(values.flatMap(v => [v, v, v, v]));

test('reads across chunk boundaries in whole frames', () => {
  const fifo = new PcmFifo(4);
  fifo.push(frames(1, 2));
  fifo.push(frames(3));
  assert.equal(fifo.frames, 3);
  assert.deepEqual(fifo.read(2), frames(1, 2));
  assert.deepEqual(fifo.read(5), frames(3));
  assert.equal(fifo.frames, 0);
  assert.equal(fifo.read(1).length, 0);
});

test('splits a chunk on read and drop', () => {
  const fifo = new PcmFifo(4);
  fifo.push(frames(1, 2, 3, 4));
  assert.deepEqual(fifo.read(1), frames(1));
  fifo.drop(2);
  assert.deepEqual(fifo.read(10), frames(4));
});
