import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readReleases } from '../../mobile/releases.ts';

// Emergency restoration only. A checkout must never carry a stale copy that
// can accidentally overwrite the latest verified builds.
const [mode, file, ...rest] = process.argv.slice(2);
if (mode !== '--restore' || !file || rest.length) {
  throw new Error('CI publishes releases automatically. For withdrawals see apps/backend/README.md.');
}
if (!readReleases(JSON.parse(readFileSync(file, 'utf8')))) throw new Error('Invalid release index');
execFileSync('cf', ['r2', 'objects', 'put', 'releases.json', '--bucket-name', 'pepper-ota',
  '--file', file, '--content-type', 'application/json'], { stdio: 'inherit' });
