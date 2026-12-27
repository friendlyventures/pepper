'use strict';

// Re-download the release, independently of the signing machine's artifact cache.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { appendFile, mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { checkUpdate } = require('../electron/update-download.cjs');
const { releaseKey, digest, installerName, verifyInstaller, verifyManifest, versionNumber } = require('../electron/update-manifest.cjs');
const repository = 'friendlyventures/pepper-windows';
const releases = 'https://github.com/' + repository + '/releases';

async function output(name, value) {
  const line = name + '=' + value;
  console.log(line);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, line + '\n');
}

async function main(mode) {
  if (!['--latest', '--draft', '--public'].includes(mode)) throw new Error('Unknown verification mode');
  const key = await releaseKey();
  const readLatest = () => checkUpdate({ current: '0.0.0', key, signal: AbortSignal.timeout(30000) });
  let latest = mode === '--draft' ? null : await readLatest();
  // CI verifies the public feed independently of an unreleased version in source.
  const version = mode === '--latest' ? latest?.version : require('../package.json').version;
  if (!version) throw new Error('Missing Windows release');
  // GitHub can still redirect anonymous clients to the previous signed
  // release for a minute. Only wait on that specific propagation delay.
  if (mode === '--public') {
    for (const ms of [15000, 30000, 45000]) {
      if (!latest || versionNumber(latest.version) >= versionNumber(version)) break;
      console.log('Waiting for public update metadata for', version);
      await delay(ms);
      latest = await readLatest();
    }
  }
  const tag = 'v' + version;
  const installer = installerName(version);
  const dir = await mkdtemp(path.join(tmpdir(), 'pepper-verify-'));
  const file = name => path.join(dir, name);
  try {
    if (mode === '--draft') {
      execFileSync('gh', ['release', 'download', tag, '-R', repository, '-D', dir], { stdio: 'inherit' });
    } else {
      // Exercise the same anonymous latest URL and signature check as installed apps.
      if (latest?.version !== version) throw new Error('Latest update does not point to ' + tag);
      for (const [name, limit] of [['windows.json', 4096], ['SHA256SUMS', 4096],
        [installer + '.blockmap', 4 * 1024 * 1024], [installer, latest.size]]) {
        execFileSync('curl', ['-fsSL', '--proto', '=https', '--max-time', '300', '--max-filesize', String(limit),
          '-o', file(name), `${releases}/download/${tag}/${name}`], { stdio: 'inherit' });
      }
    }
    const manifest = verifyManifest(JSON.parse(await readFile(file('windows.json'), 'utf8')), key);
    if (manifest.version !== version) throw new Error('Unexpected version in signed manifest');
    if (latest && manifest.signature !== latest.signature) throw new Error('Latest and tagged manifests disagree');
    await verifyInstaller(file(installer), manifest);
    if ((await digest(file(installer + '.blockmap'))).sha512 !== manifest.blockmapSha512) {
      throw new Error('Invalid blockmap');
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file(installer))) hash.update(chunk);
    const line = hash.digest('hex') + '  ' + installer;
    if ((await readFile(file('SHA256SUMS'), 'utf8')).trim() !== line) throw new Error('Invalid SHA256SUMS');
    console.log('Verified', mode, line);
    if (mode === '--latest') await output('version', version);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
}
