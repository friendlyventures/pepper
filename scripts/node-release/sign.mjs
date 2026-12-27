// The wire format is a signed manifest and a fixed sequence of exact files.
// No path, URL, unpack command or install script comes from a release.
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [version, minimum, keyPath, output, amd64, arm64, setup] = process.argv.slice(2);
if (process.argv.length !== 9) {
  throw Error('Usage: node sign.mjs VERSION MINIMUM PRIVATE_KEY OUT AMD64 ARM64 SETUP');
}
function components(value) {
  const parts = value.split('.').map(Number);
  if (parts.length !== 3 || parts.join('.') !== value ||
      !parts.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) {
    throw Error('Expected a numeric x.y.z version');
  }
  return parts;
}
const to = components(version);
const from = components(minimum);
const i = from.findIndex((n, i) => n !== to[i]);
if (i !== -1 && from[i] > to[i]) throw Error('Minimum version exceeds target');
const key = createPrivateKey(readFileSync(keyPath));
if (key.asymmetricKeyType !== 'ed25519') throw Error('Expected an Ed25519 signing key');
const trust = new URL('../../apps/node/src/bin/launcher/public.key', import.meta.url);
if (createPublicKey(key).export({ format: 'jwk' }).x !== readFileSync(trust, 'utf8').trim()) {
  throw Error('Wrong release key for this launcher');
}

mkdirSync(output, { recursive: true });
const assets = ['index.html', 'app.js', 'style.css', 'mark.svg', 'wordmark.svg', 'admin.html', 'admin.js', 'admin.css']
  .map(name => readFileSync(join(setup, name)));
function bundle(arch, binary) {
  const files = [readFileSync(binary), ...assets];
  const entries = files.map((data, index) => {
    if (!data.length || data.length > (index === 0 ? 128 : 2) * 1024 * 1024) {
      throw Error('Invalid bundle file size');
    }
    return {
      bytes: data.length,
      sha256: createHash('sha256').update(data).digest('base64url'),
    };
  });
  writeFileSync(join(output, 'node-' + arch + '.bin'), Buffer.concat(files), { flag: 'wx' });
  return entries;
}
const issued = Math.floor(Date.now() / 1000);
const payload = Buffer.from(JSON.stringify({
  format: 'pepper-node-v1', version, minimum, issued, expires: issued + 90 * 86400,
  amd64: bundle('amd64', amd64),
  arm64: bundle('arm64', arm64),
}));
const envelope = {
  payload: payload.toString('base64url'),
  signature: sign(null, payload, key).toString('base64url'),
};
writeFileSync(join(output, 'node-update.json'), JSON.stringify(envelope) + '\n', { flag: 'wx' });
