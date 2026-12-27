import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { snapshotDigest } from './check-snapshot.mjs';
import { verifyMirror } from './verify-mirror.mjs';

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

test('mirror sync refuses public changes beyond the last approved export', () => {
  const parent = mkdtempSync(join(tmpdir(), 'pepper-mirror-sync-'));
  const local = join(parent, 'public');
  const remote = join(parent, 'remote.git');
  mkdirSync(local);
  try {
    writeFileSync(join(local, 'README.md'), '# Pepper\n\nhttps://github.com/friendlyventures/pepper-source\n');
    writeFileSync(join(local, 'SECURITY.md'), 'https://github.com/friendlyventures/pepper-source/security/advisories/new\n');
    const manifest = {
      source: 'friendlyventures/pepper',
      commit: 'a'.repeat(40),
      excluded: ['apps/node/YEET.md'],
    };
    writeFileSync(join(local, '.source-export.json'), JSON.stringify(manifest));
    const { files, treeSha256 } = snapshotDigest(local);
    writeFileSync(join(local, '.source-export.json'), JSON.stringify({ ...manifest, files, treeSha256 }));
    git(local, 'init', '-q', '-b', 'main');
    git(local, 'config', 'user.name', 'Mirror Test');
    git(local, 'config', 'user.email', 'mirror-test@example.invalid');
    git(local, 'add', '-A');
    git(local, 'commit', '-q', '-m', 'Initial export');
    git(parent, 'init', '-q', '--bare', remote);
    git(local, 'remote', 'add', 'origin', remote);
    git(local, 'push', '-q', '-u', 'origin', 'main');
    const approved = git(local, 'rev-parse', 'HEAD');
    assert.equal(verifyMirror(local, approved, remote).publicCommit, approved);

    writeFileSync(join(local, 'README.md'), readFileSync(join(local, 'README.md'), 'utf8') + 'Public-only edit\n');
    git(local, 'add', 'README.md');
    git(local, 'commit', '-q', '-m', 'Unexpected public edit');
    git(local, 'push', '-q', 'origin', 'main');
    assert.throws(() => verifyMirror(local, approved, remote), /changed since the last approved/);
    assert.throws(() => verifyMirror(local, git(local, 'rev-parse', 'HEAD'), remote), /differs from its last approved export/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
