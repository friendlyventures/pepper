import { execFileSync } from 'node:child_process';
import { createHash, randomUUID, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import mime from 'mime-types';
import { checkMobileRelease } from '../../../ci/mobile-release.mjs';
import { checkMobileBundle } from '../../../scripts/check-mobile-bundle.mjs';
import { updateKey } from '../src/updateKey.js';

const mobile = '../mobile';
const { expo } = JSON.parse(readFileSync(`${mobile}/app.json`));
const [platform, ...extra] = process.argv.slice(2);
if (extra.length || (platform && !['ios', 'android'].includes(platform))) {
  throw Error('Expected ios, android or no argument for both');
}

const cert = checkMobileRelease(expo);
if (!process.env.PEPPER_OTA_KEY_PATH) throw Error('Missing PEPPER_OTA_KEY_PATH');
const key = readFileSync(process.env.PEPPER_OTA_KEY_PATH);
const { fileMetadata } = JSON.parse(readFileSync(`${mobile}/dist/metadata.json`));
const files = new Map();

function asset(path, ext) {
  const file = `${mobile}/dist/${path}`;
  const bytes = readFileSync(file);
  if (!ext) checkMobileBundle(bytes);
  const hash = createHash('sha256').update(bytes).digest('base64url');
  // cf parses a leading dash as a flag. A base64url SHA-256 never ends in
  // a dash, so reversed keys start safely and cannot collide with ordinary keys.
  const objectKey = hash.startsWith('-') ? [...hash].reverse().join('') : hash;
  const contentType = ext ? mime.lookup(ext) || 'application/octet-stream' : 'application/javascript';
  files.set(objectKey, { file, contentType });
  return {
    key: ext ? basename(path) : hash,
    hash,
    contentType,
    fileExtension: ext ? `.${ext}` : undefined,
    url: new URL(`/assets/${objectKey}`, expo.updates.url).href,
  };
}

function prepare(os) {
  const runtimeVersion = expo[os]?.runtimeVersion ?? expo.runtimeVersion;
  const pointer = updateKey(os, runtimeVersion);
  if (!pointer) throw Error(`Invalid ${os} runtime version`);
  const build = fileMetadata[os];
  if (!build?.bundle.startsWith(`_expo/static/js/${os}/`)) throw Error(`Missing ${os} export`);
  const id = randomUUID();
  const manifest = JSON.stringify({
    id,
    createdAt: new Date().toISOString(),
    runtimeVersion,
    launchAsset: asset(build.bundle),
    assets: build.assets.map(({ path, ext }) => asset(path, ext)),
    metadata: {},
    extra: { expoClient: expo },
  });
  const signature = sign('sha256', Buffer.from(manifest), key);
  if (!verify('sha256', Buffer.from(manifest), cert, signature)) throw Error('Signing key mismatch');
  const file = `${mobile}/dist/${os === 'ios' ? 'release' : 'release-android'}.json`;
  writeFileSync(file, JSON.stringify({ manifest, signature: signature.toString('base64') }));
  return { pointer, file, id };
}

function put(name, file, type) {
  execFileSync('cf', ['r2', 'objects', 'put', name, '--bucket-name', 'pepper-ota',
    '--file', file, '--content-type', type], { stdio: 'inherit' });
}

// Prepare every requested platform before publishing anything. Upload shared
// assets once and change each signed pointer only after all assets are live.
const releases = (platform ? [platform] : ['ios', 'android']).map(prepare);
for (const [objectKey, { file, contentType }] of files) put(objectKey, file, contentType);
for (const { pointer, file, id } of releases) {
  put(pointer, file, 'application/json');
  console.log(`Published ${id} to ${pointer}`);
}
