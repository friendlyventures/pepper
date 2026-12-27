'use strict';

const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { mkdir, rename, rm, stat, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { installerName, versionNumber, verifyManifest, verifyInstaller } = require('./update-manifest.cjs');

const releases = 'https://github.com/friendlyventures/pepper-windows/releases';
const hosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const release = version => `${releases}/download/v${version}`;
const installer = version => `${release(version)}/${installerName(version)}`;

// Keep update traffic out of the renderer and its cookies. Bound response sizes even
// for chunked bodies and require an actual partial response to every range request.
async function* download(url, limit, signal, range) {
  const headers = { 'Accept-Encoding': 'identity' };
  if (range) headers.Range = `bytes=${range.start}-${range.end - 1}`;
  const timeout = limit <= 4096 ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : signal;
  for (let hops = 0; hops < 5; hops++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !hosts.has(target.host) || target.username || target.password) {
      throw new Error('Unexpected update host');
    }
    const response = await fetch(target, { headers, signal: timeout, redirect: 'manual', credentials: 'omit' });
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      await response.body?.cancel();
      url = new URL(response.headers.get('location'), target);
      continue;
    }
    if (
      response.status !== (range ? 206 : 200) ||
      Number(response.headers.get('content-length')) > limit ||
      (range && response.headers.get('content-range') !== `bytes ${range.start}-${range.end - 1}/${range.size}`)
    ) {
      await response.body?.cancel();
      throw new Error('Unexpected update response');
    }
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > limit) throw new Error('Oversized update response');
      yield chunk;
    }
    if (range && length !== limit) throw new Error('Incomplete update range');
    return;
  }
  throw new Error('Too many update redirects');
}

async function bytes(url, limit, signal) {
  return Buffer.concat(await Array.fromAsync(download(url, limit, signal)));
}

async function readManifest(base, key, signal) {
  return verifyManifest(JSON.parse(await bytes(base + '/windows.json', 4096, signal)), key);
}

async function blockmap(manifest, signal) {
  const data = await bytes(installer(manifest.version) + '.blockmap', 4 * 1024 * 1024, signal);
  if (createHash('sha512').update(data).digest('base64') !== manifest.blockmapSha512) {
    throw new Error('Invalid release blockmap');
  }
  return JSON.parse(gunzipSync(data, { maxOutputLength: 16 * 1024 * 1024 }));
}

async function* differential(previous, update, oldFile, signal) {
  // Release automation uses the same manifest reader without installing Electron.
  const { computeOperations, OperationKind } = require('electron-updater/out/differentialDownloader/downloadPlanBuilder');
  const oldMap = await blockmap(previous, signal);
  const newMap = await blockmap(update, signal);
  if (oldMap.version !== newMap.version) throw new Error('Incompatible blockmaps');
  // Use electron-updater's pinned NSIS planner, with our own authenticated metadata,
  // single ranges for GitHub, and end-to-end verification even for cache hits.
  const plan = computeOperations(oldMap, newMap, { info() {}, warn() {} });
  const ranges = plan.filter(op => op.kind === OperationKind.DOWNLOAD);
  if (ranges.length > 128 || plan.length === ranges.length) throw new Error('Prefer full download');
  for (const { kind, start, end } of plan) {
    signal.throwIfAborted();
    if (kind === OperationKind.COPY) {
      yield* createReadStream(oldFile, { start, end: end - 1, signal });
    } else {
      yield* download(installer(update.version), end - start, signal, { start, end, size: update.size });
    }
  }
}

async function checkUpdate({ current, key, signal }) {
  const manifest = await readManifest(releases + '/latest/download', key, signal);
  return versionNumber(manifest.version) > versionNumber(current) ? manifest : null;
}

// Pin the exact signed release offered in the title bar, even if latest
// has changed since the last foreground or background check.
async function stageUpdate({ current, cache, key, signal, manifest }) {
  verifyManifest(manifest, key);
  if (versionNumber(manifest.version) <= versionNumber(current)) return null;
  const file = path.join(cache, 'signed', installerName(manifest.version));
  const partial = file + '.partial';
  const oldFile = path.join(cache, 'installer.exe'); // electron-builder's per-user NSIS cache
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await verifyInstaller(file, manifest);
    return { file, manifest };
  } catch {
    await rm(file, { force: true });
  }
  async function stage(source) {
    await writeFile(partial, source, { flag: 'wx', signal });
    await verifyInstaller(partial, manifest);
    await rename(partial, file);
  }
  try {
    await rm(partial, { force: true });
    const cached = await stat(oldFile);
    const previous = await readManifest(release(current), key, signal);
    if (previous.version !== current || cached.size !== previous.size) throw new Error('No matching installer');
    await stage(differential(previous, manifest, oldFile, signal));
  } catch {
    await rm(partial, { force: true });
    signal.throwIfAborted();
    try {
      await stage(download(installer(manifest.version), manifest.size, signal));
    } finally {
      await rm(partial, { force: true });
    }
  }
  return { file, manifest };
}

module.exports = { checkUpdate, stageUpdate };
