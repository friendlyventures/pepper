import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverAndroid, reconcilePlay } from '../scripts/discover-android.mjs';

test('scheduled checks replace a withdrawn Play offer only after confirming the active track', async () => {
  const lookup = (...responses) => reconcilePlay('fixture', async url => {
    if (!url.includes('androidpublisher.googleapis.com')) return Response.json({ android: 95 });
    return responses.shift();
  });
  const track = (...releases) => Response.json({ releases });
  assert.deepEqual(await lookup(track(release(95))), { android: 95 });
  assert.deepEqual(await lookup(track(release(94)), track(release(94))), {
    android: 94, withdraw: { android: 95 },
  });
  await assert.rejects(lookup(track(release(94)), track(release(95))), /inconsistent/);
  await assert.rejects(lookup(track()), /did not confirm/);
  await assert.rejects(lookup(new Response(null, { status: 503 })), /503/);
});

function release(versionCode, state = 'PUBLISHED') {
  return {
    track: 'internal', releaseName: '999 (marketing name)',
    releaseLifecycleState: 'RELEASE_LIFECYCLE_STATE_' + state,
    activeArtifacts: [{ versionCode }],
  };
}

const discover = (...releases) => discoverAndroid('fixture', async (url, options) => {
  assert.equal(url, 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.friendlyventures.pepper/tracks/internal/releases');
  assert.equal(options.method ?? 'GET', 'GET');
  assert.equal(options.redirect, 'error');
  return Response.json({ releases });
});

test('only available internal artifacts advance the Play version code', async () => {
  const pending = [release(98, 'DRAFT'), release(97, 'IN_REVIEW'), release(96, 'APPROVED_NOT_PUBLISHED')];
  assert.deepEqual(await discover(...pending), {});
  assert.deepEqual(await discover(...pending, release(94)), { android: 94 });
  assert.deepEqual(await discover(...pending, release(95)), { android: 95 });
});

test('unverified, ambiguous or unrelated Play builds cannot become offers', async () => {
  await assert.rejects(discoverAndroid('fixture', async () => new Response('', { status: 403 })), /403/);
  await assert.rejects(discoverAndroid('fixture', async () =>
    Response.json({ error: { message: 'Listing releases quota exceeded.' } }, { status: 403 })), /quota exceeded/);
  await assert.rejects(discover({ ...release(97), track: 'production' }));
  await assert.rejects(discover(release(94), release(95)));
  await assert.rejects(discover({ ...release(94), activeArtifacts: [{ versionCode: 94 }, { versionCode: 95 }] }));
  await assert.rejects(discover(release('94')));
});

function testTrack(pin, releases, internal) {
  return reconcilePlay('fixture', async url => {
    if (url === 'https://updates.peppermessenger.com/releases') return Response.json({ android: 7 });
    const root = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.friendlyventures.pepper/tracks/';
    if (url === root + 'internal/releases') {
      assert.ok(internal, 'Unexpected fallback to the internal track');
      return Response.json({ releases: [release(internal)] });
    }
    assert.equal(url, root + pin.split(':')[0] + '/releases');
    return Response.json({ releases });
  }, pin);
}

test('closed and open testing share only the verified version, even when internal is ahead', async () => {
  for (const track of ['alpha', 'beta']) {
    const current = { ...release(7), track };
    const next = { ...release(8), track };
    assert.deepEqual(await testTrack(track + ':7', [current], 7), { android: 7 });
    await assert.rejects(testTrack(track + ':7', [current], 6), /internal testers/);
    assert.deepEqual(await testTrack(track + ':8', [next], 9), { android: 8 });
    await assert.rejects(testTrack(track + ':8', [next], 7), /internal testers/);
    await assert.rejects(testTrack(track + ':7', [next]), /did not confirm/);
    await assert.rejects(testTrack(track + ':8', [current, next]), /one active release/);
  }
});

test('a deliberate rollback requires two consistent readings of both Play tracks', async () => {
  for (const track of ['alpha', 'beta']) {
    const verify = async (secondTest, secondInternal) => {
      const versions = { [track]: [7, secondTest], internal: [9, secondInternal] };
      const result = await reconcilePlay('fixture', async url => {
        if (url === 'https://updates.peppermessenger.com/releases') return Response.json({ android: 8 });
        const name = url.split('/').at(-2);
        const code = versions[name].shift();
        return Response.json({ releases: code ? [{ ...release(code), track: name }] : [] });
      }, track + ':7');
      assert.deepEqual(versions, { [track]: [], internal: [] });
      return result;
    };
    assert.deepEqual(await verify(7, 9), { android: 7, withdraw: { android: 8 } });
    await assert.rejects(verify(8, 9), /did not confirm|inconsistent/);
    await assert.rejects(verify(7, 8), /inconsistent/);
    await assert.rejects(verify(7, 6), /internal testers|inconsistent/);
    await assert.rejects(verify(7, undefined), /internal testers|inconsistent/);
  }
});

test('a missing, unapproved or misconfigured open test never falls back to internal', async () => {
  await assert.rejects(testTrack('beta:7', []), /did not confirm/);
  await assert.rejects(testTrack('beta:7', [{ ...release(7, 'IN_REVIEW'), track: 'beta' }]), /did not confirm/);
  await assert.rejects(testTrack('beta:7', [release(7)]), /one active release/);
  for (const pin of ['beta', 'production:7', 'alpha:0', 'beta:2100000001']) {
    await assert.rejects(testTrack(pin, []), /must be/);
  }
});
