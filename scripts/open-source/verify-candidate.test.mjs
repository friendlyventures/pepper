import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { exportTree } from './export.mjs';
import { createCandidateVerifier, verifyCandidate } from './verify-candidate.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const remote = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
const privateSource = /friendlyventures\/pepper(?:\.git)?$/.test(remote);

function fixtureGit(commit, head = commit) {
  return (...args) => {
    const command = args.join(' ');
    if (command === 'remote get-url origin') return 'git@github.com:friendlyventures/pepper.git';
    if (command === 'status --porcelain --untracked-files=all') return '';
    if (command === 'rev-parse HEAD') return head;
    if (command === 'rev-parse --verify refs/remotes/origin/main^{commit}') return commit;
    if (command === 'ls-remote origin refs/heads/main') return `${commit}\trefs/heads/main`;
    throw Error(`Unexpected Git operation: ${command}`);
  };
}

test('clean-main candidate matches exactly and a modified file is rejected', { skip: !privateSource }, () => {
  const output = mkdtempSync(join(tmpdir(), 'pepper-candidate-test-'));
  try {
    const expected = exportTree(output);
    const verify = createCandidateVerifier(fixtureGit(expected.commit), exportTree);
    assert.deepEqual(verify(output), expected);
    const readme = join(output, 'README.md');
    writeFileSync(readme, readFileSync(readme, 'utf8') + '\nUnexpected public edit\n');
    assert.throws(() => verify(output), /differs from the exact private source export/);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('branch HEAD cannot pass a clean-main candidate gate', () => {
  const verify = createCandidateVerifier(fixtureGit('a'.repeat(40), 'b'.repeat(40)), () => {
    throw Error('Branch source must not be exported');
  });
  assert.throws(() => verify('/tmp'), /requires current protected private main/);
});

test('final public candidate gate rejects an arbitrary private source ref', () => {
  assert.throws(() => verifyCandidate('/tmp', 'HEAD'), /does not accept a source ref/);
  assert.throws(() => verifyCandidate('/tmp', 'a'.repeat(40)), /does not accept a source ref/);
  const script = fileURLToPath(new URL('./verify-candidate.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '/tmp', 'HEAD'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /PUBLIC_PR_CHECKOUT/);
});
