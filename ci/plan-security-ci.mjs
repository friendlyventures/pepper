import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Keep the expensive native checks on every uncertain change. Documentation-only
// PRs still run the required job names, but their native build steps are omitted.
export function needsNativeChecks(paths) {
  return paths.length === 0 || paths.some(path =>
    !(/\.md$/.test(path) || path === 'LICENSE' || path === 'NOTICE')
  );
}

// A weekly run covers newly disclosed advisories. Dependency and audit-policy
// changes also scan every lockfile before merge; unrelated PRs keep fast CI.
export function needsAdvisoryChecks(paths) {
  return paths.length === 0 || paths.some(path =>
    /(^|\/)Cargo\.(lock|toml)$/.test(path) ||
    /(^|\/)rust-toolchain(\.toml)?$/.test(path) ||
    path.startsWith('.cargo/') ||
    path.startsWith('.github/workflows/') ||
    path === '.github/dependabot.yml' ||
    path.startsWith('ci/')
  );
}

function changedPaths() {
  const parents = spawnSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { encoding: 'utf8' });
  if (parents.status !== 0) return null;
  const [head, ...parentShas] = parents.stdout.trim().split(/\s+/);
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  let base;
  if (process.env.GITHUB_EVENT_NAME === 'pull_request' &&
      /^refs\/pull\/\d+\/merge$/.test(process.env.GITHUB_REF ?? '') &&
      parentShas.length === 2) {
    base = parentShas[0];
  } else if (process.env.GITHUB_EVENT_NAME === 'push' &&
             process.env.GITHUB_REF === 'refs/heads/main' &&
             parentShas.length === 1 &&
             process.env.GITHUB_SHA === head) {
    try {
      const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
      // A multi-commit or force push is uncertain with a shallow checkout.
      // Run the advisory gate rather than assuming the tip diff covers it.
      if (event.before !== parentShas[0] || event.after !== head) return null;
      base = event.before;
    } catch {
      return null;
    }
  } else {
    return null;
  }
  // Report both sides of a rename. Moving source code to a .md path is still
  // a code deletion and must run the native checks.
  const diff = spawnSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head]);
  if (diff.status !== 0) return null;
  try {
    const paths = new TextDecoder('utf-8', { fatal: true }).decode(diff.stdout).split('\0');
    if (paths.at(-1) !== '') return null;
    paths.pop();
    return paths;
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const paths = changedPaths();
  const runNative = process.env.GITHUB_EVENT_NAME !== 'pull_request' ||
    paths === null || needsNativeChecks(paths);
  const runAdvisories = paths === null || needsAdvisoryChecks(paths);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    `run_native=${runNative}\nrun_advisories=${runAdvisories}\n`);
  console.log(runNative ? 'Run native checks' : 'Documentation-only PR: native build steps omitted');
  console.log(runAdvisories ? 'Run Cargo advisory scan' : 'No Rust dependency or audit-policy changes');
}
