import assert from 'node:assert/strict';
import test from 'node:test';
import config from '../../mobile/app.json' with { type: 'json' };
import { checkMobileRelease } from '../../../ci/mobile-release.mjs';

function release(version, ios, android) {
  const expo = structuredClone(config.expo);
  expo.version = version;
  delete expo.ios.runtimeVersion;
  expo.runtimeVersion = 'pepper-ios-' + ios;
  expo.android.runtimeVersion = 'pepper-android-' + android;
  return expo;
}

test('native and runtime patches can advance independently on the same release line', () => {
  checkMobileRelease(release('1.0.0', '1.0.7', '1.0.5'));
  checkMobileRelease(release('1.1.4', '1.1.0', '1.1.2'));
  checkMobileRelease(release('1.2.0', '1.2.0', '1.2.0'));
});

test('preflight rejects a runtime from another line on either platform', () => {
  assert.throws(() => checkMobileRelease(release('1.2.0', '1.1.7', '1.2.0')), /ios runtime/);
  assert.throws(() => checkMobileRelease(release('1.3.0', '1.3.0', '1.2.1')), /android runtime/);
  assert.throws(() => checkMobileRelease(release('2.2.0', '2.2.0', '1.2.0')), /android runtime/);
  const overridden = release('1.1.0', '1.1.0', '1.1.0');
  overridden.ios.runtimeVersion = 'pepper-ios-1.10.0';
  assert.throws(() => checkMobileRelease(overridden), /ios runtime/);
});
