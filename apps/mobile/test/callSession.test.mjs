import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls, hasVoiceEngine } from '../callSession.ts';
import { callable } from '../calling.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const invite = { id: 'call', peer: 'other', direction: 'incoming', state: 'ringing', signal: null };
function device(options = {}) {
  const requests = [], media = [], failures = [];
  let view, revision = 0, approved = true, alive = true;
  const page = { version: 1, peers: ['other'], active: options.active ?? null, history: [], missed: 0, seen: 0 };
  const engine = {
    voiceHome: options.control,
    voicePermission: async () => { media.push('permission'); return options.permission ?? true; },
    voiceOpen: async () => { media.push('open'); return 'local'; },
    voiceConnect: async (id, remote) => { media.push(remote); return true; },
    voiceClose: async () => { media.push('close'); },
    voiceMute: async (id, value) => { media.push(['mute', value]); return true; },
    voiceAlive: async () => alive,
  };
  const calls = createCalls({
    approved: peer => approved && peer === 'other', uuid: () => 'call', prepareAudio: options.prepare,
    homes: options.control && (() => ({
      route: async report => { report?.(options.direct()); return 'peerHome'; },
      stop() {},
    })),
    ownerURL: options.ownerURL, observation: options.observation,
    acknowledgePrivacy: options.acknowledgePrivacy,
    publish: actions => { view = actions; }, failed: error => failures.push(error), engine,
    request: async command => {
      requests.push(command);
      if (command.action === 'signal' && command.generation > 1) await options.post?.();
      switch (command.action) {
        case 'invite': page.active = { ...invite, direction: 'outgoing' }; break;
        case 'accept': page.active = { ...invite, state: 'connected' }; break;
        case 'cancel': case 'decline': case 'end': page.active = null; break;
        case 'seen': page.missed = 0; page.seen = command.through; break;
      }
      return structuredClone(page);
    },
  });
  return {
    page, media, requests, failures, calls, engine, get view() { return view; },
    wake: () => { calls.wake(++revision); return settle(); },
    revoke() { approved = false; calls.tick(); },
    tick(healthy) { alive = healthy; calls.tick(); return settle(); },
  };
}

test('older runtimes and voice-only peers never offer or dispatch camera calls', async () => {
  const d = device();
  await d.wake();
  assert.equal(hasVoiceEngine({ ...d.engine, voiceMute: undefined }), false);
  assert.equal(hasVoiceEngine({ ...d.engine, voiceSupported: false }), false);
  const peer = { id: 'other' };
  const ctx = { account: { id: 'me' }, contacts: [peer], calls: { ...d.view, video: true } };
  assert.equal(callable(ctx, peer, 'voice'), true);
  assert.equal(callable(ctx, peer, 'video'), false);
  d.view.start('other', 'video');
  d.view.start('unsupported', 'voice');
  assert.deepEqual(d.media, []);
  assert.equal(d.requests.length, 1);
});

test('ringing, a lost answer race, or a stale connected snapshot cannot start capture', async () => {
  const grant = Promise.withResolvers();
  const d = device({ active: invite, permission: grant.promise });
  await d.wake();
  assert.equal(d.view.current.phase, 'incoming');
  assert.deepEqual(d.media, []);
  d.view.answer('call', 'voice');
  d.page.active = null;
  await d.wake();
  grant.resolve(true);
  await settle();
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.requests.map(r => r.action), ['sync', 'sync']);
  d.page.active = { ...invite, state: 'connected', signal: { generation: 1, data: 'remote' } };
  await d.wake();
  assert.deepEqual(d.media, ['permission']);
});

test('explicit answer, live mute, recovery, revocation and old callbacks are scoped to one call', async () => {
  const d = device({ active: invite });
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  assert.deepEqual(d.requests.map(r => r.action), ['sync', 'accept', 'signal']);
  assert.deepEqual(d.media, ['permission', 'open']);
  d.page.active.signal = { generation: 1, data: 'remote' };
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  const old = d.view;
  old.mute('call', true);
  await settle();
  assert.equal(d.view.current.muted, true);
  await d.tick(false);
  assert.equal(d.view.current.phase, 'reconnecting');
  await d.tick(true);
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.muted, true);
  d.revoke();
  await settle();
  old.answer('call', 'voice');
  old.start('other', 'voice');
  assert.deepEqual(d.media, ['permission', 'open', 'remote', ['mute', false], ['mute', true], 'close']);
  assert.equal(d.view.current, undefined);
});

test('retry preserves the active call and mute, only dialing an acknowledged matching generation', async () => {
  for (const caller of [true, false]) {
    const ops = [];
    const send = Promise.withResolvers();
    let state = 'up';
    const d = device({
      active: caller ? undefined : invite, direct: () => state, post: () => send.promise,
      control: async (_, json) => {
        const op = JSON.parse(json);
        ops.push(op);
        return JSON.stringify(op.op === 'directPrepare' ? { id: 'fresh', ips: [] } : { ok: true });
      },
    });
    d.page.callsHome = 1;
    await d.wake();
    if (caller) d.view.start('other', 'voice');
    else d.view.answer('call', 'voice');
    await settle();
    d.view.mute('call', true);
    d.page.active.state = 'connected';
    d.page.active.signal = { generation: 1, data: 'original' };
    await d.wake();
    assert.equal(d.view.current.route, 'peerHome');
    state = 'lost';
    await d.tick(true);
    assert.equal(ops.length, caller ? 1 : 0);
    d.page.active.signal = { generation: 2, data: JSON.stringify({ id: 'replacement', ips: [] }) };
    if (!caller) await d.wake();
    await d.tick(true);
    assert.deepEqual(ops, [{ op: 'directPrepare', generation: 2 }]);
    assert.equal(d.requests.at(-1).generation, 2);
    send.resolve();
    await settle();
    await d.tick(true);
    await d.tick(true);
    assert.equal(ops.length, 2);
    assert.deepEqual(ops[1], { op: 'directAllow', generation: 2, remote: { id: 'replacement', ips: [] } });
    assert.equal(d.view.current.muted, true);
    assert.deepEqual(d.media, ['permission', 'open', 'original']);
    d.calls.dispose();
  }
});

test('an unanswered fresh offer is revoked without ending a healthy private route', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const ops = [];
  const d = device({
    direct: () => ops.length === 1 ? 'pending' : 'lost',
    control: async (_, command) => {
      ops.push(JSON.parse(command).op);
      return '{"id":"new","ips":[]}';
    },
  });
  d.page.callsHome = 1;
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  d.page.active.state = 'connected';
  d.page.active.signal = { generation: 1, data: 'original' };
  await d.wake();
  t.mock.timers.tick(8100);
  await d.tick(true);
  assert.deepEqual(ops, ['directPrepare', 'directRevoke']);
  t.mock.timers.tick(2000);
  await d.tick(true);
  assert.equal(d.requests.at(-1).generation, 3);
  assert.equal(d.view.current.route, 'peerHome');
  assert.equal(d.view.current.phase, 'active');
  d.calls.dispose();
});

test('a cancelled audio handoff cannot revive a call or start the microphone', async () => {
  const release = Promise.withResolvers();
  const d = device({ active: invite, prepare: () => release.promise });
  await d.wake();
  assert.equal(d.view.audioClaimed, false);
  d.view.answer('call', 'voice');
  await settle();
  assert.equal(d.view.audioClaimed, true);
  d.view.end('call');
  release.resolve();
  await settle();
  assert.equal(d.view.audioClaimed, false);
  assert.deepEqual(d.requests.map(r => r.action), ['sync', 'decline']);
  assert.deepEqual(d.media, ['permission']);
});

test('ringing mute survives a late offer and signaling recovery', async () => {
  const d = device();
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  d.view.mute('call', true);
  d.page.active.state = 'connected';
  d.page.active.signal = { generation: 1, data: 'answer' };
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.muted, true);
  assert.deepEqual(d.media, ['permission', 'open', 'answer']);
  await d.tick(false);
  await d.tick(true);
  assert.equal(d.view.current.muted, true);
  d.calls.dispose();
});

test('invite and hangup wait for consent, then call history advances only the calls cursor', async () => {
  const d = device();
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  assert.equal(d.view.current.phase, 'ringing');
  assert.deepEqual(d.media, ['permission']);
  d.view.end('call');
  await settle();
  assert.equal(d.requests.at(-1).action, 'cancel');
  d.page.history = [{ seq: 17, id: 'prior', peer: 'other', direction: 'incoming', startedAt: 100, answeredAt: null, endedAt: 200, outcome: 'missed' }];
  d.page.missed = 1;
  await d.wake();
  assert.equal(d.view.missed, 1);
  d.view.openHistory();
  await settle();
  assert.deepEqual(d.requests.at(-1), { action: 'seen', through: 17 });
  assert.equal(d.view.missed, 0);
  assert.equal(d.view.history[0].durationMs, 0);
  const old = d.view;
  d.calls.dispose();
  old.start('other', 'voice');
  assert.equal(d.view, undefined);
  assert.deepEqual(d.media, ['permission']);
});

test('Android permission resumes only after confirming the same still-ringing call', async () => {
  for (const valid of [false, true]) {
    const grant = Promise.withResolvers();
    const d = device({ active: invite, permission: grant.promise });
    await d.wake();
    d.view.answer('call', 'voice');
    assert.equal(d.calls.pauseForPermission(), true);
    grant.resolve(true);
    await d.tick(true);
    assert.deepEqual(d.media, ['permission']);
    if (!valid) d.page.active = null;
    await d.wake();
    assert.deepEqual(d.requests.map(r => r.action), valid
      ? ['sync', 'sync', 'accept', 'signal'] : ['sync', 'sync']);
    assert.equal(d.calls.pauseForPermission(), false);
    d.calls.dispose();
  }
});

test('losing the last route gives thirty seconds from the first loss report', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = device({ active: invite });
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  d.page.active.signal = { generation: 1, data: 'remote' };
  await d.wake();
  t.mock.timers.tick(2000);
  await d.tick(false);
  t.mock.timers.tick(29999);
  await d.tick(false);
  assert.equal(d.view.current.phase, 'reconnecting');
  assert.equal(d.media.includes('close'), false);
  t.mock.timers.tick(1);
  await d.tick(false);
  assert.equal(d.view.current, undefined);
  assert.equal(d.media.at(-1), 'close');
  assert.equal(d.requests.at(-1).action, 'end');
});

test('unchanged mailbox wakes skip calls and an empty heartbeat preserves visible history', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = device();
  const row = { seq: 17, id: 'prior', peer: 'other', direction: 'incoming', startedAt: 100, answeredAt: null, endedAt: 200, outcome: 'missed' };
  d.page.history = [row];
  await d.wake();
  const previous = d.view;
  d.page.history = [];
  for (let i = 0; i < 100; i++) d.calls.wake(1);
  await settle();
  assert.equal(d.requests.length, 1);
  t.mock.timers.tick(15000);
  await d.tick(true);
  assert.deepEqual(d.requests.at(-1), { action: 'sync', after: 17 });
  assert.equal(d.view, previous);
  d.page.history = [{ ...row, seq: 18, id: 'next' }];
  await d.wake();
  assert.deepEqual(d.view.history.map(r => r.id), ['next', 'prior']);
  d.calls.dispose();
});

test('only an accepted call can probe its own account and signal a verified same-socket result', async () => {
  const owner = 'a'.repeat(64), endpoint = 'b'.repeat(64);
  const local = JSON.stringify({ id: endpoint, ips: ['192.0.2.1:9000'] });
  const observed = JSON.stringify({ id: endpoint, ips: ['192.0.2.2:9000'] });
  for (const outcome of ['ok', 'old', 'wrong-owner', 'wrong-device', 'cancel']) {
    const log = [];
    const d = device({
      active: invite, ownerURL: 'iroh://' + owner,
      observation: async ({ action, id, generation, endpoint: sender }) => {
        log.push(action);
        assert.deepEqual([id, generation, sender], ['call', 1, endpoint]);
        if (action === 'observe') return {
          version: 1, owner: outcome === 'wrong-owner' ? endpoint : owner,
          addresses: ['192.0.2.3:4433'], ttlMs: 5000,
        };
        return { version: 1, owner, endpoint: outcome === 'wrong-device' ? owner : endpoint, address: '192.0.2.2:9000' };
      },
    });
    Object.assign(d.engine, {
      voiceOpen: async () => local,
      voiceProbe: async (_, paired, home) => {
        log.push('probe');
        assert.equal(paired, owner);
        assert.equal(JSON.parse(home).id, owner);
        if (outcome === 'cancel') d.view.end('call');
        return true;
      },
      voiceConfirm: async (_, paired, report) => {
        log.push('confirm');
        assert.equal(paired, owner);
        assert.equal(report, observed);
        return observed;
      },
      voiceConnectObserved: async () => { log.push('connect'); return true; },
    });
    if (outcome !== 'old') d.page.callsObservation = 1;
    await d.wake();
    assert.deepEqual(log, []);
    d.view.answer('call', 'voice');
    await settle();
    const signal = d.requests.find(c => c.action === 'signal');
    if (outcome === 'cancel') assert.equal(signal, undefined);
    else {
      assert.equal(signal.data, outcome === 'ok' ? observed : local);
      d.page.active.signal = { generation: 1, data: 'peer' };
      await d.wake();
    }
    assert.deepEqual(log, {
      ok: ['observe', 'probe', 'observation', 'confirm', 'connect'],
      old: [], 'wrong-owner': ['observe'], 'wrong-device': ['observe', 'probe', 'observation'],
      cancel: ['observe', 'probe'],
    }[outcome]);
    d.calls.dispose();
  }
});

test('first-call disclosure blocks microphone and dialing until an explicit, current choice', async () => {
  let accepted = 0;
  const d = device({ acknowledgePrivacy: () => { accepted++; } });
  await d.wake();
  d.view.start('other', 'voice');
  const sheet = d.view.privacy;
  sheet.cancel();
  sheet.continue();
  assert.equal(d.view.privacy, undefined);
  assert.equal(accepted, 0);
  assert.deepEqual(d.media, []);
  d.view.start('other', 'voice');
  d.view.privacy.continue();
  await settle();
  assert.equal(accepted, 1);
  assert.deepEqual(d.media, ['permission']);
  d.view.end('call');
  await settle();
  d.view.start('other', 'voice');
  assert.equal(d.view.privacy, undefined);
  assert.deepEqual(d.media, ['permission', 'permission']);
  d.calls.dispose();
});

test('a dismissed or expired incoming disclosure never answers the call', async () => {
  let accepted = false;
  const d = device({ active: invite, acknowledgePrivacy: () => { accepted = true; } });
  await d.wake();
  d.view.answer('call', 'voice');
  d.view.privacy.cancel();
  assert.equal(d.view.current.phase, 'incoming');
  d.view.answer('call', 'voice');
  const sheet = d.view.privacy;
  d.page.active = null;
  await d.wake();
  sheet.continue();
  assert.equal(d.view.privacy, undefined);
  assert.equal(accepted, false);
  assert.deepEqual(d.media, []);
  assert.deepEqual(d.requests.map(r => r.action), ['sync', 'sync']);
});
