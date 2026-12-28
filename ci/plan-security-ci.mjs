import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const full = Object.freeze({
  javascript: true, node: true, windows: true, windowsNative: true, advisories: true,
});

// Narrow only known inputs. Unknown paths, workflow and release machinery,
// dependency changes, shared Rust and media fixtures take the full path.
export function planChecks(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return full;
  const plan = { javascript: false, node: false, windows: false, windowsNative: false, advisories: false };
  for (const path of paths) {
    if (typeof path !== 'string' || !/^[\w+./-]+$/.test(path) ||
        path.split('/').some(part => !part || part.startsWith('.'))) return full;
    if (/^(?:(?:AGENTS|ASSETS|CONTRIBUTING|README|SECURITY)\.md|LICENSE|NOTICE)$/.test(path) ||
        /^docs\/.+\.md$/.test(path) || /^apps\/mobile\/(?:AGENTS|ANDROID)\.md$/.test(path)) continue;

    if (/(?:release|updat)/i.test(path)) return full;
    if (/^apps\/node\/(?:src|examples|tests\/node)\/.+\.(?:rs|sql)$/.test(path) ||
        path === 'apps/node/tests/node.rs') {
      plan.node = true;
    } else if (/^apps\/(?:backend\/(?:src|test)|push)\/.+\.(?:[cm]?js|tsx?)$/.test(path) ||
               /^apps\/mobile\/(?:screens|src\/app)\/.+\.tsx?$/.test(path) ||
               /^apps\/desktop\/macos\/src\/(?:Inbox|PinGrid|QuickSwitcher|SidebarMenu)\.tsx$/.test(path)) {
      plan.javascript = true;
    } else if (/^apps\/mobile\/(?:[\w+-]+\.tsx?|links\/.+\.tsx?|test\/.+\.mjs)$/.test(path) ||
               /^apps\/desktop\/(?:shared|windows\/src)\/.+\.(?:[cm]?js|tsx?|css)$/.test(path)) {
      // Windows imports the mobile models and builds its SQL catalog from them.
      // Test the real renderer and native share add-on, but its Rust transport
      // and Windows Hello executable have independent source trees.
      plan.javascript = plan.windows = true;
    } else if (path === 'apps/desktop/windows/scripts/switcher-smoke.cjs') {
      // The Electron host loads this smoke test. Other scripts include signing and installer checks.
      plan.javascript = plan.windows = plan.windowsNative = true;
    } else if (/^apps\/desktop\/windows\/(?:transport\/src|passkeys|outgoing|electron|tests)\/.+\.(?:rs|cpp|h|cjs)$/.test(path)) {
      plan.windows = plan.windowsNative = true;
    } else {
      return full;
    }
  }
  return plan;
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
      // Never assume the tip diff covers it.
      if (event.forced !== false || event.before !== parentShas[0] || event.after !== head) return null;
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
    const paths = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(diff.stdout).split('\0');
    if (paths.at(-1) !== '') return null;
    paths.pop();
    return paths;
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const plan = planChecks(changedPaths());
  const outputs = {
    run_native: plan.node || plan.windows,
    run_node: plan.node,
    run_windows: plan.windows,
    run_windows_native: plan.windowsNative,
    run_advisories: plan.advisories,
    run_javascript: plan.javascript,
  };
  const summary = Object.entries(outputs).map(([key, value]) => key + '=' + value).join('\n');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, summary + '\n');
  console.log(summary);
}
