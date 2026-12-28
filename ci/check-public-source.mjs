import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const reviewedLines = new Set([
  // Reviewed generic documentation and SSRF test examples. New lines need review.
  '87c07c750290c1f16cafcdece842bd9f0f38b94873e16870779a43cc02c41608',
  '1bb52374742afb4e4bc1a43a8c441011a4b9adb66470fda2356f18c9d24ff782',
  'ab77c59d0d4263fee7ad7610ca6f9736d2ea088af7b0c17f22e0c5b6dddd23d7',
  '5e44b905bd1596a78068fef1d4805d74f9c11b1bbc53d146a9d0257e2d1a20a3',
  'ae99be5163a0d39230f94b1b9f1f274f973c17184f56437da2d3bd1203c43672',
  'd60f24400572dd45b0f1acdfd63320dd3048c323ccb371f920a00748cb23312c',
  'c4607df679a2634daaa86d0ceb40e5e539b59948b6c605c7321a980c672acd29',
  '5536bad555141973945f9bce0f764d3e4fc06ee2ca0254b39a8164abd04e6000',
  'ba9b5771336514e9c9a0c05bc4ea3dd97197721790058f9fa47d9c77d49febef',
  '06196712fdf7b04e3c0e659fb472544575076940dcc8a6ba521326f9c1a112a7',
  '244adcd406df29a0b93223677695f9ea707553f8024c0c1cbe8c0dfacd1734bc',
  '94a938bb8febcf4095aa4a1784ec18f85cc520d32c15623e4c01319c37e5dac5',
  '70d96c10553035690bd4862b4b2c2d5806cae4efb2dd7d1da7bd7e9ed05f4744',
  'de1c32e96acb26ba4a821d229aabca1f1a0a84e5475c8a35268b74cfa0d0e628',
]);
const privateAddress = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|(?:fc|fd)[0-9a-f]{2}:[0-9a-f:]*)\b/i;
const privateHost = new RegExp(String.raw`\b(?:${['m5', 'studio'].join('')}|${['mini', 'lab'].join('')}|[a-z0-9.-]+\.ts\.net)\b|\/Users\/shayne\/`, 'i');
const publicMaterial = new Set([
  'apps/desktop/windows/electron/update-public.pem',
  'apps/mobile/certs/pepper.pem',
  'apps/node/src/bin/launcher/public.key',
]);
// Publisher workflows live in the private operations repository. Any new
// public workflow needs an explicit policy review before it can run.
const publicWorkflows = new Set([
  'android-kotlin-security.yml',
  'clang-objc.yml',
  'codeql-swift.yml',
  'codeql-windows-cpp.yml',
  'ios-native-build.yml',
  'ios-swift-security.yml',
  'node-docker-context.yml',
  'node-previews.yml',
  'public-source-guard.yml',
  'security-ci.yml',
  'windows-live.yml',
  'windows.yml',
]);
const reviewedBinaries = new Map(Object.entries(JSON.parse(readFileSync(new URL('./reviewed-binaries.json', import.meta.url), 'utf8'))));
const privateFile = /(?:^|\/)(?:private|state|secrets?)(?:\/|$)|(?:^|\/)(?:\.env(?:\..+)?|[^/]+\.(?:env|pem|key|p8|p12|pfx|jks|keystore|mobileprovision|sqlite|db)|known_hosts|id_ed25519)$/i;
const credentialFile = /(?:^|\/)(?:\.npmrc|\.pypirc|\.netrc|id_rsa|id_ecdsa|kubeconfig|(?:google-services|GoogleService-Info|service[-_]?account|credentials?|auth[-_]?token|firebase[-_]?admin)(?:[.-][^/]*)?\.(?:json|plist|yaml|yml|toml))$/i;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function scanBlob(path, bytes) {
  if ((privateFile.test(path) || credentialFile.test(path)) && !publicMaterial.has(path)) {
    throw Error(`Private file path cannot be published: ${path}`);
  }
  const reviewedDigest = reviewedBinaries.get(path);
  if (reviewedDigest && sha256(bytes) !== reviewedDigest) throw Error(`Reviewed binary changed: ${path}`);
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
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!privateAddress.test(line) && !privateHost.test(line)) continue;
    const fingerprint = sha256(path + '\0' + line.trim());
    if (!reviewedLines.has(fingerprint)) {
      throw Error(`Unreviewed private-network or host pattern: ${path}:${index + 1} sha256:${fingerprint}`);
    }
  }
}

function filesIn(directory) {
  const paths = [];
  function visit(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!prefix && entry.name === '.git') continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw Error(`Symbolic link in public source: ${path}`);
      if (entry.isDirectory()) visit(join(dir, entry.name), path);
      else if (entry.isFile()) paths.push(path);
      else throw Error(`Unsupported public source entry: ${path}`);
    }
  }
  visit(directory);
  return paths.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

export function auditPublicSource(directory = root, repository = process.env.GITHUB_REPOSITORY) {
  const base = resolve(directory);
  const paths = filesIn(base);
  for (const path of ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'LICENSE', 'ASSETS.md']) {
    if (!paths.includes(path)) throw Error(`Missing public source guidance: ${path}`);
  }
  if (paths.includes('apps/node/YEET.md')) throw Error('Private deployment guide in public source');
  if (paths.includes('.source-export.json')) throw Error('Obsolete private export manifest in public source');
  for (const path of paths.filter(path => path.startsWith('.github/workflows/'))) {
    if (!publicWorkflows.has(path.slice('.github/workflows/'.length))) {
      throw Error(`Unreviewed public workflow: ${path}`);
    }
  }
  const license = readFileSync(join(base, 'LICENSE'), 'utf8');
  if (!/Apache License\s+Version 2\.0, January 2004/.test(license) ||
      !license.includes('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION')) {
    throw Error('LICENSE must contain Apache 2.0');
  }
  const security = readFileSync(join(base, 'SECURITY.md'), 'utf8');
  if (repository === 'friendlyventures/pepper-source' || repository === 'friendlyventures/pepper') {
    if (!security.includes(`https://github.com/${repository}/security/advisories/new`)) {
      throw Error('SECURITY.md must link to this repository’s private advisory form');
    }
  }
  for (const path of paths) scanBlob(path, readFileSync(join(base, path)));
  return { files: paths.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , directory] = process.argv;
  if (process.argv.length > 3) {
    console.error('Usage: node ci/check-public-source.mjs [DIRECTORY]');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(auditPublicSource(directory ?? root)));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
