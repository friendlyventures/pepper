import assert from 'node:assert/strict';
import test from 'node:test';
import { issueTicket, handle, validate, expire } from './gateway.js';
import { hash, random } from './route.js';

async function device(t, platform = 'android') {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const env = { PEPPER_CALL_RINGS: '1', PEPPER_ROUTE_KEY: random() };
  const rows = new Map();
  const kv = {
    get: k => structuredClone(rows.get(k)),
    delete: k => rows.delete(k),
    put: (k, v) => rows.set(k, structuredClone(v)),
  };
  const storage = { kv, async setAlarm() {} };
  const sent = [];
  const notify = async (_, target, packet) => { sent.push({ target, ...packet }); return 204; };
  async function post(action, body, bearer, notifyCall = notify) {
    const request = await validate(action, body, bearer, env);
    return request ? handle(storage, env, request, { notifyCall }) : 400;
  }
  const proof = random();
  const android = platform === 'android';
  const token = android ? 'd' + random().slice(0, 21) : random();
  const claim = await hash((android ? 'android:' : '') + token + ':' + proof);
  const ticket = await issueTicket(env, { claim });
  const req = android ? await validate('challenge-android', { fid: token, ...ticket }, proof, env)
    : await validate('challenge', { token, ...ticket }, proof, env);
  let challenge;
  const { route } = await handle(storage, env, req, { notify: async (_, __, ___, code) => { challenge = code; } });
  assert.equal(await post('call-enroll', { route }, proof), 410);
  const { management, trigger } = await post('confirm', { route, challenge }, proof);
  const enroll = () => post('call-enroll', { route }, management);
  const event = ({ callRoute }) => ({
    route, callRoute, event: crypto.randomUUID(), action: 'ring', expires: Date.now() + 30_000,
  });
  return { route, token, management, trigger, kv, storage, enroll, event, sent, post, env };
}

test('route scope, strict envelope, independent renewal, revocation and lease cap', async t => {
  const { post, route, trigger, management, env, enroll, event, sent } = await device(t);
  const call = await enroll();
  const body = event(call);
  const grant = { route, callRoute: call.callRoute };
  assert.notEqual(call.callRoute, route);
  assert.notEqual(call.trigger, trigger);
  assert.equal(await validate('call-enroll', { route }, management, {}), undefined);
  for (const extra of [
    { token: random() }, { title: 'Private' }, { event: random() }, { action: 'anything' },
    { event: '11111111-1111-1111-a111-111111111111' }, { expires: body.expires + 5001 },
    { event: 'A' + body.event.slice(1) }, { expires: String(body.expires) },
  ]) assert.equal(await validate('call-send', { ...body, ...extra }, call.trigger, env), undefined);
  assert.equal(await post('call-send', body, management), 410);
  assert.equal(await post('call-send', { ...body, callRoute: random() }, call.trigger), 410);
  assert.equal(await post('send', { route, expires: body.expires, event: random() }, call.trigger), 410);
  assert.equal(await post('call-renew', grant, trigger), 410);
  t.mock.timers.tick(30_000);
  assert.equal(await post('call-send', body, call.trigger), 204);
  assert.deepEqual(sent, []);
  assert.deepEqual(await post('call-renew', grant, management), { expires: call.expires + 5000 });
  assert.equal(await post('renew', { route }, management), 204);
  assert.deepEqual(await post('call-renew', grant, management), { expires: call.expires + 30_000 });
  assert.equal(await post('revoke', { route }, management), 204);
  assert.equal(await post('call-send', event(call), call.trigger), 410);
});

test('a fast home can retry the same deadline, but a stop wins even during skew', async t => {
  const { post, enroll, event, sent } = await device(t);
  const call = await enroll();
  assert.ok(call.expires <= Date.now() - 5000 + 30 * 86400_000);
  const first = { ...event(call), expires: Date.now() + 30_250 };
  const next = { ...first, event: crypto.randomUUID() };
  assert.equal(await post('call-send', first, call.trigger), 503);
  assert.equal(await post('call-send', { ...first, action: 'stop' }, call.trigger), 204);
  assert.equal(await post('call-send', next, call.trigger), 503);
  assert.deepEqual(sent, []);
  t.mock.timers.tick(250);
  for (const packet of [first, next, next]) assert.equal(await post('call-send', packet, call.trigger), 204);
  assert.deepEqual(sent.map(({ event, expires }) => [event, expires]), [[next.event, next.expires]]);
});

test('late ring, reordered stop and rotation cannot resurrect a call', async t => {
  const { post, enroll, event, sent, route, management } = await device(t);
  const call = await enroll();
  const old = event(call);
  assert.equal(await post('call-send', { ...old, action: 'stop' }, call.trigger), 204);
  assert.equal(await post('call-send', old, call.trigger), 204);
  assert.equal(await post('call-send', { ...old, expires: old.expires - 1 }, call.trigger), 400);
  assert.deepEqual(sent, []);
  const ring = event(call);
  const start = Promise.withResolvers(), finish = Promise.withResolvers();
  const pending = post('call-send', ring, call.trigger, async () => {
    start.resolve();
    return finish.promise;
  });
  await start.promise;
  assert.equal(await post('call-send', ring, call.trigger), 503);
  const stop = { ...ring, action: 'stop' };
  assert.equal(await post('call-send', stop, call.trigger), 204);
  assert.equal(await post('call-send', stop, call.trigger), 204);
  assert.deepEqual(sent.map(m => m.action), ['stop']);
  const next = await enroll();
  finish.resolve(410);
  assert.equal(await pending, 410);
  assert.equal(await post('call-send', event(call), call.trigger), 410);
  assert.equal(await post('call-revoke', { route, callRoute: call.callRoute }, management), 410);
  assert.equal(await post('call-send', event(next), next.trigger), 204);
  assert.deepEqual(sent.map(m => m.action), ['stop', 'ring']);
});

test('Apple requires a fresh ordinary nonce and an independently pinned pair', async t => {
  const { env, post, route, management, sent, token, kv, event } = await device(t, 'ios');
  const voip = random();
  const pin = await hash('pepper/call-pair/1:' + route + ':' + voip);
  assert.equal(await post('call-bind', { route }, management), 410);
  env.PEPPER_CALL_VOIP_PAIRS = pin;
  async function bind(candidate = voip) {
    assert.equal(await post('call-bind', { route }, management), 204);
    const { target, callChallenge } = sent.pop();
    assert.equal(target, token);
    const proof = await hash('pepper/call-bind/1:' + route + ':' + callChallenge + ':' + candidate);
    return () => post('call-enroll', { route, voip: candidate, proof }, management);
  }
  const arbitrary = await bind(random());
  assert.equal(await arbitrary(), 403);
  assert.equal(await arbitrary(), 403);
  const delayed = await bind();
  t.mock.timers.tick(60_000);
  assert.equal(await delayed(), 403);
  const aborted = await bind();
  assert.equal(await post('call-unbind', { route }, management), 204);
  assert.equal(await aborted(), 403);
  assert.equal(await post('call-bind', { route }, management), 429);
  t.mock.timers.tick(900_000);
  const enroll = await bind();
  const call = await enroll();
  assert.ok(call.trigger);
  assert.equal(await enroll(), 403);
  assert.ok(!JSON.stringify(kv.get('active')).includes(voip));
  delete env.PEPPER_CALL_VOIP_PAIRS;
  assert.equal(await post('call-send', event(call), call.trigger), 410);
  assert.deepEqual(sent, []);
});

test('provider retries and new calls have independent bounded budgets', async t => {
  const { post, enroll, event } = await device(t);
  const call = await enroll();
  const ring = event(call);
  const fail = async () => 503;
  for (let i=0; i<3; i++) assert.equal(await post('call-send', ring, call.trigger, fail), 503);
  assert.equal(await post('call-send', ring, call.trigger), 429);
  for (let i=0; i<9; i++) assert.equal(await post('call-send', event(call), call.trigger), 204);
  assert.equal(await post('call-send', event(call), call.trigger), 429);
  assert.equal(await post('call-send', { ...ring, action: 'stop' }, call.trigger), 204);
  t.mock.timers.tick(60_001);
  assert.equal(await post('call-send', event(call), call.trigger), 204);
});

test('expired call secrets and stop tombstones leave a renewed message installation intact', async t => {
  const { post, route, management, kv, storage, enroll, event } = await device(t);
  const call = await enroll();
  const stop = { ...event(call), action: 'stop' };
  assert.equal(await post('call-send', stop, call.trigger), 204);
  t.mock.timers.tick(90_000);
  await expire(storage);
  assert.deepEqual(kv.get('active').callEvents, []);
  assert.equal(await post('renew', { route }, management), 204);
  t.mock.timers.tick(call.expires - Date.now());
  await expire(storage);
  assert.equal(kv.get('active').call, undefined);
  assert.equal(await post('call-send', event(call), call.trigger), 410);
  assert.equal(await post('renew', { route }, management), 204);
});
