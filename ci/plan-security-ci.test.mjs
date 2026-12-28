import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { needsAdvisoryChecks, needsNativeChecks, planBuildChecks } from './plan-security-ci.mjs';

test('documentation-only changes can omit native builds', () => {
  assert.equal(needsNativeChecks(['README.md', 'docs/using-pepper.md', 'apps/mobile/ANDROID.md']), false);
  assert.equal(needsNativeChecks(['LICENSE', 'NOTICE', 'AGENTS.md']), false);
  assert.deepEqual(planBuildChecks(['README.md', 'apps/backend/src/contact.js']),
    { node: false, windows: false });
});

test('component paths run only impacted native checks', () => {
  assert.deepEqual(planBuildChecks(['apps/node/src/main.rs']),
    { node: true, windows: false });
  assert.deepEqual(planBuildChecks(['apps/desktop/windows/transport/src/lib.rs']),
    { node: false, windows: true });
  assert.deepEqual(planBuildChecks(['docs/setup.md', 'apps/node/Cargo.lock']),
    { node: true, windows: false });
  assert.deepEqual(planBuildChecks(['apps/backend/test/release.test.js', 'apps/desktop/windows/package.json']),
    { node: false, windows: true });
});

test('workflows, shared code, unknown files and uncertain diffs run everything', () => {
  assert.equal(needsNativeChecks([]), true);
  for (const paths of [[], ['.github/workflows/security-ci.yml'], ['ci/plan-security-ci.mjs'],
    ['apps/node/tests/fixtures/hdr.mp4'], ['package-lock.json'], ['apps/mobile/modules/pepper-iroh/rust/src/lib.rs'],
    ['apps/backend/src/new.rs'], ['docs/example.md/../run.sh'], ['docs/../README.md']]) {
    assert.deepEqual(planBuildChecks(paths), { node: true, windows: true });
  }
});

test('advisory gate selects dependency and audit-policy changes', () => {
  assert.equal(needsAdvisoryChecks([]), true);
  assert.equal(needsAdvisoryChecks(['README.md', 'apps/mobile/src/chat.tsx']), false);
  assert.equal(needsAdvisoryChecks(['apps/node/Cargo.lock']), true);
  assert.equal(needsAdvisoryChecks(['apps/desktop/windows/transport/Cargo.toml']), true);
  assert.equal(needsAdvisoryChecks(['apps/node/rust-toolchain.toml']), true);
  assert.equal(needsAdvisoryChecks(['.cargo/config.toml']), true);
  assert.equal(needsAdvisoryChecks(['.github/workflows/security-ci.yml']), true);
  assert.equal(needsAdvisoryChecks(['.github/dependabot.yml']), true);
  assert.equal(needsAdvisoryChecks(['ci/plan-security-ci.mjs']), true);
});

function prEvent(dir, output) {
  return { ...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge',
    GITHUB_SHA: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(),
    GITHUB_OUTPUT: output };
}

test('a source file renamed to Markdown still runs native checks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pepper-ci-plan-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'CI test');
    git('config', 'user.email', 'ci@example.invalid');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/main.rs'), 'fn main() {}\n');
    git('add', '.');
    git('commit', '-qm', 'code');
    git('checkout', '-qb', 'docs');
    renameSync(join(dir, 'src/main.rs'), join(dir, 'README.md'));
    git('add', '-A');
    git('commit', '-qm', 'rename');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', 'docs');
    const output = join(dir, 'output');
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: prEvent(dir, output),
    });
    assert.equal(result.status, 0);
    assert.equal(readFileSync(output, 'utf8'),
      'run_native=true\nrun_node=true\nrun_windows=true\nrun_advisories=false\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('documentation-only pull request keeps the advisory job fast', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pepper-ci-docs-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'CI test');
    git('config', 'user.email', 'ci@example.invalid');
    writeFileSync(join(dir, 'README.md'), 'before\n');
    git('add', '.');
    git('commit', '-qm', 'baseline');
    git('checkout', '-qb', 'docs');
    writeFileSync(join(dir, 'README.md'), 'after\n');
    git('add', '.');
    git('commit', '-qm', 'docs');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', 'docs');
    const output = join(dir, 'output');
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: prEvent(dir, output),
    });
    assert.equal(result.status, 0);
    assert.equal(readFileSync(output, 'utf8'),
      'run_native=false\nrun_node=false\nrun_windows=false\nrun_advisories=false\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backend-only pull request omits unrelated native build steps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pepper-ci-backend-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'CI test');
    git('config', 'user.email', 'ci@example.invalid');
    mkdirSync(join(dir, 'apps/backend/src'), { recursive: true });
    writeFileSync(join(dir, 'apps/backend/src/contact.js'), 'export const value = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'baseline');
    git('checkout', '-qb', 'backend');
    writeFileSync(join(dir, 'apps/backend/src/contact.js'), 'export const value = 2;\n');
    git('add', '.');
    git('commit', '-qm', 'backend change');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', 'backend');
    const stale = join(dir, 'stale');
    execFileSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: { ...prEvent(dir, stale), GITHUB_SHA: 'f'.repeat(40) },
    });
    assert.equal(readFileSync(stale, 'utf8'),
      'run_native=true\nrun_node=true\nrun_windows=true\nrun_advisories=true\n');
    const output = join(dir, 'output');
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: prEvent(dir, output),
    });
    assert.equal(result.status, 0);
    assert.equal(readFileSync(output, 'utf8'),
      'run_native=false\nrun_node=false\nrun_windows=false\nrun_advisories=false\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Cargo lockfile change on main runs the full advisory gate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pepper-ci-cargo-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'CI test');
    git('config', 'user.email', 'ci@example.invalid');
    mkdirSync(join(dir, 'apps/node'), { recursive: true });
    writeFileSync(join(dir, 'apps/node/Cargo.lock'), 'before\n');
    git('add', '.');
    git('commit', '-qm', 'baseline');
    const before = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'apps/node/Cargo.lock'), 'after\n');
    git('add', '.');
    git('commit', '-qm', 'lock update');
    const after = git('rev-parse', 'HEAD');
    const event = join(dir, 'event.json');
    writeFileSync(event, JSON.stringify({ before, after }));
    const output = join(dir, 'output');
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: after, GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, 0);
    assert.equal(readFileSync(output, 'utf8'),
      'run_native=true\nrun_node=true\nrun_windows=true\nrun_advisories=true\n');

    writeFileSync(join(dir, 'README.md'), 'documentation only\n');
    git('add', '.');
    git('commit', '-qm', 'docs');
    const docsHead = git('rev-parse', 'HEAD');
    const docsEvent = join(dir, 'docs-event.json');
    writeFileSync(docsEvent, JSON.stringify({ before: after, after: docsHead }));
    const docsOutput = join(dir, 'docs-output');
    const docsResult = spawnSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: docsHead, GITHUB_EVENT_PATH: docsEvent, GITHUB_OUTPUT: docsOutput },
    });
    assert.equal(docsResult.status, 0);
    assert.equal(readFileSync(docsOutput, 'utf8'),
      'run_native=true\nrun_node=true\nrun_windows=true\nrun_advisories=false\n');

    const weeklyOutput = join(dir, 'weekly-output');
    const weeklyResult = spawnSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: { ...process.env, GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: docsHead, GITHUB_OUTPUT: weeklyOutput },
    });
    assert.equal(weeklyResult.status, 0);
    assert.equal(readFileSync(weeklyOutput, 'utf8'),
      'run_native=true\nrun_node=true\nrun_windows=true\nrun_advisories=true\n');

    const manualOutput = join(dir, 'manual-output');
    const manualResult = spawnSync(process.execPath, [fileURLToPath(new URL('./plan-security-ci.mjs', import.meta.url))], {
      cwd: dir,
      env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: docsHead, GITHUB_OUTPUT: manualOutput },
    });
    assert.equal(manualResult.status, 0);
    assert.equal(readFileSync(manualOutput, 'utf8'),
      'run_native=true\nrun_node=true\nrun_windows=true\nrun_advisories=true\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
