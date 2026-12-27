'use strict';

const { mkdtemp } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { checkUpdate, stageUpdate } = require('../electron/update-download.cjs');
const { releaseKey, versionNumber } = require('../electron/update-manifest.cjs');
const { version } = require('../package.json');

async function main() {
  const expected = process.env.UPGRADE_FROM;
  if (versionNumber(expected) >= versionNumber(version)) throw new Error('Upgrade requires an older release');

  // The dispatch input only asserts the version. The updater owns all URLs and verification.
  const key = await releaseKey();
  const options = { current: '0.0.0', key, signal: AbortSignal.timeout(240_000) };
  const manifest = await checkUpdate(options);
  if (manifest?.version !== expected) throw new Error(`Expected ${expected}, got ${manifest?.version} from latest`);
  const cache = await mkdtemp(path.join(tmpdir(), 'pepper-upgrade-'));
  const { file } = await stageUpdate({ ...options, manifest, cache });
  console.log(file);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
