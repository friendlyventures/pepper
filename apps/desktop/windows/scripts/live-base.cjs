'use strict';

// Post-publication only. Verify both releases before starting the older binary.
const path = require('node:path');
const { rename, writeFile } = require('node:fs/promises');
const { checkUpdate, stageUpdate } = require('../electron/update-download.cjs');
const { releaseKey, verifyManifest, versionNumber } = require('../electron/update-manifest.cjs');
const { version } = require('../package.json');

async function main() {
  const { UPGRADE_FROM: base, RUNNER_TEMP: cache } = process.env;
  if (versionNumber(base) >= versionNumber(version)) throw new Error('Expected an older version');
  const options = { current: base, signal: AbortSignal.timeout(240_000), key: await releaseKey() };
  const update = await checkUpdate(options);
  if (update?.version !== version) throw new Error('Public update does not match checkout');
  const url = 'https://github.com/friendlyventures/pepper-windows/releases/download/v' + base + '/windows.json';
  const response = await fetch(url, { signal: options.signal });
  if (!response.ok) throw new Error('Missing base release');
  const manifest = verifyManifest(await response.json(), options.key);
  if (manifest.version !== base) throw new Error('Unexpected base version');
  const { file } = await stageUpdate({ ...options, current: '0.0.0', cache, manifest });
  await rename(file, path.join(cache, 'base.exe'));
  await writeFile(path.join(cache, 'update.json'), JSON.stringify(update));
  console.log('Verified Pepper ' + base + ' and signed offer for ' + version);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
