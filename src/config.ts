import type { TargetSelector } from './adapter.js';

export type StationConfig = {
  /** Stable identity, used for the accessory UUID: the configured `id`, else the name. */
  readonly id: string;
  readonly name: string;
  readonly url: string;
};

export type RadioConfig = {
  readonly name: string;
  readonly adapter: 'airplay' | 'mock';
  /** 0–100. */
  readonly volume: number;
  readonly target: TargetSelector;
  readonly stations: readonly StationConfig[];
};

export type ConfigResult = {
  /** Undefined when the configuration is unusable as a whole. */
  readonly config?: RadioConfig;
  /** Problems found; with a config these are skipped entries, without one they are fatal. */
  readonly errors: string[];
};

/**
 * Validates the raw platform config. Never throws: a bad station is skipped with an error so the
 * remaining ones still work, and only problems that leave nothing to run are fatal.
 */
export function parseConfig(raw: Record<string, unknown>): ConfigResult {
  const errors: string[] = [];

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Simple Radio';

  const adapter = raw.adapter ?? 'airplay';
  if (adapter !== 'airplay' && adapter !== 'mock') {
    return { errors: [`"adapter" must be "airplay" or "mock", got ${JSON.stringify(adapter)}`] };
  }

  let volume = 35;
  if (raw.volume !== undefined) {
    if (typeof raw.volume === 'number' && raw.volume >= 0 && raw.volume <= 100) volume = Math.round(raw.volume);
    else errors.push(`"volume" must be a number from 0 to 100; using ${volume}`);
  }

  const target = parseTarget(raw.target, errors);
  if (!target) return { errors };

  if (!Array.isArray(raw.stations) || raw.stations.length === 0) {
    return { errors: [...errors, '"stations" must be a non-empty list of { "name", "url" } entries'] };
  }

  const stations: StationConfig[] = [];
  const seenIds = new Map<string, string>();
  raw.stations.forEach((entry: unknown, index) => {
    const where = `stations[${index}]`;
    if (typeof entry !== 'object' || entry === null) {
      errors.push(`${where}: must be an object with "name" and "url"; skipped`);
      return;
    }
    const e = entry as Record<string, unknown>;
    const stationName = typeof e.name === 'string' ? e.name.trim() : '';
    if (!stationName) {
      errors.push(`${where}: "name" is missing or empty; skipped`);
      return;
    }
    const label = `${where} "${stationName}"`;
    const url = parseStreamUrl(e.url);
    if (!url) {
      errors.push(`${label}: "url" must be an http:// or https:// URL; skipped`);
      return;
    }
    const explicitId = typeof e.id === 'string' && e.id.trim() ? e.id.trim() : undefined;
    if (e.id !== undefined && !explicitId) {
      errors.push(`${label}: "id" must be a non-empty string; skipped`);
      return;
    }
    const id = explicitId ?? stationName;
    const key = id.toLowerCase();
    const clash = seenIds.get(key);
    if (clash) {
      errors.push(`${label}: duplicate of ${clash} (${explicitId ? '"id"' : 'name'} "${id}"); skipped. Give one of them a unique "id".`);
      return;
    }
    seenIds.set(key, label);
    stations.push({ id, name: stationName, url });
  });

  if (stations.length === 0) {
    return { errors: [...errors, 'No valid stations configured'] };
  }
  return { config: { name, adapter, volume, target, stations }, errors };
}

function parseTarget(raw: unknown, errors: string[]): TargetSelector | undefined {
  if (typeof raw !== 'object' || raw === null) {
    errors.push('"target" must be an object with "name" (e.g. "Living-Room") and/or "address"');
    return undefined;
  }
  const t = raw as Record<string, unknown>;
  const name = typeof t.name === 'string' && t.name.trim() ? t.name.trim() : undefined;
  const address = typeof t.address === 'string' && t.address.trim() ? t.address.trim() : undefined;
  if (!name && !address) {
    errors.push('"target" needs a "name" or an "address"');
    return undefined;
  }
  return { ...(name && { name }), ...(address && { address }) };
}

function parseStreamUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}
