import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ALL_BUILDS = Object.freeze({ node: true, windows: true });

// The two required native job contexts always exist. Only a verified PR diff can
// omit their expensive steps; unknown paths and malformed names run everything.
export function planBuildChecks(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return ALL_BUILDS;
  const plan = { node: false, windows: false };
  for (const path of paths) {
    if (typeof path !== 'string' || !path || path.includes('\\') ||
        path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')) {
      return ALL_BUILDS;
    }
    // Both the Node suite and Windows video tests load these media files.
    if (path.startsWith('apps/node/tests/fixtures/')) return ALL_BUILDS;
    if (path.endsWith('.md') || path === 'LICENSE' || path === 'NOTICE') continue;
    if (path.startsWith('apps/backend/')) {
      const relative = path.slice('apps/backend/'.length);
      if (relative.split('/').every(part => /^[A-Za-z0-9_.-]+$/.test(part)) &&
          /\.(?:js|mjs|cjs|ts|tsx|json)$/.test(relative)) continue;
      return ALL_BUILDS;
    }
    if (path.startsWith('apps/node/')) {
      plan.node = true;
    } else if (path.startsWith('apps/desktop/windows/')) {
      plan.windows = true;
    } else {
      return ALL_BUILDS;
    }
  }
  return plan;
}

export function needsNativeChecks(paths) {
  const plan = planBuildChecks(paths);
  return plan.node || plan.windows;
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
      process.env.GITHUB_SHA === head && parentShas.length === 2) {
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
  const plan = process.env.GITHUB_EVENT_NAME === 'pull_request' && paths !== null
    ? planBuildChecks(paths) : ALL_BUILDS;
  const runNative = plan.node || plan.windows;
  const runAdvisories = paths === null || needsAdvisoryChecks(paths);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    `run_native=${runNative}\nrun_node=${plan.node}\nrun_windows=${plan.windows}\n` +
    `run_advisories=${runAdvisories}\n`);
  console.log(`Native plan: node=${plan.node}, windows=${plan.windows}`);
  console.log(runAdvisories ? 'Run Cargo advisory scan' : 'No Rust dependency or audit-policy changes');
}
