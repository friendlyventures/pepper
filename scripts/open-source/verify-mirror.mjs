import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshotDigest } from './check-snapshot.mjs';

const publicRemote = /^(?:git@github\.com:|https:\/\/github\.com\/)friendlyventures\/pepper-source(?:\.git)?$/;
const privateRepository = 'friendlyventures/pepper';

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

export function verifyMirror(directory, expectedCommit, allowedRemote = publicRemote) {
  const root = resolve(directory);
  if (!/^[0-9a-f]{40}$/.test(expectedCommit)) throw Error('Missing trusted public mirror commit');
  const remote = git(root, 'remote', 'get-url', 'origin');
  if (typeof allowedRemote === 'string' ? remote !== allowedRemote : !allowedRemote.test(remote)) {
    throw Error('Expected the public Pepper source repository');
  }
  git(root, 'fetch', '-q', '--no-tags', 'origin', 'main');
  const head = git(root, 'rev-parse', 'HEAD');
  const upstream = git(root, 'rev-parse', 'FETCH_HEAD');
  if (head !== expectedCommit || upstream !== expectedCommit) {
    throw Error('Public main changed since the last approved mirror sync');
  }
  if (git(root, 'status', '--porcelain', '--untracked-files=all')) {
    throw Error('Public mirror checkout has local changes');
  }
  const { paths, files, treeSha256 } = snapshotDigest(root);
  if (paths.includes('apps/node/YEET.md') || !paths.includes('.source-export.json')) {
    throw Error('Public mirror contains excluded content or lacks its manifest');
  }
  const manifest = JSON.parse(readFileSync(join(root, '.source-export.json'), 'utf8'));
  if (manifest.source !== privateRepository || !/^[0-9a-f]{40}$/.test(manifest.commit) ||
      manifest.files !== files || manifest.treeSha256 !== treeSha256) {
    throw Error('Public main differs from its last approved export');
  }
  return { publicCommit: head, sourceCommit: manifest.commit, files, treeSha256 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , directory] = process.argv;
  if (!directory || process.argv.length !== 3) {
    console.error('Usage: node scripts/open-source/verify-mirror.mjs PUBLIC_CHECKOUT');
    process.exitCode = 2;
  } else {
    try {
      const expected = execFileSync('gh', [
        'variable', 'get', 'PEPPER_PUBLIC_MIRROR_COMMIT', '-R', privateRepository,
      ], { encoding: 'utf8' }).trim();
      console.log(JSON.stringify(verifyMirror(directory, expected)));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
