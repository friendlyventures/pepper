import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cfCli } from '../scripts/cf-cli.mjs';
import { deployBindings } from '../scripts/deploy-bindings.mjs';

const required = [
  'PEPPER_REPOSITORY_ID',
  'PEPPER_TESTFLIGHT_LINK_ID',
  'PEPPER_CREDENTIAL_APPLE_ID',
  'PEPPER_CREDENTIAL_ANDROID_PACKAGE',
  'PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE',
  'PEPPER_CREDENTIAL_ANDROID_CERTS',
];
const script = fileURLToPath(new URL('../scripts/check-deploy-env.mjs', import.meta.url));
const backend = fileURLToPath(new URL('..', import.meta.url));

test('backend deployment rejects absent bindings and an empty repository ID without exposing values', () => {
  const env = { ...process.env, PEPPER_MAC_ASSETS_SOURCE: 'r2' };
  for (const name of required) env[name] = 'test-secret-value';
  assert.equal(spawnSync(process.execPath, [script], { env }).status, 0);
  for (const name of required) {
    const without = { ...env };
    delete without[name];
    const result = spawnSync(process.execPath, [script], {
      env: without, encoding: 'utf8',
    });
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, new RegExp(name));
    assert.doesNotMatch(result.stderr, /test-secret-value/);
  }
  for (const value of ['', ' ']) {
    const result = spawnSync(process.execPath, [script], {
      env: { ...env, PEPPER_REPOSITORY_ID: value }, encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PEPPER_REPOSITORY_ID/);
  }
  const optional = { ...env };
  for (const name of required.slice(1)) optional[name] = '';
  assert.equal(spawnSync(process.execPath, [script], { env: optional }).status, 0);
});

test('Mac asset deployments require an explicit R2 source', () => {
  const env = Object.fromEntries(required.map(name => [name, 'test-value']));
  assert.equal(deployBindings({ ...env, PEPPER_MAC_ASSETS_SOURCE: 'r2' }).PEPPER_MAC_ASSETS_SOURCE, 'r2');
  for (const source of [undefined, 'pages', 'other']) {
    assert.throws(() => deployBindings({ ...env, PEPPER_MAC_ASSETS_SOURCE: source }),
      /PEPPER_MAC_ASSETS_SOURCE must be r2/);
  }
});

test('direct Cloudflare dry run rejects absent bindings during config evaluation', () => {
  const env = { ...process.env };
  for (const name of required) delete env[name];
  const result = spawnSync(process.execPath, [cfCli, 'deploy', '--dry-run'], {
    cwd: backend, env, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 1, result.error?.message);
  assert.match(result.stderr, /Backend deploy requires configured environment variables/);
  for (const name of required) assert.match(result.stderr, new RegExp(name));
});

test('direct Cloudflare dry run accepts explicitly empty optional bindings with R2 configured', () => {
  const env = { ...process.env, PEPPER_REPOSITORY_ID: '1', PEPPER_MAC_ASSETS_SOURCE: 'r2' };
  for (const name of required.slice(1)) env[name] = '';
  const result = spawnSync(process.execPath, [cfCli, 'deploy', '--dry-run'], {
    cwd: backend, env, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.error?.message);
});
