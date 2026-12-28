import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkWorkflow } from './check-workflow-security.mjs';

test('public workflow actions must be pinned to a commit', () => {
  assert.equal(checkWorkflow('ci.yml', '      - uses: actions/checkout@v4\n').length, 1);
  assert.deepEqual(checkWorkflow('ci.yml', `      - uses: actions/checkout@${'a'.repeat(40)}\n`), []);
});

test('public workflows never request a self-hosted runner', () => {
  assert.equal(checkWorkflow('security-ci.yml', 'runs-on: [self-hosted, macOS]\n').length, 1);
  assert.deepEqual(checkWorkflow('security-ci.yml', 'runs-on: ubuntu-24.04\n'), []);
});

test('native cache writes are limited to trusted main runs', () => {
  const action = `      - uses: actions/cache/save@${'a'.repeat(40)}\n`;
  assert.match(checkWorkflow('security-ci.yml', `${action}        if: github.event_name == 'pull_request'\n`)[0], /native cache saves/);
  const trusted = `${action}        if: >-\n          github.repository == 'friendlyventures/pepper' && github.repository_id == '1514285265' &&\n          github.ref == 'refs/heads/main' &&\n          github.event_name == 'push'\n`;
  assert.deepEqual(checkWorkflow('security-ci.yml', trusted), []);
  assert.match(checkWorkflow('security-ci.yml', trusted.replace('1514285265', '1234'))[0], /native cache saves/);
});

test('untrusted CI cannot be granted broad cache write access', () => {
  assert.match(checkWorkflow('security-ci.yml', 'cache-mode: write\n')[0], /workflow cache write access/);
});
