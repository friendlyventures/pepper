import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshotDigest } from './check-snapshot.mjs';
import { exportTree } from './export.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const privateRemote = /^(?:git@github\.com:|https:\/\/github\.com\/)friendlyventures\/pepper(?:\.git)?$/;

function git(...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

function remoteMainCommit(runGit) {
  const match = /^([0-9a-f]{40})\trefs\/heads\/main$/.exec(runGit('ls-remote', 'origin', 'refs/heads/main'));
  if (!match) throw Error('Cannot verify the protected private main branch');
  return match[1];
}

function protectedMainCommit(runGit) {
  if (!privateRemote.test(runGit('remote', 'get-url', 'origin'))) {
    throw Error('Expected the private Pepper source repository');
  }
  if (runGit('status', '--porcelain', '--untracked-files=all')) {
    throw Error('Private source checkout has local changes');
  }
  const head = runGit('rev-parse', 'HEAD');
  const tracking = runGit('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}');
  if (head !== tracking || head !== remoteMainCommit(runGit)) {
    throw Error('Final candidate verification requires current protected private main');
  }
  return head;
}

// The injected Git runner gives tests a clean-main fixture without granting
// the production CLI any source-ref override or public-PR credentials.
export function createCandidateVerifier(runGit, exportSource) {
  return directory => {
    const commit = protectedMainCommit(runGit);
    const candidate = resolve(directory);
    const expected = mkdtempSync(join(tmpdir(), 'pepper-reviewed-export-'));
    try {
      const manifest = exportSource(expected, commit);
      const actual = snapshotDigest(candidate);
      if (actual.files !== manifest.files || actual.treeSha256 !== manifest.treeSha256 ||
          !readFileSync(join(candidate, '.source-export.json')).equals(readFileSync(join(expected, '.source-export.json')))) {
        throw Error('Public candidate differs from the exact private source export');
      }
      if (remoteMainCommit(runGit) !== commit) {
        throw Error('Protected private main changed during candidate verification');
      }
      return manifest;
    } finally {
      rmSync(expected, { recursive: true, force: true });
    }
  };
}

const verifyProtectedCandidate = createCandidateVerifier(git, exportTree);

export function verifyCandidate(directory, sourceRef) {
  if (arguments.length !== 1) throw Error('Final candidate verification does not accept a source ref');
  return verifyProtectedCandidate(directory);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , directory] = process.argv;
  if (!directory || process.argv.length !== 3) {
    console.error('Usage: node scripts/open-source/verify-candidate.mjs PUBLIC_PR_CHECKOUT');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(verifyCandidate(directory)));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
