'use strict';

const { createPrivateKey, sign } = require('node:crypto');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { releaseKey, digest, installerName, payload, verifyManifest } = require('../electron/update-manifest.cjs');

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

async function main() {
  const encoded = process.env.PEPPER_WINDOWS_UPDATE_PRIVATE_KEY_BASE64;
  if (!encoded) throw new Error('Missing PEPPER_WINDOWS_UPDATE_PRIVATE_KEY_BASE64');
  const privateKey = createPrivateKey(Buffer.from(encoded, 'base64'));
  const publicKey = await releaseKey();
  await signUpdate(process.argv[2], require('../package.json').version, privateKey, publicKey);
}

if (require.main === module)
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });

module.exports = { signUpdate };
