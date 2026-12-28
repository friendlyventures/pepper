import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { test } from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const secret = () => randomBytes(32).toString('hex');
const limit = (namespace_id, limit) => ({ namespace_id, simple: { limit, period: 60 } });

const modules = ['worker.js', 'body.js', 'gateway.js', 'provider-key.js', 'apns.js', 'fcm.js'].map(path => ({ type: 'ESModule', path }));
const origin = 'https://push.peppermessenger.com/v1/';

for (const fault of ['wrong project', 'swapped keys', 'no bindings']) {
  test('deployment fails closed before enrollment with ' + fault, t => verifyIsolation(t, fault));
}

async function verifyIsolation(t, fault) {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const apple = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const worker = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'push', modules, compatibilityDate: '2026-12-16',
      ratelimits: { ENROLL: limit('10001', 1) },
      bindings: fault === 'no bindings' ? {} : {
        PEPPER_FCM_EMAIL: fault === 'wrong project'
          ? 'sender@foreign-project.iam.gserviceaccount.com' : 'sender@fv-pepper-push.iam.gserviceaccount.com',
        PEPPER_FCM_KEY: fault === 'swapped keys' ? apple : key,
        PEPPER_APNS_KEY_ID: 'EXAMPLE123', PEPPER_APNS_KEY: fault === 'swapped keys' ? key : apple,
        PEPPER_ROUTE_KEY: secret(),
      },
      outboundService: () => assert.fail('Unexpected provider request'),
    }],
  }));
  t.after(() => worker.dispose());
  assert.equal((await worker.dispatchFetch('https://other.invalid/v1/health')).status, 404);
  assert.equal((await worker.dispatchFetch(origin + 'health')).status, 503);
  assert.equal((await worker.dispatchFetch(origin + 'challenge-android', {
    method: 'POST', headers: { authorization: 'Bearer ' + secret(), 'content-type': 'application/json' }, body: '{}',
  })).status, 503);
}

// Keep both providers behind mocked outbound requests in workerd.
for (const android of [false, true]) {
  for (const upgraded of [false, true]) {
    const mode = (android ? 'Android' : 'APNs') + (upgraded ? ' inbox' : ' legacy');
    if (upgraded) {
      for (const preview of [undefined, randomBytes(1528).toString('base64url')]) {
        test(mode + (preview ? ' sealed' : ' generic') + ' request',
          t => verifyDelivery(t, android, true, preview, 'request'));
      }
    }
    test(mode + ' generic alert and silent control', t => verifyDelivery(t, android, upgraded));
    test(mode + ' maximum sealed preview and badge', t => verifyDelivery(t, android, upgraded, randomBytes(1528).toString('base64url')));
  }
}

async function verifyDelivery(t, android, upgraded, preview, kind) {
  const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const apple = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { publicKey } = android ? google : apple;
  const bearer = secret(), token = android ? 'd' + secret().slice(0, 21) : secret();
  const sent = [];
  const appleHeaders = [];
  const worker = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'push',
      modules,
      compatibilityDate: '2026-12-16',
      durableObjects: { INSTALL: { className: 'Installation', useSQLite: true } },
      ratelimits: { LIMIT: limit('10000', 10), ENROLL: limit('10001', 1), TICKET: limit('10002', 1) },
      bindings: {
        PEPPER_APNS_KEY_ID: 'EXAMPLE123', PEPPER_APNS_KEY: apple.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        PEPPER_FCM_EMAIL: 'sender@fv-pepper-push.iam.gserviceaccount.com', PEPPER_FCM_KEY: google.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        PEPPER_ROUTE_KEY: secret(),
      },
      outboundService: async request => {
        if (android) {
          if (request.url === 'https://oauth2.googleapis.com/token') {
            const assertion = new URLSearchParams(await request.text()).get('assertion');
            const [header, body, signature] = assertion.split('.');
            assert.ok(verify('sha256', Buffer.from(header + '.' + body), publicKey, Buffer.from(signature, 'base64url')));
            assert.equal(JSON.parse(Buffer.from(body, 'base64url')).scope, 'https://www.googleapis.com/auth/firebase.messaging');
            return Response.json({ access_token: 'test', expires_in: 3600 });
          }
          assert.equal(request.url, 'https://fcm.googleapis.com/v1/projects/fv-pepper-push/messages:send');
          assert.equal(request.headers.get('authorization'), 'Bearer test');
          const body = await request.text();
          assert.ok(Buffer.byteLength(body) <= 4096);
          sent.push(JSON.parse(body).message);
          return Response.json({});
        }
        assert.equal(request.url, 'https://api.push.apple.com/3/device/' + token);
        assert.equal(request.headers.get('apns-topic'), 'com.friendlyventures.pepper');
        const [header, body, signature] = request.headers.get('authorization').slice(7).split('.');
        assert.ok(verify('sha256', Buffer.from(header + '.' + body),
          { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
        const payload = await request.text();
        assert.ok(Buffer.byteLength(payload) <= 4096);
        appleHeaders.push(request.headers);
        sent.push(JSON.parse(payload));
        return new Response(null, { status: 200 });
      },
    }],
  }));
  t.after(() => worker.dispose());

  assert.equal((await worker.dispatchFetch(origin + 'health')).status, 204);

  async function post(action, fields, credential, status) {
    const headers = { 'content-type': 'application/json' };
    if (credential) headers.authorization = 'Bearer ' + credential;
    const res = await worker.dispatchFetch(origin + action, {
      method: 'POST', headers,
      body: JSON.stringify(fields),
    });
    assert.equal(res.status, status, action + ' returned ' + res.status);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    if (status === 200) return res.json();
  }

  const claim = createHash('sha256').update((android ? 'android:' : '') + token + ':' + bearer).digest('hex');
  const { signature, expires } = await post('ticket', { claim }, undefined, 200);
  await post('ticket', { claim }, undefined, 429);
  const { route } = android
    ? await post('challenge-android', { fid: token, signature, expires }, bearer, 200)
    : await post('challenge', { token, signature, expires }, bearer, 200);
  await post('challenge', {}, bearer, 429);
  await t.waitFor(() => assert.equal(sent.length, 1), { interval: 5, timeout: 2000 });
  const challenge = android ? sent[0].data.challenge : sent[0].body.challenge;
  if (android) assert.deepEqual(sent[0], { fid: token, data: { challenge }, android: { priority: 'NORMAL', ttl: '0s' } });
  await post('confirm', { route, challenge: secret() }, bearer, 403);
  const { management, trigger } = await post('confirm', { route, challenge }, bearer, 200);
  await post('confirm', { route, challenge }, bearer, 403);
  const event = secret();
  const active = Array.from({ length: 16 }, () => secret().slice(0, 32));
  const scope = secret().slice(0, 32);
  const control = upgraded ? { scope, revision: 0, active: [] } : undefined;
  const inbox = upgraded ? { scope, revision: Number.MAX_SAFE_INTEGER, active, id: active[0] } : undefined;
  const badge = upgraded && !preview ? undefined : 0;
  await post('send', { route, event: secret(), expires, badgeOnly: true, badge, inbox: control }, trigger, 204);
  const clear = sent.pop();
  if (android) {
    const data = { kind: 'badge' };
    if (control) data.inbox = JSON.stringify(control);
    if (badge !== undefined) data.badge = '0';
    assert.deepEqual(clear, {
      fid: token, data,
      android: { priority: 'NORMAL', collapse_key: 'badge', ttl: clear.android.ttl },
    });
  } else {
    const headers = appleHeaders.pop();
    assert.equal(headers.get('apns-collapse-id'), 'badge');
    assert.equal(headers.get('apns-push-type'), badge === undefined ? 'background' : 'alert');
    assert.equal(headers.get('apns-priority'), badge === undefined ? '5' : '10');
    if (control) {
      const aps = { 'content-available': 1 };
      if (badge !== undefined) aps.badge = 0;
      assert.deepEqual(clear, { aps, inbox: control });
    } else assert.deepEqual(clear, { aps: { badge: 0 } });
  }
  const alert = { route, event, expires, preview, inbox, badge: 7, kind };
  await post('send', alert, trigger, 204);
  await post('send', alert, trigger, 204);
  if (!android) assert.equal(appleHeaders[1].get('apns-collapse-id'), inbox?.id ?? 'messages');
  if ((preview || inbox) && android) {
    const { ttl } = sent[1].android;
    assert.match(ttl, /^\d+s$/);
    const data = { kind: kind ?? 'message', badge: '7' };
    if (preview) data.preview = preview;
    if (inbox) data.inbox = JSON.stringify(inbox);
    const config = { priority: 'HIGH', ttl };
    if (!inbox) config.collapse_key = 'messages';
    assert.deepEqual(sent[1], { fid: token, data, android: config });
  } else if (preview || inbox) {
    const payload = {
      aps: { alert: { title: 'Pepper', body: kind ? 'New request or invitation' : 'New message' }, 'mutable-content': 1, sound: 'default', badge: 7 },
      body: { kind: kind ?? 'message' },
    };
    if (preview) payload.preview = preview;
    if (inbox) payload.inbox = inbox;
    assert.deepEqual(sent[1], payload);
  } else if (android) {
    assert.deepEqual(sent[1].notification, { title: 'Pepper', body: 'New message' });
    assert.deepEqual(sent[1].data, { kind: 'message', badge: '7' });
    assert.equal(sent[1].android.notification.notification_count, 7);
    assert.equal(sent[1].fid, token);
    assert.equal(sent[1].android.notification.channel_id, 'messages');
  } else assert.deepEqual(sent[1], { aps: { alert: 'New message', sound: 'default', badge: 7 }, body: { kind: 'message' } });
  await post('renew', { route }, management, 204);
  await post('revoke', { route }, management, 204);
  await post('send', { route, event: secret(), expires }, trigger, 410);
  assert.equal(sent.length, 2);
}
