'use strict';

const { createHash, createPublicKey, verify } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

// The first shipped installer must carry its own verification key. Never
// accept a private PEM or fall back to an unrelated product's trust root.
async function releaseKey() {
  const pem = await readFile(path.join(__dirname, 'update-public.pem'), 'utf8');
  if (!pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Provision the Pepper Windows update public key');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 update key');
  return key;
}

function versionNumber(version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version)) {
    throw new Error('Invalid Windows release version');
  }
  return version.split('.').reduce((value, part) => value * 100000 + Number(part), 0);
}

function installerName(version) {
  versionNumber(version);
  return `Pepper-Setup-${version}-x64.exe`;
}

async function digest(file) {
  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha512: hash.digest('base64') };
}

function decode(value) {
  if (typeof value !== 'string' || value.length !== 88) throw new Error('Invalid update metadata');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 64 || bytes.toString('base64') !== value) throw new Error('Invalid update metadata');
  return bytes;
}

// A dedicated signature domain and fixed field order bind both artifacts to one Windows release.
function payload({ version, size, sha512, blockmapSha512 }) {
  versionNumber(version);
  if (!Number.isSafeInteger(size) || size < 1 || size > 1024 ** 3) throw new Error('Invalid installer size');
  decode(sha512);
  decode(blockmapSha512);
  return Buffer.from(
    JSON.stringify(['com.friendlyventures.pepper/windows-x64/nsis/v1', version, size, sha512, blockmapSha512]),
  );
}

function verifyManifest(manifest, key) {
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    !manifest ||
    Object.keys(manifest).length !== 5 ||
    !verify(null, payload(manifest), key, decode(manifest.signature))
  ) {
    throw new Error('Invalid Windows update signature');
  }
  return manifest;
}

async function verifyInstaller(file, manifest) {
  const { size, sha512 } = await digest(file);
  if (size !== manifest.size || sha512 !== manifest.sha512) throw new Error('Invalid Windows installer');
}

module.exports = { releaseKey, installerName, versionNumber, digest, payload, verifyManifest, verifyInstaller };
