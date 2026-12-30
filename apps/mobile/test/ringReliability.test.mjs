import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const clock = t => t.mock.timers.enable({ apis: ['Date'], now: 100000 });
const settle = () => new Promise(resolve => setImmediate(resolve));
const idle = { state: 'idle', active: false, pairing: 'paired' };
const invite = id => ({
  id, peer: 'other', direction: 'incoming', state: 'ringing', signal: null,
  expiresAt: Date.now() + 30000, ringEvent: 'event-' + id,
});

// One foreground controller per paired device. Capture each owner snapshot
// before delaying its reply, independently of OS status and presentation.
function device(t, { status = () => idle, present, reply, decide, release, engine } = {}) {
  const tones = [], reports = [], commands = [];
  let view, revision = 0;
  const page = { version: 1, peers: [], active: null, history: [], missed: 0, seen: 0 };
  const calls = createCalls({
    approved: peer => peer === 'other',
    publish: next => { view = next; },
    failed: assert.fail,
    request: async command => {
      commands.push(command);
      const response = structuredClone(page);
      await reply?.(command, response);
      return response;
    },
    engine: {
      ...engine,
      voiceTone: async (id, cue) => { tones.push([id, cue]); return true; },
      ...(present && {
        incomingCallsSupported: true, ringVideoSupported: true,
        ringStatus: async () => JSON.stringify(await status()),
        ringPresent: async event => { reports.push(event); return present(event); },
        ringAction: assert.fail, ringDecide: decide, ringRelease: release,
      }),
    },
  });
  t.after(() => calls.dispose());
  return {
    tones, reports, commands, page, get view() { return view; },
    async deliver(active) {
      page.active = active;
      page.callsRevision = ++revision;
      calls.wake(revision);
      await settle();
    },
    async advance(seconds = 1) {
      for (let i = 0; i < seconds; i++) {
        t.mock.timers.tick(1000);
        calls.tick();
        await settle();
      }
    },
  };
}

for (const result of ['refused', 'threw', 'silent success']) {
  test(`a paired but idle phone recovers after system presentation reports ${result}`, async t => {
    clock(t);
    let status = idle;
    const mac = device(t);
    const attempts = [];
    const phone = device(t, {
      status: () => status,
      present() {
        attempts.push({ time: Date.now(), syncs: phone.commands.length });
        if (phone.reports.length === 1) {
          if (result === 'threw') throw Error('bridge unavailable');
          return result === 'silent success';
        }
        status = { active: true, state: 'ringing', callId: 'a' };
        return true;
      },
    });
    const a = invite('a');
    await Promise.all([mac.deliver({ ...a, ringEvent: undefined }), phone.deliver(a)]);
    await phone.advance(6);
    assert.deepEqual(phone.reports, ['event-a', 'event-a']);
    assert.ok(attempts[1].syncs > attempts[0].syncs);
    assert.ok(attempts[1].time - attempts[0].time >= 1000);
    await phone.deliver(a);
    assert.deepEqual(mac.tones, [['a', 'incoming']]);
    assert.equal(mac.view.current.id, 'a');
    assert.ok(phone.commands.every(c => c.action === 'sync'));
    assert.equal(phone.view.current, undefined);
    assert.deepEqual(phone.tones, []);
  });
}

test('a sibling answer wins while a failed presentation is still in flight', async t => {
  clock(t);
  const delayed = Promise.withResolvers();
  const phone = device(t, { present: () => delayed.promise });
  await phone.deliver(invite('a'));
  // The losing device receives active:null, even if its OS reply is late.
  await phone.deliver(null);
  delayed.resolve(false);
  await phone.advance(5);
  assert.deepEqual(phone.reports, ['event-a']);
  assert.deepEqual(phone.tones, []);
  assert.equal(phone.view.busy, false);
});

test('an immediate redial waits for the previous system call to close and ignores its late reply', async t => {
  clock(t);
  const first = Promise.withResolvers();
  let status = idle;
  const phone = device(t, {
    status: () => status,
    present(event) {
      if (event === 'event-a') return first.promise;
      status = { active: true, state: 'ringing', callId: 'b' };
      return true;
    },
  });
  await phone.deliver(invite('a'));
  status = { active: true, state: 'ringing', callId: 'a' };
  await phone.deliver(invite('b'));
  await phone.advance();
  assert.deepEqual(phone.reports, ['event-a']);
  status = idle;
  await phone.advance(3);
  first.resolve(false);
  await phone.advance(3);
  assert.deepEqual(phone.reports, ['event-a', 'event-b']);
  assert.deepEqual(phone.tones, []);
});

test('an invitation that expires while checking system status never rings', async t => {
  clock(t);
  const delayed = Promise.withResolvers();
  const phone = device(t, { status: () => delayed.promise, present: () => true });
  await phone.deliver({ ...invite('a'), expiresAt: Date.now() + 500 });
  await phone.advance();
  delayed.resolve(idle);
  await phone.advance(2);
  assert.deepEqual(phone.reports, []);
  assert.deepEqual(phone.tones, []);
  assert.equal(phone.view.busy, false);
});

test('lost pairing or disabled alerts use the ordinary foreground invitation exactly once', async t => {
  clock(t);
  for (const status of [{ ...idle, pairing: undefined }, { ...idle, available: false }]) {
    const phone = device(t, { status: () => status, present: () => false });
    const a = invite('a');
    await phone.deliver(a);
    await phone.deliver(a);
    assert.equal(phone.view.current.phase, 'incoming');
    await phone.deliver(null);
    assert.deepEqual(phone.tones, [['a', 'incoming'], ['a', 'stop']]);
    assert.deepEqual(phone.reports, []);
  }
});

test('removing the system event during registration rotation retires its pending callback', async t => {
  clock(t);
  const pending = Promise.withResolvers();
  const phone = device(t, { present: () => pending.promise });
  const a = invite('a');
  await phone.deliver(a);
  await phone.deliver({ ...a, ringEvent: undefined });
  pending.resolve(false);
  await phone.advance(4);
  assert.equal(phone.view.current.phase, 'incoming');
  assert.deepEqual(phone.reports, ['event-a']);
  assert.deepEqual(phone.tones, [['a', 'incoming']]);
});

test('a superseded owner reply never starts the canceled ring ahead of a stop or a redial', async t => {
  clock(t);
  for (const next of [null, invite('b')]) {
    const held = Promise.withResolvers();
    const reply = (_, page) => page.active?.id === 'a' ? held.promise : undefined;
    const phone = device(t, { reply, present: () => true });
    const mac = device(t, { reply });
    await Promise.all([mac.deliver(invite('a')), phone.deliver(invite('a'))]);
    await Promise.all([mac.deliver(next), phone.deliver(next)]);
    held.resolve();
    await settle();
    assert.deepEqual(phone.reports, next ? ['event-b'] : []);
    assert.deepEqual(mac.tones, next ? [['b', 'incoming']] : []);
  }
});

test('only a matching native release with fresh owner approval may restore foreground ringing', async t => {
  clock(t);
  for (const stillRinging of [true, false]) {
    let status = idle;
    const phone = device(t, {
      status: () => status,
      present(event) { status = { ...idle, fallbackEvent: event }; return false; },
    });
    await phone.deliver(invite('a'));
    if (!stillRinging) phone.page.active = null;
    await phone.advance(5);
    assert.deepEqual(phone.tones, stillRinging ? [['a', 'incoming']] : []);
    assert.equal(phone.view.current?.id, stillRinging ? 'a' : undefined);
    assert.deepEqual(phone.reports, ['event-a']);
  }
});

test('a stale release from a previous call does not displace the new native owner', async t => {
  clock(t);
  let status = { ...idle, fallbackEvent: 'event-a' };
  const phone = device(t, {
    status: () => status,
    present() { status = { active: true, state: 'ringing', callId: 'b' }; return true; },
  });
  await phone.deliver(invite('b'));
  await phone.advance(5);
  assert.deepEqual(phone.reports, ['event-b']);
  assert.deepEqual(phone.tones, []);
  assert.equal(phone.view.current, undefined);
});

test('repeated refusal stays bounded and never overrides an OS decision with an in-app ring', async t => {
  clock(t);
  const phone = device(t, { present: () => false });
  const a = invite('a');
  await phone.deliver(a);
  await phone.advance(10);
  await phone.deliver(a);
  await phone.advance(10);
  assert.deepEqual(phone.reports, ['event-a', 'event-a', 'event-a']);
  assert.deepEqual(phone.tones, []);
  assert.equal(phone.view.current, undefined);
});

test('an active native ring wins even if an earlier presentation callback returns false', async t => {
  clock(t);
  const pending = Promise.withResolvers();
  let status = idle;
  const phone = device(t, { status: () => status, present: () => pending.promise });
  await phone.deliver(invite('a'));
  status = { active: true, callId: 'a', state: 'ringing' };
  pending.resolve(false);
  await phone.advance(5);
  assert.deepEqual(phone.reports, ['event-a']);
  assert.equal(phone.view.current, undefined);
  assert.deepEqual(phone.tones, []);
});

test('unlock mirrors only the confirmed Android alert and keeps decisions with its native owner', async t => {
  clock(t);
  for (const answer of [true, false]) {
    const decisions = [];
    const status = { active: true, callId: 'a', state: 'ringing', ringingEvent: 'event-old' };
    const phone = device(t, { status: () => status, present: assert.fail,
      decide: async (...args) => { decisions.push(args); return true; } });
    const a = invite('a');
    await phone.deliver(a);
    assert.equal(phone.view.current, undefined);
    status.ringingEvent = a.ringEvent;
    await phone.advance();
    assert.equal(phone.view.current?.phase, 'incoming');
    // A policy change or loss of our notification withdraws the mirror.
    status.ringingEvent = undefined;
    await phone.advance();
    assert.equal(phone.view.current, undefined);
    status.ringingEvent = a.ringEvent;
    await phone.deliver(a);
    await phone.deliver(a);
    const shown = phone.view;
    shown.presented('a');
    if (answer) shown.answer('a', 'voice');
    else shown.end('a');
    shown.end('a');
    await settle();
    await phone.deliver(null);
    shown.answer('a', 'voice');
    shown.end('a');
    assert.deepEqual(decisions, [['a', a.ringEvent, answer]]);
    assert.ok(phone.commands.every(c => c.action === 'sync'));
    assert.deepEqual(phone.tones, []);
    assert.equal(phone.view.busy, false);
  }
});

test('a stalled unposted Android resolver needs fresh owner confirmation after durable withdrawal', async t => {
  clock(t);
  for (const canceled of [false, true]) {
    const a = invite('a');
    const releases = [];
    let status = { active: true, state: 'resolving', resolvingEvent: 'event-old' };
    const phone = device(t, {
      present: assert.fail, status: () => status,
      release: async (event, expires) => {
        releases.push([event, expires]);
        status = { ...idle, fallbackEvent: event };
        if (canceled) phone.page.active = null;
        return true;
      },
    });
    await phone.deliver(a);
    assert.deepEqual(releases, []);
    status.resolvingEvent = a.ringEvent;
    await phone.deliver(a);
    await phone.advance();
    assert.deepEqual(releases, [[a.ringEvent, a.expiresAt]]);
    assert.deepEqual(phone.tones, canceled ? [] : [['a', 'incoming']]);
    assert.equal(phone.view.current?.id, canceled ? undefined : 'a');
  }
});

test('a deferred video alert transfers to the phone once and never repeats a retired event', async t => {
  clock(t);
  let status = idle;
  const phone = device(t, { present: () => true, status: () => status });
  const offer = { ...invite('a'), mode: 'video' };
  phone.page.callsRingVideo = 1;
  await phone.deliver({ ...offer, ringEvent: undefined });
  assert.equal(phone.view.current.kind, 'video');
  await phone.deliver(offer);
  assert.deepEqual(phone.reports, ['event-a']);
  assert.ok(!phone.view.current);
  status = { ...idle, fallbackEvent: offer.ringEvent };
  await phone.deliver(offer);
  assert.equal(phone.view.current.phase, 'incoming');
  await phone.deliver(offer);
  assert.equal(phone.view.current.phase, 'incoming');
  assert.deepEqual(phone.reports, ['event-a']);
});

for (const result of ['native won', 'native won and rejected accept', 'foreground won but lost reply']) {
  test(`a video answer keeps the winning audio owner when ${result}`, async t => {
    clock(t);
    const native = result !== 'foreground won but lost reply';
    const response = Promise.withResolvers();
    const media = [];
    const phone = device(t, {
      present: assert.fail,
      status: () => native ? { active: true, state: 'connected', callId: 'a', muted: false } : idle,
      engine: {
        voicePermission: async () => true,
        voiceOpen: async () => { media.push('open'); return 'local'; },
        voiceConnect: async () => { media.push('connect'); return true; },
        voiceMute: async () => true,
        voiceClose: async () => { media.push('close'); },
      },
      reply: async (command, page) => {
        if (command.action === 'accept') Object.assign(page, await response.promise);
      },
    });
    const offer = { ...invite('a'), mode: 'video', ringEvent: undefined };
    phone.page.callsRingVideo = 1;
    phone.page.ringRegistered = true;
    await phone.deliver(offer);
    phone.view.answer('a', 'voice');
    await settle();
    assert.equal(phone.commands.at(-1).action, 'accept');
    // The phone wake races the foreground Accept. Only the native winner
    // retains its scoped event in the authoritative connected snapshot.
    phone.page.active = { ...offer, state: 'connected', answeredAt: Date.now(),
      ringEvent: native ? 'event-a' : undefined, signal: { generation: 1, data: 'remote' } };
    if (result === 'native won') response.resolve(structuredClone(phone.page));
    else response.reject(Error('accept response unavailable'));
    await settle();
    const actions = phone.commands.map(c => c.action).filter(action => action !== 'sync');
    assert.deepEqual(actions, native ? ['accept'] : ['accept', 'signal']);
    assert.deepEqual(media, native ? [] : ['open', 'connect']);
    assert.equal(phone.view.current?.phase, 'active');
    assert.equal(phone.view.current.kind, 'voice');
  });
}
