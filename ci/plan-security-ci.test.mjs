import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { planChecks } from './plan-security-ci.mjs';

const baseline = { javascript: false, node: false, windows: false, windowsNative: false, advisories: false };
const full = { javascript: true, node: true, windows: true, windowsNative: true, advisories: true };
const clip = 'apps/mobile/screens/MessageClip.tsx';

test('known inputs select affected suites and mixed changes take their union', () => {
  assert.deepEqual(planChecks(['README.md', 'docs/using-pepper.md', 'apps/mobile/ANDROID.md',
    'LICENSE', 'NOTICE', 'AGENTS.md']), baseline);
  for (const path of [clip, 'apps/backend/src/contact.js', 'apps/push/src/index.ts']) {
    assert.deepEqual(planChecks([path]), { ...baseline, javascript: true }, path);
  }
  assert.deepEqual(planChecks(['apps/node/src/main.rs']), { ...baseline, node: true });
  for (const path of ['apps/desktop/shared/chatOrder.ts', 'apps/mobile/mailbox.ts',
    'apps/desktop/windows/src/renderer.tsx']) {
    assert.deepEqual(planChecks([path]), { ...baseline, javascript: true, windows: true }, path);
  }
  assert.deepEqual(planChecks(['apps/desktop/windows/transport/src/lib.rs']),
    { ...baseline, windows: true, windowsNative: true });
  assert.deepEqual(planChecks([clip, 'apps/node/src/main.rs', 'apps/desktop/windows/electron/main.cjs']),
    { ...full, advisories: false });
});

test('desktop keyboard changes keep Windows coverage without building Pepper Node or the Cargo auditor', () => {
  const inbox = 'apps/desktop/macos/src/Inbox.tsx';
  const keyboard = [
    inbox,
    'apps/desktop/shared/chatListKeys.test.mjs',
    'apps/desktop/shared/chatListKeys.ts',
    'apps/desktop/windows/scripts/switcher-smoke.cjs',
    'apps/desktop/windows/src/Sidebar.tsx',
  ];
  assert.deepEqual(planChecks([inbox]), { ...baseline, javascript: true });
  assert.deepEqual(planChecks(keyboard), { ...full, node: false, advisories: false });
  assert.deepEqual(planChecks([...keyboard, 'apps/node/src/main.rs']), { ...full, advisories: false });
  for (const path of ['macos/src/crypto.ts', 'macos/src/secureStore.ts', 'macos/src/updateGuard.ts',
    'macos/src/Unknown.tsx', 'macos/src/Inbox.swift', 'windows/scripts/sign-update.cjs',
    'windows/scripts/verify-release.cjs', 'windows/scripts/unknown-smoke.cjs']) {
    assert.deepEqual(planChecks([...keyboard, 'apps/desktop/' + path]), full, path);
  }
});

test('CI, release, dependencies, shared fixtures, unknown and malformed inputs run everything', () => {
  for (const path of ['.github/workflows/security-ci.yml', '.github/dependabot.yml', 'ci/plan-security-ci.mjs',
    'apps/node/tests/fixtures/hdr.mp4', 'apps/mobile/modules/pepper-iroh/rust/src/lib.rs',
    'apps/node/Cargo.lock', 'apps/desktop/windows/transport/Cargo.toml', 'apps/node/rust-toolchain.toml',
    '.cargo/config.toml', 'package-lock.json', 'apps/desktop/windows/package.json', 'apps/mobile/releases.ts',
    'apps/backend/src/releaseFeed.js', 'apps/desktop/windows/electron/updater.cjs', 'scripts/release-track.py',
    'apps/backend/src/new.rs', 'docs/example.md/../run.sh', 'docs/../README.md', 'docs//bad.md',
    'docs/\n.md', '\uFEFFREADME.md', '/README.md', '', null]) {
    assert.deepEqual(planChecks([clip, path]), full, String(path));
  }
  for (const paths of [[], null, undefined]) assert.deepEqual(planChecks(paths), full);
});

// Exercise the planner as Actions runs it, including the diff and output file.
function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'pepper-ci-plan-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'CI test');
  git('config', 'user.email', 'ci@example.invalid');
  function commit(message) {
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  // Keep event and output files outside the working tree between commits.
  const eventPath = join(cwd, '.git/event.json');
  const output = join(cwd, '.git/output');
  function check(expected, name, event = {}, sha = git('rev-parse', 'HEAD')) {
    writeFileSync(eventPath, JSON.stringify(event));
    writeFileSync(output, '');
    execFileSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd,
      env: { ...process.env, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: eventPath,
        GITHUB_REF: name === 'pull_request' ? 'refs/pull/1/merge' : 'refs/heads/main',
        GITHUB_SHA: sha, GITHUB_OUTPUT: output },
    });
    const outputs = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(s => s.split('=')));
    assert.deepEqual(outputs, {
      run_native: String(expected.node || expected.windows),
      run_javascript: String(expected.javascript),
      run_node: String(expected.node),
      run_windows: String(expected.windows),
      run_windows_native: String(expected.windowsNative),
      run_advisories: String(expected.advisories),
    }, name + ' ' + JSON.stringify(event));
  }
  return { git, cwd, commit, check };
}

test('mobile PR and its single squash push take the fast route only at verified SHAs', t => {
  const { git, cwd, commit, check } = repository(t);
  mkdirSync(join(cwd, 'apps/mobile/screens'), { recursive: true });
  writeFileSync(join(cwd, clip), 'before\n');
  const before = commit('base');
  git('checkout', '-qb', 'mobile');
  writeFileSync(join(cwd, clip), 'after\n');
  const after = commit('clip');
  const event = { before, after, forced: false };
  const mobile = { ...baseline, javascript: true };
  check(mobile, 'push', event);
  check(full, 'push', { ...event, forced: true });
  check(full, 'push', { before, after });
  check(full, 'push', { ...event, after: before });
  check(full, 'push', event, before);
  check(full, 'workflow_dispatch');
  check(full, 'schedule');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', 'mobile');
  check(mobile, 'pull_request');
  check(full, 'pull_request', {}, after);
  check(full, 'push', { before, after: git('rev-parse', 'HEAD'), forced: false });
});

test('a docs tip cannot hide a lockfile update in a multi-commit main push', t => {
  const { cwd, commit, check } = repository(t);
  mkdirSync(join(cwd, 'apps/node'), { recursive: true });
  writeFileSync(join(cwd, 'README.md'), 'base\n');
  const base = commit('base');
  writeFileSync(join(cwd, 'apps/node/Cargo.lock'), 'lock\n');
  const before = commit('dependency');
  check(full, 'push', { before: base, after: before, forced: false });
  writeFileSync(join(cwd, 'README.md'), 'docs\n');
  const after = commit('docs');
  check(baseline, 'push', { before, after, forced: false });
  check(full, 'push', { before: base, after, forced: false });
});

test('a pull request moving source to Markdown still checks its deletion', t => {
  const { git, cwd, commit, check } = repository(t);
  writeFileSync(join(cwd, 'source.rs'), 'fn main() {}\n');
  commit('base');
  git('checkout', '-qb', 'docs');
  renameSync(join(cwd, 'source.rs'), join(cwd, 'README.md'));
  commit('rename');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', 'docs');
  check(full, 'pull_request');
});
