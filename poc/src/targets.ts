import { discover, type AirPlayDiscoveryResult } from '@apple-protocols/airplay';

/** Human-readable name of a receiver: the mDNS instance name, falling back to the host id. */
export function displayName(result: AirPlayDiscoveryResult): string {
  // fqdn looks like "Kitchen._airplay._tcp.local"
  const instance = result.fqdn.split('._airplay.')[0];
  return instance || result.id;
}

/**
 * Finds one receiver whose name, id or address contains `query` (case-insensitive).
 * Throws with the list of candidates when there is no match or more than one.
 */
export async function findTarget(query: string): Promise<AirPlayDiscoveryResult> {
  const results = await discover({ useCache: false });
  const q = query.toLowerCase();
  const matches = results.filter(r =>
    [displayName(r), r.id, r.address].some(v => v.toLowerCase().includes(q)),
  );

  const list = results.map(r => `  - ${displayName(r)} (${r.address})`).join('\n') || '  (none found)';
  if (matches.length === 0) {
    throw new Error(`No AirPlay receiver matches "${query}". Found:\n${list}`);
  }
  // Prefer an exact name match when several contain the query.
  const exact = matches.filter(r => displayName(r).toLowerCase() === q);
  if (exact.length === 1) return exact[0]!;
  if (matches.length > 1) {
    throw new Error(`"${query}" is ambiguous. Matches:\n${matches.map(r => `  - ${displayName(r)} (${r.address})`).join('\n')}`);
  }
  return matches[0]!;
}
