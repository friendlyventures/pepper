import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const workspace = path.join(process.cwd(), 'test-workspace');
const script = path.join(process.cwd(), 'ci/check-xcode-analyzer.mjs');

function check(warnings) {
  return spawnSync(process.execPath, [script, workspace], {
    input: JSON.stringify({ analyzerWarnings: warnings }),
    encoding: 'utf8',
  });
}

test('fails when Xcode reports a finding in a Pepper bridge', () => {
  const file = path.join(workspace, 'apps/desktop/macos/macos/Pepper/Bridge/IrohBridge.m');
  const result = check([{ sourceURL: pathToFileURL(file).href, message: 'Potential null dereference' }]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /IrohBridge\.m: Potential null dereference/);
});

test('ignores third-party findings but rejects findings without a location', () => {
  const pod = path.join(workspace, 'apps/desktop/macos/macos/Pods/Library/Library.m');
  assert.equal(check([{ sourceURL: pathToFileURL(pod).href, message: 'Pod warning' }]).status, 0);
  assert.equal(check([{ message: 'Unlocated warning' }]).status, 1);
});
