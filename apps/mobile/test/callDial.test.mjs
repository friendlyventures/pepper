import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';
import { chooseCall } from '../calling.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('video preflight keeps the tapped peer through navigation, then checks the latest grant', async t => {
  for (const result of ['ready', 'voice only', 'denied', 'cancel']) {
    const consent = Promise.withResolvers();
    const target = { id: 'recipient' };
    const requests = [], failures = [];
    let calls, video = true;
    const controller = createCalls({
      uuid: () => 'call', approved: peer => peer === target.id, mediaVersion: () => 1,
      publish: actions => { calls = actions; }, failed: message => failures.push(message),
      engine: {
        videoSupported: true, voiceMediaPermission: () => consent.promise,
        voiceCamera: async () => assert.fail('camera before answer'),
        voiceOpenMedia: async () => assert.fail('media before answer'),
        voicePermission: async () => assert.fail('voice fallback'), voiceVisualStatus: async () => ({}),
      },
      request: async command => {
        requests.push(command);
        // Idle owner pages report eligibility for at most one requested contact.
        const peers = command.probe === target.id ? [target.id] : [];
        const active = command.action === 'invite'
          ? { id: command.id, peer: target.id, mode: command.mode, direction: 'outgoing', state: 'ringing' } : null;
        return { version: 1, peers, videoPeers: video ? peers : [], active, history: [], missed: 0, seen: 0 };
      },
    });
    t.after(() => controller.dispose());
    controller.wake(1);
    await settle();
    const close = calls.observe(target.id);
    await settle();
    assert.equal(chooseCall({ account: { id: 'me' }, contacts: [target], calls }, target, 'video'), undefined);
    // The profile or callback sheet unmounts during the OS permission sheet.
    close();
    video = result !== 'voice only';
    controller.wake(2);
    await settle();
    if (result === 'cancel') calls.end('call');
    consent.resolve(result !== 'denied');
    await settle();
    assert.deepEqual(requests.filter(r => r.action === 'invite'),
      result === 'ready' ? [{ action: 'invite', id: 'call', peer: target.id, mode: 'video' }] : [], result);
    assert.equal(failures.length, Number(result === 'voice only' || result === 'denied'), result);
  }
});
