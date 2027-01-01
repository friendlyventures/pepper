import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { appInbox, chatRecents, inboxContentAt, listChats } from '../groups.ts';
import { newChatContacts } from '../screens/recipients.ts';

const hook = registerHooks({ resolve(name, context, next) {
  return next(name.startsWith('.') && !name.endsWith('.ts') ? name + '.ts' : name, context);
} });
const { botBadges } = await import('../botBadges.ts');
const { createBotUI } = await import('../botUiSession.ts');
const { inboxChats } = await import('../../desktop/shared/chatOrder.ts');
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

test('an app notice moves the row below pins and owns its clock after reading and a quiet refresh', () => {
  const at = time => Date.parse('2027-01-01T' + time + ':00-05:00');
  const people = [{ id: 'pin', name: 'Pinned' }, { id: 'recent', name: 'Other' }, group];
  const messages = [{ sender: 'recent', recipient: 'me', createdAt: at('15:42') },
    { sender: 'other', recipient: group.id, createdAt: at('18:00') }];
  const created = at('05:38') / 1000;
  const notice = { botId: bot.id, noticeFor: page.viewId, viewId: 'notice:' + page.id, created, alertAt: at('17:36') };
  for (const unread of [true, false]) {
    const botUI = { forPeer: id => id === group.id ? {
      appOnly: { ...page, created, unread: false, notify: false },
      notices: [{ ...notice, unread, notify: unread }, { ...notice, botId: 'other', alertAt: at('19:00') }],
    } : undefined };
    const mobile = chatRecents(people, messages, 'me', botUI);
    assert.equal(mobile.rows[0], group);
    const desktop = inboxChats(people, messages, ['pin'], 'me', {}, botUI);
    assert.deepEqual(desktop.sorted.map(p => p.id), ['pin', group.id, 'recent']);
    assert.equal(desktop.activityAt(group), notice.alertAt);
    assert.deepEqual(appInbox({ botUI }, group.id),
      { preview: page.fallback, unread: Number(unread), createdAt: notice.alertAt });
  }
});

test('ordinary chat uses the latest visible tab or card alert without replacing the last message', () => {
  const last = { sender: 'me', recipient: bot.id, createdAt: 20_000 };
  const tab = { ...page, appOnly: false, notify: false, unread: false };
  const card = { ...tab, surface: 'message', direct: true, alertAt: 30_001, revision: 6 };
  const app = { tabs: [tab], notices: [], messages: [card] };
  const botUI = { forPeer: () => app };
  const chats = chatRecents([bot], [last], 'me', botUI);
  assert.equal(chats.activityAt(bot), card.alertAt);
  assert.equal(chats.latest.get(bot.id), last);
  assert.deepEqual(listChats([bot], [], [], {}, botUI), [bot]);
  app.messages = [{ ...card, archive: true }, { ...card, private: true }];
  app.tabs = [tab, { ...tab, alertAt: 60_000, approved: false }];
  assert.equal(inboxContentAt({ botUI }, group.id, last), last.createdAt);
  app.tabs = [{ ...tab, alertAt: 40_000 }];
  assert.equal(inboxContentAt({ botUI }, group.id, last), 40_000);
  app.notices = [{ botId: tab.botId, viewId: 'notice:' + tab.id, noticeFor: tab.viewId, alertAt: 50_000 }];
  assert.equal(inboxContentAt({ botUI }, group.id, last), 50_000);
  assert.equal(inboxContentAt({ botUI }, group.id, { ...last, createdAt: 55_000 }), 55_000);
});

test('my action on a quiet app moves the conversation without changing unread or pins', () => {
  const pinned = { id: 'pin', name: 'Pin' }, recent = { id: 'friend', name: 'Friend' };
  const contacts = [group, recent, pinned];
  const last = { sender: 'friend', recipient: 'me', createdAt: 30_000 };
  const quiet = { ...page, appOnly: false, notify: false, unread: false, alerts: false, alertAt: 20_000 };
  const app = { tabs: [quiet], messages: [], notices: [] };
  const botUI = { forPeer: id => id === group.id ? app : undefined };
  const order = () => inboxChats(contacts, [last], ['pin'], 'me', {}, botUI).sorted.map(p => p.id);
  assert.deepEqual(order(), ['pin', recent.id, group.id]);
  const active = { ...quiet, interactedAt: 30_001 };
  app.tabs = [active];
  assert.deepEqual(order(), ['pin', group.id, recent.id]);
  const mobile = chatRecents(contacts, [last], 'me', botUI);
  assert.equal(mobile.activityAt(group), 30_001);
  assert.equal(mobile.latest.has(group.id), false);
  assert.equal(inboxContentAt({ botUI }, group.id, { ...last, createdAt: 30_002 }), 30_002);
  app.tabs = [{ ...active, approved: false }];
  assert.deepEqual(order(), ['pin', recent.id, group.id]);
  app.appOnly = { ...active, appOnly: true };
  assert.deepEqual(appInbox({ botUI }, group.id), { preview: page.fallback, unread: 0, createdAt: 30_001 });
  app.appOnly = { ...app.appOnly, unread: true, alertAt: 30_003 };
  assert.deepEqual(appInbox({ botUI }, group.id), { preview: page.fallback, unread: 1, createdAt: 30_003 });
});
