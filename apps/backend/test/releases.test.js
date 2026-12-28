import { generateKeyPairSync, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { binaryUpdate, nodeUpdate } from '../../mobile/releases.ts';
import worker from '../src/index.js';
import { generateKeyPair, SignJWT } from 'jose';
import { promoteReleases } from '../src/releaseFeed.js';
import { discoverNode } from '../scripts/discover-node.mjs';
import { promote as runPromotion } from '../scripts/promote-releases.mjs';

test('a single promotion publishes and checks all three discovery results', async () => {
  const env = {
    APPLE: '{"ios":151,"iosInternal":[150]}',
    PLAY: '{"android":95}',
    NODE_IMAGE: '{"node":"0.63.0"}',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://identity.example/token',
  };
  let published;
  await runPromotion(env, async (url, options) => {
    if (new URL(url).hostname === 'identity.example') return Response.json({ value: 'test' });
    if (options.method === 'POST') published = JSON.parse(options.body);
    return Response.json(published);
  });
  assert.deepEqual(published, { ios: 151, iosInternal: [150], android: 95, node: '0.63.0' });
});

test('promotion requires readback of the exact public replacement, including withdrawals', async () => {
  const env = {
    APPLE: '{"withdraw":{"ios":151}}',
    PLAY: '{"withdraw":{"android":95},"android":94}',
    NODE_IMAGE: '{"node":"0.63.0"}',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://identity.example/token',
  };
  let live = { ios: 151, android: 95, node: '0.63.0' };
  const request = async (url, options) => {
    if (new URL(url).hostname === 'identity.example') return Response.json({ value: 'test' });
    if (options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body), { withdraw: { ios: 151, android: 95 }, android: 94, node: '0.63.0' });
      return Response.json({ android: 94, node: '0.63.0' });
    }
    return Response.json(live);
  };
  await assert.rejects(runPromotion(env, request), assert.AssertionError);
  live = { android: 94, node: '0.63.0' };
  assert.equal((await runPromotion(env, request)).android, 94);
  await assert.rejects(runPromotion({ ...env, PLAY: '{"withdraw":{"ios":151}}' }, request), /Invalid PLAY/);
});

async function publisher(bucket) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const endpoint = 'https://updates.peppermessenger.com/releases';
  const ref = 'refs/heads/main';
  const repository = 'friendlyventures/pepper';
  const oldRepositoryId = '1511855758';
  const opsRepositoryId = '1514332952';
  const opsRepository = 'friendlyventures/pepper-ops';
  async function promote(changes, overrides = {}, repositoryId = oldRepositoryId) {
    const token = await new SignJWT({ repository, ref, repository_id: oldRepositoryId,
      repository_owner_id: '159575147', repository_visibility: 'private', event_name: 'workflow_run',
      workflow_ref: repository + '/.github/workflows/release-feed.yml@' + ref, ...overrides })
      .setProtectedHeader({ alg: 'RS256' }).setIssuer('https://token.actions.githubusercontent.com')
      .setAudience(endpoint).setIssuedAt().setExpirationTime('1 min').sign(privateKey);
    return promoteReleases(new Request(endpoint, { method: 'POST', body: JSON.stringify(changes),
      headers: { authorization: 'Bearer ' + token } }), bucket, repositoryId, publicKey);
  }
  const opsClaims = { repository_id: opsRepositoryId, repository: opsRepository,
    workflow_ref: opsRepository + '/.github/workflows/release-feed.yml@' + ref, environment: 'feed' };
  return { promote, endpoint, opsClaims, opsRepositoryId, oldRepositoryId };
}

test('only the main release workflow can advance the index and a delayed run cannot downgrade another platform', async () => {
  let index = { ios: 149, iosInternal: [120], android: 94, node: '0.62.0' };
  let writes = 0, customMetadata;
  const bucket = {
    get: async () => ({ etag: 'snapshot', json: async () => index, customMetadata }),
    async put(key, json, options) {
      assert.equal(key, 'releases.json');
      assert.equal(options.onlyIf.etagMatches, 'snapshot');
      writes++;
      customMetadata = options.customMetadata;
      return index = JSON.parse(json);
    },
  };
  const { promote, endpoint, opsClaims, opsRepositoryId, oldRepositoryId } = await publisher(bucket);
  assert.equal((await promote({ ios: 200 }, {}, '')).status, 403);
  assert.equal((await promote({})).status, 400);
  assert.equal((await promote({}, { repository_visibility: 'public' })).status, 403);
  for (const claims of [{ repository_id: '123456788' }, { repository: 'friendlyventures/other' },
    { repository_owner_id: '159575148' }, { repository_visibility: 'internal' },
    { repository_visibility: undefined }, { ref: 'refs/heads/dev' },
    { workflow_ref: 'other' }, { event_name: 'pull_request' }]) {
    assert.equal((await promote({ ios: 200 }, claims)).status, 403);
  }
  assert.equal((await promote({}, opsClaims, oldRepositoryId)).status, 403);
  assert.equal((await promote({}, {}, opsRepositoryId)).status, 403);
  assert.equal((await promote({}, opsClaims, opsRepositoryId)).status, 400);
  assert.equal((await promote({}, { ...opsClaims, environment: undefined }, opsRepositoryId)).status, 403);
  assert.equal((await promote({}, { ...opsClaims, environment: 'node' }, opsRepositoryId)).status, 403);
  assert.equal((await promote({}, { ...opsClaims, repository_visibility: 'public' }, opsRepositoryId)).status, 403);
  assert.equal((await promote({}, { ...opsClaims, workflow_ref: 'other' }, opsRepositoryId)).status, 403);
  assert.equal((await promote({}, opsClaims, '1514332953')).status, 403);
  assert.equal((await promote({ ios: 200, url: 'bad' })).status, 400);
  assert.equal((await promote({ ios: 148, android: 93, node: '0.9.0' })).status, 200);
  assert.equal(writes, 0);
  // An existing feed has only one pre-public window. Moving to a newer
  // candidate must not lose the original installation evidence.
  const legacy = '4:1798202100000:1798212100000';
  customMetadata = { iosReview: legacy };
  const review = '151:1798232100000:1798242100000';
  assert.equal((await promote({ iosReview: 'invalid' })).status, 400);
  assert.equal((await promote({ iosHistory: legacy })).status, 400);
  assert.equal((await promote({ iosReview: legacy, iosEarlier: [review] })).status, 400);
  const parallel = '149:1798212100000:1798242100000';
  assert.equal((await promote({ iosReview: review, iosEarlier: [parallel] })).status, 200);
  assert.equal((await promote({ iosReview: '151:1798232100000:1798241100000' })).status, 200);
  const feed = await worker.fetch(new Request(endpoint), { UPDATES: bucket });
  assert.equal(feed.headers.get('X-Pepper-TestFlight-Review'), review);
  assert.equal(feed.headers.get('X-Pepper-TestFlight-History'), [review, parallel, legacy].join(','));
  assert.deepEqual(await feed.json(), index);
  const res = await promote({ ios: 151, iosInternal: [150], node: '0.63.0' });
  assert.deepEqual(await res.json(), { ios: 151, iosInternal: [120, 150], android: 94, node: '0.63.0' });
  assert.equal(writes, 2);
  assert.equal(customMetadata.iosReview, undefined);
  const approved = await worker.fetch(new Request(endpoint), { UPDATES: bucket });
  assert.equal(approved.headers.get('X-Pepper-TestFlight-Review'), null);
  assert.equal(approved.headers.get('X-Pepper-TestFlight-History'), [review, parallel, legacy].join(','));
  assert.deepEqual(await approved.json(), index);
  const play = await promote({ android: 95 }, { event_name: 'schedule' });
  assert.equal(play.status, 200);
  assert.deepEqual(index, { ios: 151, iosInternal: [120, 150], android: 95, node: '0.63.0' });
  assert.equal(binaryUpdate(index, 'android', '94').url, 'https://play.google.com/store/apps/details?id=com.friendlyventures.pepper');
  assert.equal(binaryUpdate(index, 'android', '95'), undefined);
  assert.equal((await promote({ withdraw: { ios: 150 } })).status, 409);
  assert.equal((await promote({ withdraw: { android: true } })).status, 400);
  assert.equal((await promote({ withdraw: { ios: 151, android: 95 }, android: 94 })).status, 200);
  assert.deepEqual(index, { iosInternal: [120, 150], android: 94, node: '0.63.0' });
  assert.equal((await promote({ withdraw: { node: '0.63.0' } })).status, 200);
  assert.equal(index.node, undefined);
  assert.equal((await promote({ withdraw: { node: '0.63.0' }, android: 95 })).status, 200);
  assert.equal(index.android, 95);
  bucket.put = async () => null;
  assert.equal((await promote({ android: 96 })).status, 409);
});

test('store versions advance independently without changing the beta or Node response', async () => {
  const beta = { ios: 17, iosInternal: [7, 8], android: 7, node: '0.76.6' };
  const review = '18:1798202100000:1798212100000';
  let stable = null, writes = 0;
  const bucket = {
    get: async key => key === 'releases.json' ? { json: async () => beta, customMetadata: { iosReview: review } } : stable,
    async put(key, data, { onlyIf }) {
      assert.equal(key, 'stable-releases.json');
      assert.deepEqual(onlyIf, stable ? { etagMatches: stable.etag } : { etagDoesNotMatch: '*' });
      return stable = { etag: String(++writes), json: async () => JSON.parse(data) };
    },
  };
  const { promote: publish, endpoint, opsClaims, opsRepositoryId } = await publisher(bucket);
  const promote = body => publish(body, opsClaims, opsRepositoryId);
  async function checkStore(ios, android) {
    const feed = await worker.fetch(new Request(endpoint), { UPDATES: bucket });
    assert.deepEqual(await feed.json(), beta);
    assert.equal(feed.headers.get('X-Pepper-TestFlight-Review'), review);
    assert.equal(feed.headers.get('X-Pepper-TestFlight-History'), review);
    assert.equal(feed.headers.get('X-Pepper-App-Store-Version'), ios);
    assert.equal(feed.headers.get('X-Pepper-Play-Stable-Version'), android);
  }

  await checkStore(null, null);
  assert.equal((await publish({ iosStable: '1.2.0' }, {}, opsRepositoryId)).status, 403);
  for (const version of ['1.0.0', '1.3.1', '1.02.0', '1.2.0-rc', '1.2', '1.2.0.1', 18, null]) {
    assert.equal((await promote({ iosStable: version })).status, 400);
  }
  for (const extra of [{ ios: 19 }, { url: 'https://example.com' }, { withdraw: {} }, { iosReview: review }]) {
    assert.equal((await promote({ androidStable: '1.2.0', ...extra })).status, 400);
  }
  assert.equal(writes, 0);
  assert.equal((await promote({ iosStable: '1.2.9' })).status, 200);
  await checkStore('1.2.9', null);
  assert.equal((await promote({ iosStable: '1.2.10', androidStable: '1.8.0' })).status, 200);
  assert.equal((await promote({ androidStable: '1.10.0' })).status, 200);
  assert.equal((await promote({ androidStable: '1.10.0' })).status, 200);
  assert.equal((await promote({ iosStable: '1.2.9', androidStable: '1.12.0' })).status, 409);
  await checkStore('1.2.10', '1.10.0');
  assert.equal(writes, 3);
  bucket.put = async () => null;
  assert.equal((await promote({ iosStable: '1.4.0' })).status, 409);
  bucket.put = async () => ({ etag: 'replaced' });
  assert.equal((await promote({ iosStable: '1.4.0' })).status, 409);
  stable = { json: async () => ({ iosStable: '1.3.0' }) };
  await checkStore(null, null);
  assert.equal((await promote({ iosStable: '1.4.0' })).status, 503);
  stable = { json: async () => { throw Error('unavailable'); } };
  await checkStore(null, null);
});

test('TestFlight history is bounded and never becomes an offer', async () => {
  const windows = Array.from({ length: 19 }, (_, i) => (i + 1) + ':1798202100000:1798212100000');
  const customMetadata = { iosHistory: [...windows, 'bad', '20:1798212100000:1798202100000',
    '19:1798202100000:1798202200000'].join(',') };
  const index = { ios: 2 };
  const response = await worker.fetch(new Request('https://updates.peppermessenger.com/releases'), {
    UPDATES: { get: async () => ({ customMetadata, json: async () => index }) },
  });
  assert.equal(response.headers.get('X-Pepper-TestFlight-History'), windows.reverse().slice(0, 16).join(','));
  assert.equal(response.headers.get('X-Pepper-TestFlight-Review'), null);
  assert.deepEqual(await response.json(), index);
});

test('the node offer waits for both architectures and matching public tags', async () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const manifests = [];
  let latest = 'other';
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const trust = publicKey.export({ format: 'jwk' }).x;
  let envelope;
  const request = async url => {
    if (url.includes('/token?')) return Response.json({ token: 'test' });
    if (url.endsWith('node-update.json')) return envelope ? Response.json(envelope) : new Response(null, { status: 404 });
    return Response.json({ manifests }, { headers: { 'docker-content-digest': url.endsWith('/latest') ? latest : digest } });
  };
  assert.deepEqual(await discoverNode('0.63.0', request), {});
  latest = digest;
  manifests.push({ digest, platform: { architecture: 'amd64', os: 'linux' } });
  await assert.rejects(discoverNode('0.63.0', request), /arm64/);
  manifests.push({ digest, platform: { architecture: 'arm64', os: 'linux' } });
  await assert.rejects(discoverNode('0.63.0', request, ''), /not provisioned/);
  assert.deepEqual(await discoverNode('0.63.0', request, trust), {});
  const issued = Math.floor(Date.now() / 1000);
  const bytes = Buffer.from(JSON.stringify({ format: 'pepper-node-v1', version: '0.63.0', issued, expires: issued + 3600 }));
  envelope = { payload: bytes.toString('base64url'), signature: sign(null, bytes, privateKey).toString('base64url') };
  assert.deepEqual(await discoverNode('0.63.1', request, trust), {});
  assert.deepEqual(await discoverNode('0.63.0', request, trust), { node: '0.63.0' });
  const expired = Buffer.from(JSON.stringify({ format: 'pepper-node-v1', version: '0.63.0',
    issued: issued - 3600, expires: issued - 120 }));
  envelope = { payload: expired.toString('base64url'), signature: sign(null, expired, privateKey).toString('base64url') };
  assert.deepEqual(await discoverNode('0.63.0', request, trust), { withdraw: { node: '0.63.0' } });
  envelope.payload = Buffer.from('{}').toString('base64url');
  await assert.rejects(discoverNode('0.63.0', request, trust), /signature/);
});

async function check(data) {
  const env = { UPDATES: { get: async key => {
    if (key === 'stable-releases.json') return null;
    assert.equal(key, 'releases.json');
    return data === undefined ? null : { json: async () => JSON.parse(data) };
  } } };
  const response = await worker.fetch(new Request('https://updates.peppermessenger.com/releases'), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  return response.json();
}

test('release writes fail closed on a missing binding or a non-update host', async () => {
  const options = { method: 'POST', headers: { authorization: 'Bearer test' } };
  const endpoint = 'https://updates.peppermessenger.com/releases';
  assert.equal((await worker.fetch(new Request(endpoint, options), {})).status, 403);
  const wrong = endpoint.replace('updates.', 'media.');
  assert.equal((await worker.fetch(new Request(wrong, options), {})).status, 404);
});

test('release discovery ignores missing, malformed and untrusted pointers', async () => {
  for (const data of [undefined, '{', 'null', '{"node":"0.27.0-beta"}', '{"android":-1}',
    '{"ios":23.5}', '{"iosInternal":[76,74]}', '{"ios":12,"url":"https://example.com"}']) {
    assert.deepEqual(await check(data), {});
  }
});

test('TestFlight internal builds stay separate from external testers and Play uses version codes', async () => {
  const index = { ios: 36, iosInternal: [74, 75, 76], android: 42 };
  const releases = await check(JSON.stringify(index));
  assert.deepEqual(releases, index);
  assert.equal(binaryUpdate(releases, 'ios', '31').latest, 36);
  assert.equal(binaryUpdate(releases, 'ios', '36'), undefined);
  assert.equal(binaryUpdate(releases, 'ios', '73'), undefined);
  assert.deepEqual(binaryUpdate(releases, 'ios', '74'), { platform: 'ios', current: 74, latest: 76,
    url: 'https://testflight.apple.com/v1/app/6852238584' });
  assert.equal(binaryUpdate(releases, 'ios', '76'), undefined);
  assert.equal(binaryUpdate(releases, 'android', '41').latest, 42);
  assert.equal(binaryUpdate(releases, 'android', '43'), undefined);
  assert.equal(binaryUpdate(releases, 'android', '1.0.6'), undefined);
  assert.equal(binaryUpdate(releases, 'macos', '1'), undefined);
});

test('a node notice requires a known newer stable version and authenticated sync', () => {
  const index = { node: '0.27.0' };
  assert.equal(nodeUpdate(index, '0.9.1').latest, '0.27.0');
  assert.equal(nodeUpdate(index, '0.27.0'), undefined);
  assert.equal(nodeUpdate(index, '1.0.0'), undefined);
  assert.equal(nodeUpdate(index, 'dev'), undefined);
  assert.equal(nodeUpdate(index, undefined), undefined);
  assert.equal(nodeUpdate({ node: '0.26.0' }, null), undefined);
  assert.equal(nodeUpdate(index, null).latest, '0.27.0');
});
