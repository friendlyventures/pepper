import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

function profile(override = {}) {
  const env = { ...process.env };
  for (const key of ['PEPPER_ANDROID_GRADLE_WORKERS', 'PEPPER_ANDROID_GRADLE_HEAP_MB',
    'PEPPER_ANDROID_GRADLE_METASPACE_MB']) delete env[key];
  return spawnSync('sh', ['scripts/android-beta.sh', '--print-profile'], {
    cwd: new URL('..', import.meta.url), env: { ...env, ...override }, encoding: 'utf8',
  });
}

test('prints local defaults and the bounded hosted Android profile without building', () => {
  const local = profile();
  assert.equal(local.status, 0, local.stderr);
  assert.equal(local.stdout.trim(), 'workers=6 heap_mb=6144 metaspace_mb=1024');
  const hosted = profile({ PEPPER_ANDROID_GRADLE_WORKERS: '2',
    PEPPER_ANDROID_GRADLE_HEAP_MB: '3072', PEPPER_ANDROID_GRADLE_METASPACE_MB: '768' });
  assert.equal(hosted.status, 0, hosted.stderr);
  assert.equal(hosted.stdout.trim(), 'workers=2 heap_mb=3072 metaspace_mb=768');
});

test('rejects malformed or unsafe Android resource settings before building', () => {
  for (const setting of [
    { PEPPER_ANDROID_GRADLE_WORKERS: '0' },
    { PEPPER_ANDROID_GRADLE_WORKERS: '999999999999999999' },
    { PEPPER_ANDROID_GRADLE_HEAP_MB: 'not-a-number' },
    { PEPPER_ANDROID_GRADLE_METASPACE_MB: '2049' },
  ]) {
    const result = profile(setting);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid PEPPER_ANDROID_GRADLE_/);
  }
});
