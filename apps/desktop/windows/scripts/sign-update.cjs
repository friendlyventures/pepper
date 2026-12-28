'use strict';

const { sign } = require('node:crypto');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { digest, installerName, payload, verifyManifest } = require('../electron/update-manifest.cjs');

async function signUpdate(file, version, privateKey, publicKey) {
  if (path.basename(file) !== installerName(version)) throw new Error('Unexpected Windows installer name');
  const manifest = {
    version,
    ...(await digest(file)),
    blockmapSha512: (await digest(file + '.blockmap')).sha512,
  };
  manifest.signature = sign(null, payload(manifest), privateKey).toString('base64');
  // Abort the release if the signing secret does not match the key shipped to clients.
  verifyManifest(manifest, publicKey);
  await writeFile(path.join(path.dirname(file), 'windows.json'), JSON.stringify(manifest, null, 2) + '\n');
}

module.exports = { signUpdate };
