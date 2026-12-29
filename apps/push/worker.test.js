import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { test } from 'node:test';
import { issuer } from './attest.fixture.js';
import { build } from 'vite';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const digest = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const limit = (namespace_id, limit) => ({ namespace_id, simple: { limit, period: 60 } });

// Bundle the actual Worker and its Web Crypto dependencies for workerd.
async function bundle(plugins = []) {
  const { output } = await build({
    configFile: false, logLevel: 'error', plugins,
    build: {
      write: false, target: 'esnext', minify: false,
      rolldownOptions: { input: 'worker.js', preserveEntrySignatures: 'strict', external: ['cloudflare:workers'] },
    },
  });
  return [{ type: 'ESModule', path: 'worker.js', contents: output[0].code }];
}
const modules = await bundle();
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
  test((android ? 'FCM' : 'PushKit') + ' calls require separate confirmed credentials',
    t => verifyDelivery(t, android, true, undefined, undefined, true));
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

test('TestFlight enrollment requires the attested challenge and never falls back to pins', async t => {
  const authority = await issuer();
  const trusted = await bundle([{
    name: 'synthetic-attestation-issuer',
    transform(code, id) {
      if (id.endsWith('/attest.js')) {
        const root = code.match(/const root = '([^']+)'/)[1];
        assert.equal(digest(Buffer.from(root, 'base64')),
          '1cb9823ba28ba6ad2d33a006941de2ae4f513ef1d4e831b9f7e0fa7b6242c932');
        return code.replace(root, authority.anchor);
      }
    },
  }]);
  const foreign = await issuer();
  for (const attempts of [
    ['pin', 'replay', { category: 2 }],
    [{ category: 3 }, { prefix: '0123456789' }, { category: 4 }],
    [{ development: true }, 'foreign', { category: null }],
  ]) {
    await verifyDelivery(t, false, true, undefined, undefined, true, { authority, foreign, trusted, attempts });
  }
});

async function verifyDelivery(t, android, upgraded, preview, kind, calls = false, attest) {
  const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const apple = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { publicKey } = android ? google : apple;
  const bearer = secret(), token = android ? 'd' + secret().slice(0, 21) : secret();
  const voip = secret();
  const pair = digest('pepper/call-pair/1:' + digest('ios:' + token) + ':' + voip);
  const sent = [];
  const appleHeaders = [];
  const voipErrors = [];
  const worker = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'push',
      modules: attest?.trusted ?? modules,
      compatibilityDate: '2026-12-16',
      durableObjects: { INSTALL: { className: 'Installation', useSQLite: true } },
      ratelimits: { LIMIT: limit('10000', calls ? 30 : 10), ENROLL: limit('10001', calls ? 10 : 1), TICKET: limit('10002', 1) },
      bindings: {
        ...(attest && { PEPPER_CALL_APP_ATTEST: '1', PEPPER_CALL_APP_ID_PREFIX: '1234567890' }),
        PEPPER_CALL_BUILD: !calls ? 'off' : attest || android ? 'production' : 'fixture',
        ...(calls && android && { PEPPER_CALL_APP_ATTEST: '1', PEPPER_CALL_APP_ID_PREFIX: '1234567890' }),
        ...(!calls && { PEPPER_CALL_RINGS: '1', PEPPER_CALL_APP_ATTEST: '1', PEPPER_CALL_APP_ID_PREFIX: '1234567890' }),
        ...(calls && { PEPPER_CALL_RINGS: '1', PEPPER_CALL_VOIP_PAIRS: pair }),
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
        const incoming = calls && request.headers.get('apns-push-type') === 'voip';
        assert.equal(request.url, 'https://api.push.apple.com/3/device/' + (incoming ? voip : token));
        assert.equal(request.headers.get('apns-topic'), 'com.friendlyventures.pepper' + (incoming ? '.voip' : ''));
        const [header, body, signature] = request.headers.get('authorization').slice(7).split('.');
        assert.ok(verify('sha256', Buffer.from(header + '.' + body),
          { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
        const payload = await request.text();
        assert.ok(Buffer.byteLength(payload) <= 4096);
        appleHeaders.push(request.headers);
        sent.push(JSON.parse(payload));
        if (incoming && voipErrors.length) return Response.json({ reason: voipErrors.shift() }, { status: 400 });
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
  if (!calls) await post('challenge', {}, bearer, 429);
  await t.waitFor(() => assert.equal(sent.length, 1), { interval: 5, timeout: 2000 });
  const challenge = android ? sent[0].data.challenge : sent[0].body.challenge;
  if (android) assert.deepEqual(sent[0], { fid: token, data: { challenge }, android: { priority: 'NORMAL', ttl: '0s' } });
  await post('confirm', { route, challenge: secret() }, bearer, 403);
  const { management, trigger } = await post('confirm', { route, challenge }, bearer, 200);
  await post('confirm', { route, challenge }, bearer, 403);
  if (calls) {
    const enrollment = { route };
    await post('call-enroll', enrollment, trigger, 410);
    if (!android) {
      await post('call-enroll', enrollment, management, 403);
      await post('call-bind', { route }, management, 204);
      const nonce = sent.pop();
      const headers = appleHeaders.pop();
      assert.equal(headers.get('apns-push-type'), 'background');
      assert.equal(headers.get('apns-priority'), '5');
      assert.equal(headers.get('apns-expiration'), '0');
      assert.match(nonce.callChallenge, /^[0-9a-f]{64}$/);
      assert.deepEqual(nonce, { aps: { 'content-available': 1 }, callChallenge: nonce.callChallenge });
      enrollment.voip = voip;
      const proof = nonce => digest('pepper/call-bind/1:' + route + ':' + nonce + ':' + voip);
      enrollment.proof = proof(nonce.callChallenge);
      if (attest) {
        // Each rejection must consume the single-use challenge, even with a valid pin.
        let challenge = nonce.callChallenge;
        for (const variant of attest.attempts) {
          enrollment.proof = proof(challenge);
          const signer = variant === 'foreign' ? attest.foreign : attest.authority;
          const extras = variant === 'pin' ? {} : await signer.sign(enrollment,
            variant === 'replay' ? nonce.callChallenge : challenge, variant);
          if (variant === attest.attempts.at(-1)) {
            Object.assign(enrollment, extras);
            break;
          }
          await post('call-enroll', { ...enrollment, ...extras }, management, 403);
          await post('call-bind', { route }, management, 204);
          challenge = sent.pop().callChallenge;
          assert.equal(appleHeaders.pop().get('apns-push-type'), 'background');
        }
      }
    }
    const call = await post('call-enroll', enrollment, management, 200);
    if (!android) await post('call-enroll', enrollment, management, 403);
    const grant = { route, callRoute: call.callRoute };
    const ring = { ...grant, event: crypto.randomUUID(), action: 'ring', expires: Date.now() + 29_000 };
    await post('call-send', ring, trigger, 410);
    if (!android) {
      for (const reason of ['BadTopic', 'TopicDisallowed']) {
        voipErrors.push(reason);
        await post('call-send', { ...ring, event: crypto.randomUUID() }, call.trigger, 503);
        // A topic failure cannot trigger fallback to an ordinary alert.
        assert.equal(sent.length, 2);
        assert.equal(sent.pop().kind, 'call');
        assert.equal(appleHeaders.pop().get('apns-push-type'), 'voip');
      }
    }
    await post('call-send', ring, call.trigger, 204);
    await post('call-send', ring, call.trigger, 204);
    await post('call-send', { ...ring, action: 'stop' }, call.trigger, 204);
    const data = { kind: 'call', event: ring.event, action: 'ring', expires: String(ring.expires) };
    if (android) {
      assert.equal(sent.length, 3);
      for (const action of ['stop', 'ring']) {
        const message = sent.pop();
        const { ttl } = message.android;
        assert.match(ttl, /^([0-9]|[12][0-9]|30)s$/);
        assert.deepEqual(message, {
          fid: token, data: { ...data, action },
          android: { ttl, priority: action === 'ring' ? 'HIGH' : 'NORMAL' },
        });
      }
    } else {
      assert.equal(sent.length, 2);
      assert.deepEqual(sent.pop(), { aps: { 'content-available': 1 }, ...data });
      const headers = appleHeaders.pop();
      assert.equal(headers.get('apns-push-type'), 'voip');
      assert.equal(headers.get('apns-priority'), '10');
      assert.equal(headers.get('apns-expiration'), '0');
      assert.equal(headers.has('apns-collapse-id'), false);
    }
    await post('call-revoke', grant, management, 204);
    await post('call-send', ring, call.trigger, 410);
  } else {
    await post('call-enroll', { route }, management, 404);
  }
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
