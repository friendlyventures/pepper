import assert from 'node:assert/strict';
import { nodeUpdate, readReleases, reviewWindow, testFlightHeader } from '../../mobile/releases.ts';

const endpoint = 'https://updates.peppermessenger.com/releases';

export async function promote(env, request = fetch) {
  const changes = {};
  const withdraw = {};
  for (const source of ['APPLE', 'PLAY', 'NODE_IMAGE']) {
    if (!env[source]) continue;
    const result = JSON.parse(env[source]);
    const allowed = { APPLE: ['ios', 'iosInternal'], PLAY: ['android'], NODE_IMAGE: ['node'] }[source];
    assert.ok(result && typeof result === 'object' && !Array.isArray(result));
    const { withdraw: removed = {}, iosReview, iosEarlier, ...offers } = result;
    if (iosEarlier !== undefined) {
      assert.ok(source === 'APPLE' && iosReview && Array.isArray(iosEarlier) &&
        iosEarlier.length <= 15 && iosEarlier.every(value => typeof value === 'string' && reviewWindow(value)));
      changes.iosEarlier = iosEarlier;
    }
    if (iosReview !== undefined) {
      assert.ok(source === 'APPLE' && reviewWindow(iosReview), 'Invalid TestFlight review window');
      changes.iosReview = iosReview;
    }
    const verified = readReleases(offers);
    if (!verified || !readReleases(removed) ||
        Object.keys(offers).some(channel => !allowed.includes(channel)) ||
        Object.keys(removed).some(channel => channel !== allowed[0])) {
      throw Error('Invalid ' + source + ' discovery result');
    }
    Object.assign(withdraw, removed);
    // readReleases fills absent channels with undefined. Keep earlier discoveries intact.
    for (const [channel, value] of Object.entries(verified)) {
      if (value !== undefined) changes[channel] = value;
    }
  }
  if (Object.keys(withdraw).length) changes.withdraw = withdraw;
  if (!Object.keys(changes).length) throw Error('No verified releases');

  const oidc = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidc.searchParams.set('audience', endpoint);
  const options = { redirect: 'error', signal: AbortSignal.timeout(30000) };
  const identity = await request(oidc, { ...options,
    headers: { authorization: 'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
  });
  if (!identity.ok) throw Error('Unable to get release workflow identity');
  const { value } = await identity.json();
  const saved = await request(endpoint, { ...options, method: 'POST', body: JSON.stringify(changes),
    headers: { authorization: 'Bearer ' + value, 'content-type': 'application/json' },
  });
  if (!saved.ok) throw Error('Release promotion failed with HTTP ' + saved.status);
  const expected = readReleases(await saved.json());
  assert.ok(expected, 'Invalid promotion result');
  const response = await request(endpoint, options);
  assert.ok(response.ok, 'Public release index unavailable');
  const live = readReleases(await response.json());
  assert.deepEqual(live, expected);
  if (changes.iosReview) assert.equal(response.headers.get(testFlightHeader), changes.iosReview);
  for (const channel of Object.keys(withdraw)) {
    assert.equal(live[channel], changes[channel], 'Stale ' + channel + ' release');
    console.error('::warning::Withdrew ' + channel + ' release ' + withdraw[channel] + '. Verify the download page.');
  }
  for (const platform of ['ios', 'android']) {
    if (changes[platform]) assert.ok(live[platform] >= changes[platform], 'Missing ' + platform + ' update');
  }
  for (const build of changes.iosInternal ?? []) {
    assert.ok(live.iosInternal?.includes(build), 'Missing internal TestFlight build ' + build);
  }
  if (changes.node) assert.ok(live.node && !nodeUpdate(changes, live.node), 'Missing node update');
  return live;
}

if (import.meta.main) console.log('Verified public release index:', JSON.stringify(await promote(process.env)));
