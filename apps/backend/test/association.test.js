import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import worker from '../src/index.js';
import { androidFingerprints } from '../src/publicConfig.js';

const { expo: { ios, android } } = JSON.parse(readFileSync(new URL('../../mobile/app.json', import.meta.url)));
const paths = ['/contact', '/invite', '/connect', '/pair'];
const team = ios.appleTeamId + '.' + ios.bundleIdentifier;
const creds = 'delegate_permission/common.get_login_creds';
const apkFingerprint = Array(32).fill('AB').join(':');
const companion = {
  PEPPER_CREDENTIAL_APPLE_ID: 'W2M45J7495.com.friendlyventures.companion',
  PEPPER_CREDENTIAL_ANDROID_PACKAGE: 'com.friendlyventures.companion',
  PEPPER_CREDENTIAL_ANDROID_CERTS: apkFingerprint,
};

async function read(name, env) {
  const response = await worker.fetch(new Request('https://peppermessenger.com/.well-known/' + name), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json');
  return response.json();
}

test('verified paths match the mobile OS handlers and exclude private admin links', async () => {
  const { applinks, webcredentials } = await read('apple-app-site-association', {});
  assert.ok(ios.associatedDomains.includes('applinks:peppermessenger.com'));
  assert.ok(ios.associatedDomains.includes('webcredentials:peppermessenger.com'));
  assert.deepEqual(webcredentials.apps, [team]);
  assert.deepEqual(applinks.details, [{ appIDs: [team], components: paths.map(path => ({ '/': path })) }]);
  assert.deepEqual(android.intentFilters.filter(filter => filter.autoVerify).flatMap(filter => filter.data),
    paths.map(path => ({ scheme: 'https', host: 'peppermessenger.com', path })));
  const entries = await read('assetlinks.json', {});
  assert.deepEqual(entries, androidFingerprints.length ? [{
    relation: ['delegate_permission/common.handle_all_urls', creds],
    target: { namespace: 'android_app', package_name: android.package, sha256_cert_fingerprints: androidFingerprints },
  }] : []);
});

test('sharing passkeys defaults to credentials only and rejects malformed signing identities', async () => {
  const result = await read('apple-app-site-association', companion);
  assert.deepEqual(result.webcredentials.apps, [team, companion.PEPPER_CREDENTIAL_APPLE_ID]);
  assert.deepEqual(result.applinks.details[0].appIDs, [team]);
  const android = await read('assetlinks.json', companion);
  assert.deepEqual(android.at(-1), {
    relation: [creds],
    target: { namespace: 'android_app', package_name: companion.PEPPER_CREDENTIAL_ANDROID_PACKAGE,
      sha256_cert_fingerprints: [apkFingerprint] },
  });
  const malformed = { ...companion, PEPPER_CREDENTIAL_ANDROID_CERTS: 'bad', PEPPER_CREDENTIAL_APPLE_ID: '*' };
  for (const path of ['assetlinks.json', 'apple-app-site-association']) {
    assert.deepEqual(await read(path, malformed), await read(path, {}));
  }
});

test('platform grants are independent and cannot extend Pepper signing trust', async () => {
  const appleOnly = { PEPPER_CREDENTIAL_APPLE_ID: companion.PEPPER_CREDENTIAL_APPLE_ID };
  assert.deepEqual(await read('apple-app-site-association', appleOnly),
    await read('apple-app-site-association', companion));
  const defaults = await read('assetlinks.json', {});
  for (const env of [
    appleOnly,
    { ...companion, PEPPER_CREDENTIAL_ANDROID_PACKAGE: android.package },
    { ...companion, PEPPER_CREDENTIAL_ANDROID_CERTS: [apkFingerprint, ...androidFingerprints].join(',') },
    { ...companion, PEPPER_CREDENTIAL_ANDROID_CERTS: apkFingerprint + ',bad' },
  ]) assert.deepEqual(await read('assetlinks.json', env), defaults);
});

test('Android link opt-in is bound to one package and its complete signing set', async () => {
  const other = Array(32).fill('CD').join(':');
  const env = {
    ...companion,
    PEPPER_CREDENTIAL_ANDROID_CERTS: other + ',' + apkFingerprint,
    PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE: companion.PEPPER_CREDENTIAL_ANDROID_PACKAGE + '@' + apkFingerprint + ',' + other,
  };
  const expected = await read('assetlinks.json', { ...env, PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE: '' });
  assert.deepEqual(expected.at(-1).relation, [creds]);
  expected.at(-1).relation.unshift('delegate_permission/common.handle_all_urls');
  assert.deepEqual(await read('assetlinks.json', env), expected);
  assert.deepEqual(await read('apple-app-site-association', env), await read('apple-app-site-association', companion));

  for (const change of [
    { PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE: 'true' },
    { PEPPER_CREDENTIAL_ANDROID_PACKAGE: 'com.friendlyventures.other' },
    { PEPPER_CREDENTIAL_ANDROID_CERTS: apkFingerprint },
    { PEPPER_CREDENTIAL_ANDROID_CERTS: env.PEPPER_CREDENTIAL_ANDROID_CERTS + ',' + Array(32).fill('EF').join(':') },
  ]) {
    const updated = { ...env, ...change };
    assert.deepEqual(await read('assetlinks.json', updated),
      await read('assetlinks.json', { ...updated, PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE: '' }));
  }
  assert.deepEqual(await read('assetlinks.json', { PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE: env.PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE }),
    await read('assetlinks.json', {}));
});
