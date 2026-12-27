import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanBlob } from './export.mjs';

const sourceRoot = fileURLToPath(new URL('../..', import.meta.url));
const guide = 'apps/node/YEET.md';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function filesIn(root) {
  const files = [];
  function visit(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!prefix && entry.name === '.git') continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw Error(`Symbolic link in public source: ${path}`);
      if (entry.isDirectory()) visit(join(dir, entry.name), path);
      else if (entry.isFile()) files.push(path);
      else throw Error(`Unsupported public source entry: ${path}`);
    }
  }
  visit(root);
  return files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

export function auditSnapshot(directory, verifyManifest = false) {
  const root = resolve(directory);
  const { paths, files: count, treeSha256 } = snapshotDigest(root, true);
  if (paths.includes(guide)) throw Error(`Private deployment guide in public source: ${guide}`);
  if (!paths.includes('.source-export.json')) throw Error('Missing public source export manifest');
  if (!paths.includes('README.md') || !paths.includes('SECURITY.md') ||
      !paths.includes('CONTRIBUTING.md')) throw Error('Missing public source guidance');
  const manifest = JSON.parse(readFileSync(join(root, '.source-export.json'), 'utf8'));
  if (manifest.source !== 'friendlyventures/pepper' ||
      !/^[a-f0-9]{40}$/.test(manifest.commit) ||
      JSON.stringify(manifest.excluded) !== JSON.stringify([guide])) {
    throw Error('Invalid public source export manifest');
  }
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const security = readFileSync(join(root, 'SECURITY.md'), 'utf8');
  if (readme.includes(guide) || !readme.includes('https://github.com/friendlyventures/pepper-source')) {
    throw Error('Public README needs review');
  }
  if (!security.includes('https://github.com/friendlyventures/pepper-source/security/advisories/new') ||
      security.includes('https://github.com/friendlyventures/pepper/security/advisories/new')) {
    throw Error('Public security disclosure needs review');
  }
  if (verifyManifest && (manifest.files !== count || manifest.treeSha256 !== treeSha256)) {
    throw Error('Public source differs from the reviewed export manifest');
  }
  return { files: count, treeSha256, manifestMatches: manifest.files === count && manifest.treeSha256 === treeSha256 };
}

// The sync agent uses the prior public snapshot's own digest when the current
// private branch has a newer binary allowlist or documentation transform.
export function snapshotDigest(directory, scan = false) {
  const root = resolve(directory);
  const paths = filesIn(root);
  const digest = createHash('sha256');
  let count = 0;
  for (const path of paths) {
    const bytes = readFileSync(join(root, path));
    if (scan) scanBlob(path, bytes);
    if (path === '.source-export.json') continue;
    digest.update(path + '\0' + sha256(bytes) + '\n');
    count++;
  }
  return { paths, files: count, treeSha256: digest.digest('hex') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const verify = args.includes('--verify-manifest');
  const directory = args.find(arg => arg !== '--verify-manifest') ?? sourceRoot;
  if (args.length > 2 || args.some(arg => arg !== '--verify-manifest' && arg !== directory)) {
    console.error('Usage: node scripts/open-source/check-snapshot.mjs [--verify-manifest] [DIRECTORY]');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(auditSnapshot(directory, verify)));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
