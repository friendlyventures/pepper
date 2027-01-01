import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { appInbox, listChats } from '../groups.ts';
import { newChatContacts } from '../screens/recipients.ts';

const hook = registerHooks({ resolve(name, context, next) {
  return next(['./groups', './botBlock'].includes(name) ? name + '.ts' : name, context);
} });
const { botBadges } = await import('../botBadges.ts');
const { createBotUI } = await import('../botUiSession.ts');
hook.deregister();

const bot = { id: 'rss', name: 'News', bot: { assigned: true, status: 'connected', accessRevision: 'first' } };
const group = { id: 'group:1', name: 'Group', group: { creator: 'owner', members: [bot] } };
const page = { id: 'app', viewId: 'home', botId: bot.id, botName: bot.name, surface: 'tab',
  title: 'Feeds', fallback: 'Latest articles', blocks: [{ type: 'text', text: 'News' }],
  created: 12, revision: 1, unread: true, approved: true, canApprove: false,
  private: false, notify: true, open: false, alerts: true, supportsAppOnly: true, appOnly: true };

test('a first sync discovers an app without any DM, draft or pin and restores it offline', async () => {
  const disk = new Map(), contacts = [bot];
  let ui;
  const start = () => createBotUI({
    account: 'owner', directory: contacts, active: () => true, current: () => true,
    publish: snapshot => { ui = snapshot; },
    request: async () => ({ ok: true, ack: 0, revision: 1, selected: null, views: [page] }),
    store: { read: () => disk, save: (key, raw) => disk.set(key, raw) },
  });
  const session = start();
  assert.deepEqual(newChatContacts(contacts, 'News'), contacts);
  assert.deepEqual(listChats(contacts, [], [], {}, ui), []);
  session.sync(1, contacts);
  await setImmediate();
  assert.deepEqual(listChats(contacts, [], [], {}, ui), contacts);
  assert.equal(appInbox({ botUI: ui }, bot.id).preview, page.fallback);
  start();
  assert.deepEqual(listChats(contacts, [], [], {}, ui), contacts);
  assert.equal(botBadges({ contacts }, ui, {}, undefined).total, undefined);
});

test('app-only unread belongs to the row, while restoring Chat recovers the original unread counts', () => {
  const book = { contacts: [bot, group, { id: 'ada' }] };
  const counts = Object.freeze({ [group.id]: 7, [bot.id]: 4, ada: 3 });
  const botUI = { forPeer: id => id === group.id
    ? { appOnly: page, messages: [{ private: true, unread: true, created: 20 }],
        notices: [{ botId: bot.id, viewId: 'notice:app', noticeFor: 'home', unread: true, created: 30 }] }
    : { appOnly: { ...page, unread: false, alerts: false }, messages: [], notices: [] } };
  assert.deepEqual(appInbox({ botUI }, group.id), { preview: page.fallback, unread: 2, createdAt: 30_000 });
  const hidden = botBadges(book, botUI, counts, 14);
  assert.deepEqual(hidden.unreadByPeer, { [group.id]: 2, ada: 3 });
  assert.deepEqual(hidden.book.appOnly, [bot.id, group.id]);
  assert.deepEqual(hidden.book.mutedApps, [bot.id]);
  assert.equal(hidden.total, 3);
  const muted = { ...book, mutedUntil: { [group.id]: -1 } };
  assert.equal(botBadges(muted, botUI, counts, 14).total, 3);
  const chat = botBadges(muted, undefined, counts, 14);
  assert.equal(chat.total, 7);
  assert.equal(chat.unreadByPeer, counts);
  const restored = botBadges(book, undefined, counts, 14);
  assert.equal(restored.unreadByPeer, counts);
  assert.equal(restored.book, book);
  assert.equal(restored.total, 14);
});
