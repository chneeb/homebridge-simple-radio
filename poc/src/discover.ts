/**
 * POC step 1: list AirPlay receivers on the LAN with what matters for streaming.
 *
 *   npm run discover            # summary
 *   npm run discover -- --txt   # also dump TXT records and feature flags
 */
import {
  AirPlayFeatureFlags,
  describeFlags,
  discover,
  getPairingRequirement,
  hasFeatureFlag,
  isPasswordRequired,
} from '@apple-protocols/airplay';
import { displayName } from './targets.ts';

const verbose = process.argv.includes('--txt');

const results = await discover({ useCache: false });

if (results.length === 0) {
  console.log('No AirPlay receivers found. Check that this machine is on the same LAN/VLAN as the HomePod and that mDNS (UDP 5353) is not blocked.');
  process.exit(1);
}

console.log(`Found ${results.length} AirPlay receiver(s):\n`);
for (const r of results) {
  const txt = r.txt as Record<string, string>;
  const features = r.features;
  console.log(`${displayName(r)}`);
  console.log(`  host:       ${r.id}`);
  console.log(`  address:    ${r.address}:${r.service.port}`);
  console.log(`  model:      ${txt.model ?? txt.am ?? 'unknown'}`);
  console.log(`  pairing:    ${getPairingRequirement(txt)}${isPasswordRequired(txt) ? ' (password required!)' : ''}`);
  if (features !== undefined) {
    console.log(`  PTP:        ${hasFeatureFlag(features, AirPlayFeatureFlags.SupportsPTP!) ? 'yes' : 'no'}`);
    console.log(`  buffered:   ${hasFeatureFlag(features, AirPlayFeatureFlags.SupportsBufferedAudio!) ? 'yes' : 'no'}`);
  }
  if (verbose) {
    console.log(`  txt:        ${JSON.stringify(txt)}`);
    if (features !== undefined) console.log(`  flags:      ${describeFlags(features).join(', ')}`);
  }
  console.log();
}

// The mDNS socket may keep the event loop alive.
process.exit(0);
