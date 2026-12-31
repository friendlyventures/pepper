import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';

import { deliver } from './apns.js';
import { expire, handle, issueTicket, validate } from './gateway.js';

const token = 'ab'.repeat(32);
const proof = '37'.repeat(32);
const key = '29'.repeat(32);
const env = { PEPPER_ROUTE_KEY: '15'.repeat(32) };
const hash = value => createHash('sha256').update(value).digest('hex');
const claim = hash(token + ':' + proof);

function storage() {
  const kv = new Map();
  kv.put = (k, v) => kv.set(k, structuredClone(v));
  return { kv, async setAlarm(time) { this.alarm = time; } };
}

async function installation(fid, db = storage()) {
  const ticket = await issueTicket(env, { claim: fid ? hash('android:' + fid + ':' + proof) : claim });
  const start = fid
    ? await validate('challenge-android', { fid, ...ticket }, proof, env)
    : await validate('challenge', { token, ...ticket }, proof, env);
  let challenge;
  const { route } = await handle(db, env, start, { notify: async (_, __, ___, nonce) => { challenge = nonce; } });
  const credentials = await handle(db, env, await validate('confirm', { route, challenge }, proof, env));
  return { db, route, ...credentials };
}

test('inbox accepts only bounded opaque tags and separates alerts from controls', async () => {
  const id = 'ab'.repeat(16);
  const snapshot = { scope: 'cd'.repeat(16), revision: 0, active: [id] };
  const alert = { ...snapshot, id };
  const check = (inbox, fields) => validate('send', {
    route: key, event: proof, expires: Date.now() + 60_000, inbox, ...fields,
  }, token, env);
  assert.ok(await check(alert));
  assert.equal((await check(alert, { kind: 'request' })).kind, 'request');
  assert.equal(await check(alert, { kind: 'private' }), undefined);
  assert.equal(await check(alert, { kind: 'request', sender: 'private' }), undefined);
  assert.equal(await check(snapshot, { kind: 'request', badgeOnly: true }), undefined);
  assert.equal(await validate('send', {
    route: key, event: proof, expires: Date.now() + 60_000, kind: 'request',
  }, token, env), undefined);
  assert.ok(await check({ ...snapshot, active: [] }, { badgeOnly: true }));
  assert.equal(await check(alert, { senderId: 'private' }), undefined);
  assert.equal(await check(alert, { badgeOnly: true }), undefined);
  assert.equal(await check(snapshot, { badgeOnly: true, preview: 'A'.repeat(72) }), undefined);
  for (const inbox of [
    null, true, {}, snapshot, { ...alert, senderId: 'private' },
    { ...alert, scope: token }, { ...alert, id: snapshot.scope }, { ...alert, active: [id, id] },
    { ...alert, active: [id, id.toUpperCase()] }, { ...alert, active: id }, { ...alert, active: [id, [id]] },
    { ...alert, active: [id, ...Array.from({ length: 16 }, (_, i) => hash(String(i)).slice(0, 32))] },
    ...[-1, 1.5, '1', 2 ** 53].map(revision => ({ ...alert, revision })),
  ]) assert.equal(await check(inbox), undefined);
});

test('retry unbadged inbox updates, allow distinct alerts at one revision and reject stale snapshots', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const { db, route, trigger } = await installation();
  const [first, second] = ['ab'.repeat(16), 'cd'.repeat(16)];
  const snapshot = { scope: 'ef'.repeat(16), revision: 2, active: [first, second] };
  const sent = [];
  const notify = async (_, __, ___, ____, request) => {
    sent.push(request.inbox.id ?? request.inbox.revision);
    return 204;
  };
  const send = async (event, inbox) => {
    const req = { route, event: hash(event), expires: Date.now() + 60_000, inbox };
    if (!inbox.id) req.badgeOnly = true;
    return handle(db, env, await validate('send', req, trigger, env), { notify });
  };
  const a = { ...snapshot, id: first }, b = { ...snapshot, id: second };
  const read = { ...snapshot, active: [], revision: 4 };
  assert.equal(await send('a', a), 204);
  assert.equal(await send('b', b), 429);
  t.mock.timers.tick(3000);
  assert.equal(await send('b', b), 204);
  assert.equal(await send('b', b), 204);
  assert.equal(await send('read1', { ...snapshot, active: [second], revision: 3 }), 204);
  assert.equal(await send('read2', read), 429);
  t.mock.timers.tick(3000);
  assert.equal(await send('read2', read), 204);
  assert.equal(await send('stale', a), 429);
  assert.deepEqual(sent, [first, second, 3, 4]);
});

test('tickets require a bare hash and authenticate the claim and exact expiry', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  for (const body of [null, [], {}, { claim: [claim] }, { claim: claim.toUpperCase() }, { claim, token }, { claim: 'abc' }]) {
    assert.equal(await issueTicket(env, body), 400);
  }
  const ticket = { token, ...await issueTicket(env, { claim }) };
  assert.match(ticket.signature, /^[a-f0-9]{64}$/);
  assert.equal(ticket.expires, Date.now() + 60_000);
  const check = fields => validate('challenge', { ...ticket, ...fields }, proof, env);
  assert.equal(await check({ expires: ticket.expires + 1 }), undefined);
  assert.equal(await check({ signature: key }), undefined);
  const accepted = await check({});
  t.mock.timers.tick(60_000);
  assert.equal(await check({}), undefined);
  assert.equal(await handle(storage(), env, accepted), 400);
});

test('unbadged legacy alerts retry after a burst without repeating an accepted event', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const { db, route, trigger } = await installation();
  const accepted = [];
  const expires = Date.now() + 60_000;
  const send = async event => handle(db, env, await validate('send', { route, event, expires }, trigger, env), {
    notify: async (_, __, ___, ____, job) => { accepted.push(job.event); return 204; },
  });
  const a = hash('first'), b = hash('second');
  assert.equal(await send(a), 204);
  assert.equal(await send(a), 204);
  assert.equal(await send(b), 429);
  t.mock.timers.tick(3000);
  assert.equal(await send(b), 204);
  assert.equal(await send(b), 204);
  assert.deepEqual(accepted, [a, b]);
});

function firebase(name) {
  return {
    ...env, PEPPER_FCM_EMAIL: name + '@fv-pepper-push.iam.gserviceaccount.com',
    PEPPER_FCM_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type:'pkcs8', format:'pem' }),
  };
}

test('revocation while waiting for Firebase authorization stops the pending alert', async t => {
  const { db, route, trigger, management } = await installation('c'.repeat(22));
  const settings = firebase('test');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.equal(await handle(db, env, await validate('revoke', { route }, management, env)), 204);
      return Response.json({ access_token: 'fixture', expires_in: 3600 });
    }
    return Response.json({});
  });
  const job = await validate('send', { route, event: hash('message'), expires: Date.now() + 60_000 }, trigger, env);
  const result = await handle(db, settings, job);
  assert.deepEqual(calls, ['https://oauth2.googleapis.com/token']);
  assert.equal(result, 410);
});

test('FCM backpressure delays only unaccepted jobs and preserves their original expiry', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const { db, route, trigger } = await installation('d'.repeat(22));
  const settings = firebase('pressure');
  const ttls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'fake', expires_in: 3600 });
    ttls.push(JSON.parse(options.body).message.android.ttl);
    if (ttls.length === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '8' } });
    if (ttls.length === 3) return new Response(null, {
      status: 503, headers: { 'Retry-After': new Date(Date.now() + 5000).toUTCString() },
    });
    return Response.json({});
  });
  const expires = Date.now() + 60_000;
  const send = async event => handle(db, settings, await validate('send', {
    route, event: hash(event), expires, badge: 1,
  }, trigger, env));
  assert.equal(await send('accepted'), 204);
  t.mock.timers.tick(3000);
  assert.equal(await send('pending'), 429);
  assert.equal(await send('accepted'), 204);
  t.mock.timers.tick(7999);
  assert.equal(await send('pending'), 429);
  t.mock.timers.tick(1);
  assert.equal(await send('pending'), 429);
  t.mock.timers.tick(4999);
  assert.equal(await send('pending'), 429);
  t.mock.timers.tick(1);
  assert.equal(await send('pending'), 204);
  assert.equal(await send('pending'), 204);
  assert.deepEqual(ttls, ['60s', '57s', '49s', '44s']);
});

test('FCM quota limits preserve the lease and never block replacement or revocation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const fid = 'e'.repeat(22);
  const { db, route, trigger, management } = await installation(fid);
  const settings = firebase('quota');
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'fake', expires_in: 3600 });
    attempts++;
    if (attempts === 1) return new Response(null, { status: 429 });
    if (attempts === 2 || attempts === 4) return new Response(null, { status: 429, headers: { 'Retry-After': '300' } });
    return Response.json({});
  });
  const send = async credential => handle(db, settings, await validate('send', {
    route, event: hash(String(Date.now())), expires: Date.now() + 60_000,
  }, credential, env));
  const alarm = db.alarm;
  const lease = db.kv.get('active').until;
  assert.equal(await send(trigger), 429);
  t.mock.timers.tick(59_999);
  assert.equal(await send(trigger), 429);
  assert.equal(attempts, 1);
  t.mock.timers.tick(1);
  assert.equal(await send(trigger), 429);
  assert.equal(db.alarm, alarm);
  t.mock.timers.tick(30_000);
  await expire(db);
  assert.equal(db.alarm, lease);
  assert.equal(await send(trigger), 429);
  const replacement = await installation(fid, db);
  assert.equal(await send(trigger), 410);
  assert.equal(await handle(db, env, await validate('revoke', { route }, management, env)), 410);
  assert.equal(await send(replacement.trigger), 204);
  assert.equal(attempts, 3);
  t.mock.timers.tick(3000);
  assert.equal(await send(replacement.trigger), 429);
  assert.equal(await handle(db, env, await validate('revoke', { route }, replacement.management, env)), 204);
  assert.equal(await send(replacement.trigger), 410);
  assert.equal(attempts, 4);
});

test('enroll only the challenged device, separate capabilities and retire stale routes', async () => {
  const ticket = { token, ...await issueTicket(env, { claim }) };
  const { expires } = ticket;
  const db = storage();
  const { kv } = db;
  let challenge;
  const begin = async (_, address, __, nonce) => {
    assert.equal(address, token);
    challenge = nonce;
    return 204;
  };
  const request = (op, data, credential) => validate(op, data, credential, env);
  assert.equal(await request('challenge', ticket, key), undefined);
  assert.equal(await request('challenge', { ...ticket, token: key }, proof), undefined);
  const start = await request('challenge', ticket, proof);
  const { route } = await handle(db, env, start, { notify: begin });
  assert.equal(await handle(db, env, start, { notify: begin }), 429);
  const confirm = async (code, secret) => handle(db, env, await request('confirm', { route, challenge: code }, secret));
  assert.equal(await confirm(challenge, key), 403);
  assert.equal(await confirm(key, proof), 403);
  const { management, trigger } = await confirm(challenge, proof);
  assert.equal(await confirm(challenge, proof), 403);
  assert.equal(await handle(db, env, start, { notify: begin }), 429);
  assert.notEqual(trigger, management);
  const alert = { route, expires, event: '99'.repeat(32) };
  assert.equal(await request('send', { ...alert, body: 'private canary' }, trigger), undefined);
  for (const preview of [null, {}, 'private canary', key, 'A'.repeat(73), 'A'.repeat(70) + 'B', 'A'.repeat(2039)]) {
    assert.equal(await request('send', { ...alert, preview }, trigger), undefined);
  }
  assert.equal(await request('send', { ...alert, preview: 'A'.repeat(72), sender: 'Alice' }, trigger), undefined);
  for (const badge of [null, false, '3', -1, 1.5, 2**31]) {
    assert.equal(await request('send', { ...alert, badge }, trigger), undefined);
  }
  for (const fields of [{ badgeOnly: true }, { badge: 0, badgeOnly: 1 }, { badge: 2, badgeOnly: true, preview: 'A'.repeat(72) }]) {
    assert.equal(await request('send', { ...alert, ...fields }, trigger), undefined);
  }
  const send = await request('send', alert, trigger);
  let count = 0;
  const notify = async (_, address, deadline) => {
    assert.equal(address, token);
    assert.equal(expires, deadline);
    return ++count === 1 ? 503 : 204;
  };
  assert.equal(await handle(db, env, await request('send', alert, management), { notify }), 410);
  assert.equal(await handle(db, env, send, { notify }), 503);
  assert.equal(await handle(db, env, send, { notify }), 204);
  assert.equal(await handle(db, env, send, { notify }), 204);
  assert.equal(count, 2);
  const burst = await request('send', { ...alert, event: 'aa'.repeat(32), badge: 2 }, trigger);
  assert.equal(await handle(db, env, burst, { notify }), 429);
  const clear = await request('send', { ...alert, event: 'bb'.repeat(32), badge: 0, badgeOnly: true }, trigger);
  assert.equal(await handle(db, env, clear, { notify }), 204);
  assert.equal(count, 3);
  assert.equal(await handle(db, env, await request('revoke', { route }, trigger)), 410);
  assert.equal(await handle(db, env, await request('renew', { route }, management)), 204);
  assert.equal(await handle(db, env, await request('revoke', { route }, management)), 204);
  assert.equal(await handle(db, env, send, { notify }), 410);
  kv.put('cooldown', 0);
  await expire(db);
  assert.equal(kv.size, 0);
});

test('unsolicited challenges hide provider errors, exhaust a shared device budget and preserve the owner', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const db = storage();
  let challenge, deliveries = 0;
  const notify = async (_, __, ___, nonce) => {
    challenge = nonce;
    if (++deliveries === 2) throw Error('provider unavailable');
    return deliveries === 1 ? 204 : 410;
  };
  const start = async bearer => {
    const ticket = await issueTicket(env, { claim: hash(token + ':' + bearer) });
    const input = await validate('challenge', { token, ...ticket }, bearer, env);
    return handle(db, env, input, { notify });
  };
  const { route } = await start(proof);
  const confirm = async bearer => handle(db, env, await validate('confirm', { route, challenge }, bearer, env));
  const { management } = await confirm(proof);
  t.mock.timers.tick(90_000);
  for (let i = 0; i < 3; ++i) {
    const other = hash(String(i));
    assert.deepEqual(await start(other), { route });
    t.mock.timers.tick(90_000);
    assert.equal(await confirm(other), 403);
    await expire(db);
  }
  assert.equal(await start(key), 429);
  assert.equal(deliveries, 4);
  assert.equal(await handle(db, env, await validate('renew', { route }, management, env)), 204);
  t.mock.timers.tick(15 * 60_000);
  await expire(db);
  assert.deepEqual(await start(proof), { route });
});

test('APNs request uses a signed provider JWT and a fixed generic payload', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const settings = { PEPPER_APNS_KEY_ID:'ABCDE12345', PEPPER_APNS_KEY:privateKey.export({ format:'pem', type:'pkcs8' }) };
  const result = await deliver(settings, token, Date.now() + 60000, undefined, undefined, async (url, options) => {
    assert.equal(url, 'https://api.push.apple.com/3/device/' + token);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['apns-topic'], 'com.friendlyventures.pepper');
    assert.deepEqual(JSON.parse(options.body), { aps:{alert:'New message', sound:'default'}, body:{kind:'message'} });
    const [header, payload, signature] = options.headers.authorization.slice(7).split('.');
    assert(verify('sha256', Buffer.from(header + '.' + payload), { key:publicKey, dsaEncoding:'ieee-p1363' },
      Buffer.from(signature,'base64url')));
    return Response.json({ reason: 'Unregistered' }, { status:410 });
  });
  assert.equal(result, 410);
});
