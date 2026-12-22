import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/config.js';

const base = {
  platform: 'SimpleRadio',
  target: { name: 'Living-Room' },
  stations: [
    { name: 'Deutschlandfunk', url: 'https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3' },
    { name: 'Bayern 3', url: 'https://dispatcher.rndfnk.com/br/br3/live/mp3/mid' },
  ],
};

test('valid config', () => {
  const { config, errors } = parseConfig(base);
  assert.deepEqual(errors, []);
  assert.equal(config?.name, 'Simple Radio');
  assert.equal(config?.adapter, 'airplay');
  assert.equal(config?.volume, 35);
  assert.deepEqual(config?.target, { name: 'Living-Room' });
  assert.deepEqual(config?.stations.map(s => s.id), ['Deutschlandfunk', 'Bayern 3']);
});

test('missing stations is fatal with a helpful message', () => {
  const { config, errors } = parseConfig({ ...base, stations: undefined });
  assert.equal(config, undefined);
  assert.match(errors.join('\n'), /"stations" must be a non-empty list/);
});

test('missing or empty target is fatal', () => {
  assert.equal(parseConfig({ ...base, target: undefined }).config, undefined);
  const { config, errors } = parseConfig({ ...base, target: { name: '  ' } });
  assert.equal(config, undefined);
  assert.match(errors.join(), /"name" or an "address"/);
});

test('invalid URLs and names are skipped, the rest still works', () => {
  const { config, errors } = parseConfig({
    ...base,
    stations: [
      ...base.stations,
      { name: 'FTP', url: 'ftp://example.org/x.mp3' },
      { name: 'Garbage', url: 'not a url' },
      { name: '', url: 'https://example.org/a.mp3' },
      'just a string',
    ],
  });
  assert.equal(config?.stations.length, 2);
  assert.equal(errors.length, 4);
  assert.match(errors[0]!, /"FTP".*http/);
});

test('no valid stations at all is fatal', () => {
  const { config, errors } = parseConfig({ ...base, stations: [{ name: 'x', url: 'nope' }] });
  assert.equal(config, undefined);
  assert.match(errors.at(-1)!, /No valid stations/);
});

test('duplicate names (case-insensitive) are skipped', () => {
  const { config, errors } = parseConfig({
    ...base,
    stations: [...base.stations, { name: 'bayern 3', url: 'https://example.org/other.mp3' }],
  });
  assert.equal(config?.stations.length, 2);
  assert.match(errors[0]!, /duplicate/);
});

test('an explicit id resolves a duplicate name and becomes the identity', () => {
  const { config, errors } = parseConfig({
    ...base,
    stations: [...base.stations, { id: 'br3-backup', name: 'Bayern 3', url: 'https://example.org/other.mp3' }],
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(config?.stations.map(s => s.id), ['Deutschlandfunk', 'Bayern 3', 'br3-backup']);
});

test('adapter must be airplay or mock', () => {
  assert.equal(parseConfig({ ...base, adapter: 'mock' }).config?.adapter, 'mock');
  const { config, errors } = parseConfig({ ...base, adapter: 'sonos' });
  assert.equal(config, undefined);
  assert.match(errors[0]!, /"airplay" or "mock"/);
});

test('volume is validated with a fallback', () => {
  assert.equal(parseConfig({ ...base, volume: 60 }).config?.volume, 60);
  assert.equal(parseConfig({ ...base, volume: 0 }).config?.volume, 0);
  const { config, errors } = parseConfig({ ...base, volume: 150 });
  assert.equal(config?.volume, 35);
  assert.match(errors[0]!, /"volume"/);
});
