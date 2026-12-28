import { readFileSync } from 'node:fs';
import { readReleases } from '../../mobile/releases.ts';
import { createR2Publisher } from '../src/r2Publisher.js';

// Emergency restoration only. A checkout must never carry a stale copy that
// can accidentally overwrite the latest verified builds.
const [mode, file, ...rest] = process.argv.slice(2);
if (mode !== '--restore' || !file || rest.length) {
  throw new Error('CI publishes releases automatically. For withdrawals see apps/backend/README.md.');
}
const bytes = readFileSync(file);
if (!readReleases(JSON.parse(bytes.toString('utf8')))) throw new Error('Invalid release index');
const publisher = createR2Publisher();
try {
  await publisher.putVerified('releases.json', bytes, 'application/json');
} finally {
  publisher.close();
}
