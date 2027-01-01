import assert from 'node:assert/strict';
import test from 'node:test';
import { chatMuteMenu } from '../chatMuteMenu.ts';

test('choosing a duration starts at selection, expires without a write and can be replaced by a permanent mute', t => {
  const peer = { id: 'rss', name: 'RSS', bot: { assigned: true, status: 'connected' } };
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const writes = [];
  const chat = { mutedUntil: {}, setMutedUntil(id, until) {
    writes.push([id, until]);
    chat.mutedUntil[id] = until;
  } };
  const menu = chatMuteMenu(chat, peer);
  now += 45_000;
  menu.choices.find(c => c.label === 'Mute for 1 hour').run();
  const expiry = now + 3_600_000;
  assert.deepEqual(writes, [['rss', expiry]]);
  now = expiry - 1;
  assert.equal(chatMuteMenu(chat, peer).muted, true);
  now = expiry;
  assert.equal(chatMuteMenu(chat, peer).muted, false);
  assert.equal(writes.length, 1);
  chatMuteMenu(chat, peer).choices.find(c => c.label === 'Mute forever').run();
  now += 30 * 86_400_000;
  chatMuteMenu(chat, peer).choices.find(c => c.label === 'Unmute').run();
  assert.deepEqual(writes.slice(1), [['rss', -1], ['rss', 0]]);
});

test('a menu needs node support and an available peer', () => {
  const person = { id: 'contact', name: 'Alex' };
  assert.equal(chatMuteMenu({}, person), undefined);
  const chat = { setMutedUntil() {} };
  for (const state of [{ deleted: true }, { saved: true }, { bot: { assigned: false } },
    { bot: { assigned: true, blocked: true } }, { bot: { assigned: true, status: 'removed' } }]) {
    assert.equal(chatMuteMenu(chat, { ...person, ...state }), undefined);
  }
});
