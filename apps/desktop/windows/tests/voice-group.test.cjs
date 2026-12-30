const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { createVoice } = require('../electron/voice.cjs');
const { groupProbe } = require('../electron/voice-group.cjs');

const id = 'fc8a559a-4002-4898-af45-2ef3550092e5';
const group = 'group:test:trip';
const [self, bob, cam] = ['a', 'b', 'c'].map(s => s.repeat(64));
const edge = '66e7fc09-dcac-40e4-a91d-0cdd2ceca00d';
const third = 'e84ab0ec-3660-4022-a3e4-08146f3c092a';
const first = { id: edge, peer: bob, role: 'caller', ready: false, signal: {generation: 1, data: 'remote'} };
const room = { id, group, state: 'joining', members: [], joining: [self, bob], edges: [first] };
const pair = { ...room, state: 'connected', members: [self, bob], joining: [], edges: [{...first, ready: true}] };

function fixture(t, enabled = true, audio = {}) {
  const state = { focused: true, allowed: true, commands: [], live: [], activation: {isActive: true} };
  const launch = (_, args) => {
    assert.deepEqual(args, ['--voice']);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill() { state.killed = true; },
    });
    child.stdin.on('data', line => {
      const {op, json, sequence, index} = JSON.parse(line);
      if (['route', 'outputs', 'select'].includes(op)) {
        state.commands.push({op, index});
        const answer = value => child.stdout.write(JSON.stringify(value) + '\n');
        if (op === 'route') state.route = answer;
        else if (op === 'outputs') answer({names: ['Headphones'], selected: 0});
        else answer(true);
        return;
      }
      if (op === 'groupOpen') return void child.stdout.write('true\n');
      assert.equal(op, 'group');
      const command = JSON.parse(json);
      state.commands.push(command);
      const reply = () => child.stdout.write(JSON.stringify({sequence, result:
        command.op === 'offer' ? 'local' : 'ok'}) + '\n');
      if (command.edge === state.hold && command.op === 'connect') state.resume = reply;
      else reply();
    });
    return child;
  };
  state.power = [];
  const main = createVoice('helper', () => state.allowed, () => state.focused,
    live => state.live.push(live), launch, { ready: async () => true, ...audio }, undefined, enabled, {
      start(type) { state.power.push(type); return 0; },
      stop(token) { state.power.push(token); },
    });
  t.after(main.reset);
  const ipcRenderer = {
    on() {},
    sendSync: () => enabled ? {mode: 'visual', group: true} : 'audio',
    invoke: (_, ...args) => main.call(...args),
  };
  const module = {};
  runInNewContext(readFileSync(require.resolve('../electron/runtime-preload.cjs'), 'utf8'), {
    module, require: () => ({ipcRenderer}), process: {platform: 'win32'}, navigator: {userActivation: state.activation},
  });
  const voice = module.exports.voice;
  function page(op, active, extra = {}, endpoint = self) {
    main.accountReply(endpoint, {action:'group', op, id, group, ...extra},
      JSON.stringify({status:200, body:{version:1, active}}), performance.now());
  }
  async function join() {
    assert.ok(await voice.voicePermission());
    assert.ok(await voice.groupOpen(id));
    page('join', room);
    page('sync', room);
    assert.ok(await voice.groupLease(id, 45000));
  }
  return Object.assign(state, {main, voice, page, join});
}

test('group support needs a matching helper, user gesture and fresh foreground grant', async t => {
  assert.equal(await groupProbe('stub', (_, args, options, done) => {
    assert.deepEqual(args, ['--group-voice-version']);
    done(null, 'pepper-voice/1');
    return {};
  }), false);
  assert.equal(fixture(t, false).voice.groupOpen, undefined);
  const f = fixture(t);
  const v = f.voice;
  f.activation.isActive = false;
  assert.equal(await v.voicePermission(), false);
  assert.equal(await v.groupOpen(id), false);
  f.activation.isActive = true;
  await v.voicePermission();
  f.focused = false;
  assert.equal(await v.groupOpen(id), false);
  f.focused = true;
  assert.equal(await v.groupOpen(id), false);
  await v.voicePermission();
  assert.ok(await v.groupOpen(id));
  assert.equal(await v.voicePermission(), false);
  assert.equal(await v.voiceOpen(id, true), false);
  assert.equal(await v.voiceCamera(id, true), false);
  assert.equal(await v.voiceHome(id, '{}'), false);
  assert.ok(await v.groupMute(id, true));
  f.page('sync', room);
  assert.equal(await v.groupLease(id, 45000), false);
  f.page('start', room);
  f.page('sync', room, {}, cam);
  assert.equal(await v.groupLease(id, 45000), false);
  f.page('sync', room);
  assert.ok(await v.groupLease(id, 45000));
  assert.equal(await v.groupLease(id, 45000), false);
  assert.deepEqual(f.commands.map(c => c.op), ['mute', 'lease']);
  f.main.hide();
  assert.ok(!f.killed);
  f.main.reset();
  assert.ok(f.killed);
});

test('only authenticated offers and the full confirmed roster reach one mixer', async t => {
  const f = fixture(t);
  const v = f.voice;
  await f.join();
  assert.ok(!await v.groupOffer(id, 1, edge, false));
  assert.ok(!await v.groupOffer(id, 2, third, true));
  assert.equal(await v.groupOffer(id, 1, edge, true), 'local');
  f.page('signal', room, {peer:bob, edge, data:'local', generation:1});
  assert.equal(await v.groupConnect(id, 1, edge, 'unapproved'), false);
  assert.ok(await v.groupConnect(id, 1, edge, 'remote'));
  assert.equal(await v.groupAdmit(id, edge, '', false), false);
  assert.deepEqual(f.live, []);
  assert.deepEqual(f.power, []);
  f.page('ready', pair);
  assert.ok(await v.groupAdmit(id, edge, '', false));
  const pending = {...pair, joining:[cam], edges:[...pair.edges, {...first, id:third, peer:cam}]};
  f.page('sync', pending);
  assert.ok(await v.groupLease(id, 45000));
  assert.equal(await v.groupOffer(id, 2, third, true), 'local');
  f.page('signal', pending, {peer:cam, edge:third, data:'local', generation:1});
  assert.ok(await v.groupConnect(id, 2, third, 'remote'));
  assert.equal(await v.groupAdmit(id, edge, third, false), false);
  f.page('ready', {...pending, members:[self,bob,cam], joining:[], edges:pending.edges.map(e => ({...e, ready:true}))});
  assert.equal(await v.groupAdmit(id, third, edge, false), false);
  assert.ok(await v.groupAdmit(id, edge, third, false));
  assert.deepEqual(f.live, [true]);
  assert.deepEqual(f.power, ['prevent-app-suspension']);
  f.page('sync', pair);
  assert.ok(await v.groupRevoke(id, 2, third));
  assert.equal(f.commands.filter(c => c.op === 'revoke').length, 1);
  assert.ok(await v.groupAlive(id, 1, edge));
  assert.deepEqual(f.power, ['prevent-app-suspension']);
  f.page('sync', {...pair, members:[self], edges:[], state:'waiting'});
  assert.ok(await v.groupLease(id, 45000));
  assert.deepEqual(f.power, ['prevent-app-suspension', 0]);
  f.page('sync', null);
  assert.ok(f.killed);
  assert.deepEqual(f.live, [true,false]);
  assert.deepEqual(f.power, ['prevent-app-suspension', 0]);
});

test('revocation interrupts a pending edge without muting or blocking its sibling', async t => {
  const f = fixture(t);
  const v = f.voice;
  await f.join();
  await v.groupOffer(id, 1, edge, true);
  f.page('signal', room, {peer:bob, edge, data:'local', generation:1});
  await v.groupConnect(id, 1, edge, 'remote');
  f.page('ready', pair);
  await v.groupAdmit(id, edge, '', true);
  f.page('sync', {...pair, joining:[cam], edges:[...pair.edges, {...first, id:third, peer:cam}]});
  await v.groupLease(id, 45000);
  await v.groupOffer(id, 2, third, true);
  f.hold = third;
  const connecting = v.groupConnect(id, 2, third, 'remote');
  assert.ok(await v.groupMute(id, true));
  assert.ok(await v.groupRevoke(id, 2, third));
  f.resume();
  assert.equal(await connecting, false);
  assert.ok(await v.groupAlive(id, 1, edge));
  assert.equal(await v.groupClose(third), false);
  f.allowed = false;
  assert.equal(await v.groupMute(id, false), false);
  assert.ok(f.killed);
});

test('group lease expires even while no media is playing or renderer timers are running', async t => {
  const f = fixture(t);
  await f.join();
  f.page('sync', room);
  assert.ok(await f.voice.groupLease(id, 30));
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(f.killed);
  assert.ok(await f.voice.groupClose(id));
  assert.equal(await f.voice.groupOpen(id), false);
});

test('group output requires live admission and a foreground gesture, and expires with the mixer', async t => {
  let choose;
  const f = fixture(t, true, {
    pick: list => new Promise(resolve => {
      assert.deepEqual(list.names, ['Headphones']);
      choose = resolve;
    }),
    cancel: () => choose(1),
  });
  const v = f.voice;
  await f.join();
  assert.equal(await v.voiceAudioRoute(id), 'other');
  assert.equal(await v.voiceChooseAudioRoute(id), false);
  await v.groupOffer(id, 1, edge, true);
  f.page('signal', room, {peer:bob, edge, data:'local', generation:1});
  await v.groupConnect(id, 1, edge, 'remote');
  f.page('ready', pair);
  assert.ok(await v.groupAdmit(id, edge, '', true));
  f.activation.isActive = false;
  assert.equal(await v.voiceChooseAudioRoute(id), false);
  f.activation.isActive = true;
  f.focused = false;
  assert.equal(await v.voiceChooseAudioRoute(id), false);
  assert.equal(await v.voiceAudioRoute(id), 'other');
  f.focused = true;
  assert.equal(await v.voiceChooseAudioRoute(third), false);
  assert.equal(f.commands.at(-1).op, 'admit');
  const read = v.voiceAudioRoute(id);
  f.route('bluetooth');
  assert.equal(await read, 'bluetooth');
  const stale = v.voiceAudioRoute(id);
  f.route('wired');
  const picking = v.voiceChooseAudioRoute(id);
  assert.equal(await stale, 'other');
  assert.equal(await v.voiceChooseAudioRoute(id), false);
  choose(1);
  assert.ok(await picking);
  assert.deepEqual(f.commands.at(-1), {op:'select', index:1});
  const lostFocus = v.voiceChooseAudioRoute(id);
  await new Promise(resolve => setImmediate(resolve));
  f.focused = false;
  choose(0);
  assert.equal(await lostFocus, false);
  f.focused = true;
  const last = v.voiceChooseAudioRoute(id);
  await new Promise(resolve => setImmediate(resolve));
  f.page('sync', null);
  assert.equal(await last, false);
  assert.equal(f.commands.filter(c => c.op === 'select').length, 1);
});
