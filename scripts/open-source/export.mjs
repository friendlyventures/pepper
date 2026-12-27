import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const repository = 'friendlyventures/pepper';
const excluded = new Set(['apps/node/YEET.md']);
const reviewedLines = new Set([
  // Only exact, previously reviewed generic documentation and SSRF test lines.
  // A changed line must be reviewed before it can enter the public mirror.
  '87c07c750290c1f16cafcdece842bd9f0f38b94873e16870779a43cc02c41608',
  '1bb52374742afb4e4bc1a43a8c441011a4b9adb66470fda2356f18c9d24ff782',
  'ab77c59d0d4263fee7ad7610ca6f9736d2ea088af7b0c17f22e0c5b6dddd23d7',
  '5e44b905bd1596a78068fef1d4805d74f9c11b1bbc53d146a9d0257e2d1a20a3',
  'ae99be5163a0d39230f94b1b9f1f274f973c17184f56437da2d3bd1203c43672',
  'd60f24400572dd45b0f1acdfd63320dd3048c323ccb371f920a00748cb23312c',
  'c4607df679a2634daaa86d0ceb40e5e539b59948b6c605c7321a980c672acd29',
  '5536bad555141973945f9bce0f764d3e4fc06ee2ca0254b39a8164abd04e6000',
  'ba9b5771336514e9c9a0c05bc4ea3dd97197721790058f9fa47d9c77d49febef',
  // The generic CGNAT address in the SSRF regression test, not a deployment.
  '06196712fdf7b04e3c0e659fb472544575076940dcc8a6ba521326f9c1a112a7',
  // The generic unique-local IPv6 address in the same SSRF regression test.
  '244adcd406df29a0b93223677695f9ea707553f8024c0c1cbe8c0dfacd1734bc',
  // The export guard and its deliberately unsafe regression examples.
  '94a938bb8febcf4095aa4a1784ec18f85cc520d32c15623e4c01319c37e5dac5',
  '70d96c10553035690bd4862b4b2c2d5806cae4efb2dd7d1da7bd7e9ed05f4744',
  'de1c32e96acb26ba4a821d229aabca1f1a0a84e5475c8a35268b74cfa0d0e628',
]);
const privateAddress = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|(?:fc|fd)[0-9a-f]{2}:[0-9a-f:]*)\b/i;
const privateHost = /\b(?:m5studio|minilab|[a-z0-9.-]+\.ts\.net)\b|\/Users\/shayne\//i;
const publicMaterial = new Set([
  'apps/desktop/windows/electron/update-public.pem',
  'apps/mobile/certs/pepper.pem',
  'apps/node/src/bin/launcher/public.key',
]);
// Each binary was reviewed for embedded metadata before its exact digest was
// recorded. A new or changed binary needs a fresh review before publication.
const reviewedBinaries = new Map(Object.entries(JSON.parse(readFileSync(new URL('./reviewed-binaries.json', import.meta.url), 'utf8'))));
const privateFile = /(?:^|\/)(?:private|state|secrets?)(?:\/|$)|(?:^|\/)(?:\.env(?:\..+)?|[^/]+\.(?:env|pem|key|p8|p12|pfx|jks|keystore|mobileprovision|sqlite|db)|known_hosts|id_ed25519)$/i;
const credentialFile = /(?:^|\/)(?:\.npmrc|\.pypirc|\.netrc|id_rsa|id_ecdsa|kubeconfig|(?:google-services|GoogleService-Info|service[-_]?account|credentials?|auth[-_]?token|firebase[-_]?admin)(?:[.-][^/]*)?\.(?:json|plist|yaml|yml|toml))$/i;
const podspecs = [
  'PepperActions', 'PepperIroh', 'PepperLayout', 'PepperLocation',
  'PepperPasskeys', 'PepperPreview', 'PepperUpdates',
];
const replacements = new Map([
  ...podspecs.map(name => [
    `apps/mobile/modules/${name.replace('Pepper', 'pepper-').toLowerCase()}/ios/${name}.podspec`,
    ['https://github.com/friendlyventures/pepper', 'https://github.com/friendlyventures/pepper-source', 2],
  ]),
]);

function git(...args) {
  return execFileSync('git', ['-C', root, ...args], { maxBuffer: 16 * 1024 * 1024 });
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function scanBlob(path, bytes) {
  if ((privateFile.test(path) || credentialFile.test(path)) && !publicMaterial.has(path)) {
    throw Error(`Private file path cannot be exported: ${path}`);
  }
  const reviewedDigest = reviewedBinaries.get(path);
  if (reviewedDigest && sha256(bytes) !== reviewedDigest) {
    throw Error(`Reviewed binary changed: ${path}`);
  }
  if (bytes.includes(0)) {
    if (!reviewedDigest) throw Error(`Unreviewed binary file: ${path}`);
    return;
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    if (!reviewedDigest) throw Error(`Unreviewed binary file: ${path}`);
    return;
  }
  if (reviewedDigest) throw Error(`Reviewed binary changed format: ${path}`);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!privateAddress.test(line) && !privateHost.test(line)) continue;
    const fingerprint = sha256(path + '\0' + line.trim());
    if (!reviewedLines.has(fingerprint)) {
      throw Error(`Unreviewed private-network or host pattern: ${path}:${i + 1} sha256:${fingerprint}`);
    }
  }
}

function publicText(path, bytes) {
  const replacement = replacements.get(path);
  if (!replacement) return bytes;
  const [from, to, expected = 1] = replacement;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.split(from).length - 1 !== expected) {
    throw Error(`Review public documentation transform: ${path}`);
  }
  return Buffer.from(text.replaceAll(from, to));
}

function tracked(ref) {
  return git('ls-tree', '-r', '-z', '--full-tree', ref)
    .toString('utf8').split('\0').filter(Boolean).map(line => {
      const match = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/.exec(line);
      if (!match) throw Error('Unsupported Git tree entry');
      const [, mode, oid, path] = match;
      if (isAbsolute(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw Error('Unsafe Git tree path');
      }
      return { mode, oid, path };
    });
}

export function exportTree(output, ref = 'HEAD') {
  const out = resolve(output);
  const source = resolve(root);
  if (out === source || out.startsWith(source + sep)) throw Error('Export directory must be outside the source checkout');
  if (existsSync(out) && readdirSync(out).length) throw Error('Export directory must be empty');
  const remote = git('remote', 'get-url', 'origin').toString('utf8').trim();
  if (!/^(?:git@github\.com:|https:\/\/github\.com\/)friendlyventures\/pepper(?:\.git)?$/.test(remote)) {
    throw Error('Expected the private Pepper source repository');
  }
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).toString('utf8').trim();
  const files = tracked(commit);
  for (const path of reviewedBinaries.keys()) {
    if (!files.some(file => file.path === path)) throw Error(`Reviewed binary is missing: ${path}`);
  }
  for (const path of replacements.keys()) {
    if (!files.some(file => file.path === path)) throw Error(`Required public source transform is missing: ${path}`);
  }
  if (!files.some(file => file.path === 'LICENSE') || !files.some(file => file.path === 'ASSETS.md') ||
      !files.some(file => file.path === 'CONTRIBUTING.md')) {
    throw Error('Apache license, artwork provenance, and contribution guidance are required');
  }
  if (!files.some(file => file.path === 'apps/node/YEET.md')) {
    throw Error('Private deployment guide exclusion no longer matches the source tree');
  }
  // Validate the full commit before writing any file, so a rejected source
  // cannot leave behind an incomplete snapshot for someone to publish.
  const payloads = [];
  for (const file of files) {
    if (excluded.has(file.path)) continue;
    const bytes = publicText(file.path, git('cat-file', 'blob', file.oid));
    scanBlob(file.path, bytes);
    payloads.push({ file, bytes });
  }
  const digest = createHash('sha256');
  let count = 0;
  for (const { file, bytes } of payloads) {
    const destination = resolve(out, file.path);
    if (!relative(out, destination) || relative(out, destination).startsWith('..')) {
      throw Error('Unsafe export destination');
    }
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, bytes, { mode: file.mode === '100755' ? 0o755 : 0o644 });
    digest.update(file.path + '\0' + sha256(bytes) + '\n');
    count++;
  }
  const manifest = {
    source: repository,
    commit,
    excluded: [...excluded].sort(),
    transformed: [...replacements.keys()].sort(),
    files: count,
    treeSha256: digest.digest('hex'),
  };
  writeFileSync(resolve(out, '.source-export.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , output, ref] = process.argv;
  if (!output || process.argv.length > 4) {
    console.error('Usage: node scripts/open-source/export.mjs OUTPUT_DIR [REF]');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(exportTree(output, ref)));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
