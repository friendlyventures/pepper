import { verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readReleases } from '../../mobile/releases.ts';

const image = 'friendlyventures/pepper-node';
const registry = 'https://ghcr.io/v2/' + image + '/manifests/';
const accept = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json';

// Verify anonymous access, just like a new installation. The deployment job
// tests both binaries before pushing the version and then switching latest.
export async function discoverNode(version, request = fetch,
    trust = readFileSync(new URL('../../node/src/bin/launcher/public.key', import.meta.url), 'utf8').trim(),
    warn = () => {}) {
  if (!version || !readReleases({ node: version })) throw Error('Invalid node version');
  const signal = AbortSignal.timeout(20000);
  const auth = await request('https://ghcr.io/token?service=ghcr.io&scope=repository:' + image + ':pull',
    { signal, redirect: 'error' });
  if (!auth.ok) throw Error('Cannot check public registry access');
  const { token } = await auth.json();
  const get = tag => request(registry + tag, {
    headers: { accept, authorization: 'Bearer ' + token }, signal, redirect: 'error',
  });
  const tagged = await get(version);
  if (tagged.status === 404) return {};
  const latest = await get('latest');
  if (!tagged.ok || !latest.ok) throw Error('Cannot inspect published manifests');
  const digest = tagged.headers.get('docker-content-digest');
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw Error('Missing image digest');
  if (latest.headers.get('docker-content-digest') !== digest) return {};
  const { manifests } = await tagged.json();
  for (const arch of ['amd64', 'arm64']) {
    const entry = manifests?.find(m => m.platform?.os === 'linux' && m.platform.architecture === arch);
    if (!/^sha256:[0-9a-f]{64}$/.test(entry?.digest)) throw Error('Missing Linux ' + arch);
  }
  // An image push and release promotion are separate operations. Don't offer
  // an update until the launcher's anonymous URL serves this signed version.
  if (!/^[A-Za-z0-9_-]{43}$/.test(trust)) throw Error('Pepper node signing key not provisioned');
  const response = await request('https://github.com/' + image + '/releases/latest/download/node-update.json', { signal });
  if (response.status === 404) return {};
  if (!response.ok) throw Error('Cannot check signed node release');
  const { payload, signature } = await response.json();
  const bytes = Buffer.from(payload, 'base64url');
  const key = { format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: trust } };
  if (!verify(null, bytes, key, Buffer.from(signature, 'base64url'))) throw Error('Invalid node release signature');
  const release = JSON.parse(bytes);
  const now = Math.floor(Date.now() / 1000);
  if (release.format !== 'pepper-node-v1' || release.version !== version ||
      !Number.isSafeInteger(release.issued) || !Number.isSafeInteger(release.expires) ||
      release.issued > now + 300 || release.expires <= release.issued) return {};
  if (release.expires <= now) return { withdraw: { node: version } };
  const days = Math.ceil((release.expires - now) / 86400);
  if (days <= 14) warn('Signed node release ' + version + ' expires in ' + days + ' days');
  return { node: version };
}

if (import.meta.main) {
  const cargo = readFileSync(new URL('../../node/Cargo.toml', import.meta.url), 'utf8');
  const version = cargo.match(/^version = "([^"]+)"$/m)?.[1];
  const result = await discoverNode(version, fetch, undefined, message => console.error('::warning::' + message));
  if (!result.node) console.error('::warning::Node ' + version + ' has no matching current signed release');
  console.log(JSON.stringify(result));
}
