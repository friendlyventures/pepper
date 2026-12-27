import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { checkWorkflow } from './check-workflow-security.mjs';

test('publisher actions must be pinned to a commit', () => {
  assert.equal(checkWorkflow('node.yml', '      - uses: actions/checkout@v4\n').length, 1);
  assert.deepEqual(checkWorkflow('node.yml', `      - uses: actions/checkout@${'a'.repeat(40)}\n`), []);
});

test('self-hosted iOS publishing cannot run automatically on a push', () => {
  assert.equal(checkWorkflow('ios.yml', 'on:\n  push:\n    branches: [main]\n').length, 1);
  assert.deepEqual(checkWorkflow('ios.yml', 'on:\n  workflow_dispatch:\n'), []);
});

test('untrusted pull requests never reach a self-hosted runner', () => {
  assert.equal(checkWorkflow('security-ci.yml', 'runs-on: [self-hosted, macOS]\n').length, 1);
  assert.deepEqual(checkWorkflow('security-ci.yml', 'runs-on: ubuntu-24.04\n'), []);
});

test('native cache writes are limited to trusted main runs', () => {
  const action = `      - uses: actions/cache/save@${'a'.repeat(40)}\n`;
  assert.match(checkWorkflow('security-ci.yml', `${action}        if: github.event_name == 'pull_request'\n`)[0], /native cache saves/);
  const trusted = `${action}        if: >-\n          (github.repository == 'friendlyventures/pepper' || github.repository == 'friendlyventures/pepper-source') &&\n          github.ref == 'refs/heads/main' &&\n          (github.event_name == 'push' || github.event_name == 'schedule')\n`;
  assert.deepEqual(checkWorkflow('security-ci.yml', trusted), []);
});

test('untrusted CI cannot be granted broad cache write access', () => {
  assert.match(checkWorkflow('security-ci.yml', 'cache-mode: write\n')[0], /workflow cache write access/);
});

test('manual public-source exports on feature branches cannot upload an artifact', () => {
  const source = readFileSync(new URL('../.github/workflows/public-source-export.yml', import.meta.url), 'utf8');
  assert.deepEqual(checkWorkflow('public-source-export.yml', source), []);
  assert.match(source, /workflow_dispatch:/);
  assert.equal(checkWorkflow('public-source-export.yml', source.replace("github.ref == 'refs/heads/main' &&", '')).length, 1);
});
