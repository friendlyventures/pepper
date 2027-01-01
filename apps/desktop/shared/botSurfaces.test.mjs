import assert from 'node:assert/strict';
import test from 'node:test';
import { appRoute, archiveLookup, botKey, managedApps, selectedTab, withBotCards } from './botSurfaces.ts';

test('targeted opens do not replace the last chosen tab and a revoked target falls back to Chat', () => {
  const tabs = [{ id: 'feeds' }, { id: 'sales' }];
  const app = { tabs, selected: tabs[0] };
  assert.equal(selectedTab(app, { peer: 'team', view: 'sales' }), tabs[1]);
  assert.equal(selectedTab(app, { peer: 'team' }), undefined);
  assert.equal(selectedTab(app, { peer: 'team', view: 'gone' }), undefined);
  assert.equal(selectedTab(app), tabs[0]);
});

test('archived controls require an existing original from the right bot and never create a second row', () => {
  const card = { approved: true, botId: 'bot', archive: true, id: 'one', surface: 'message', created: 8 };
  const lookup = archiveLookup('bot', [card]);
  assert.equal(lookup({ sender: 'bot', id: 'one' }), card);
  assert.equal(lookup({ sender: 'other', id: 'one' }), undefined);
  assert.equal(lookup({ sender: 'bot', id: 'one', notificationPreview: true }), undefined);
  assert.equal(archiveLookup('team', [card])({ sender: 'bot', id: 'one' }), undefined);
  const empty = { before: new Map(), tail: [] };
  assert.deepEqual(withBotCards(empty, [card], { rows: [] }), empty);
});

test('independent cards stay in chronological order beside call events without bleeding across pages', () => {
  const rows = [{ createdAt: 3000 }, { createdAt: 12000 }];
  const call = { startedAt: 7000 };
  const source = { before: new Map([[rows[1], [call]]]), tail: [] };
  const cards = [1, 4, 9, 15].map(created => ({ created, surface: 'message' }));
  const { before, tail } = withBotCards(source, cards, { rows, hasOlder: true, hasNewer: true });
  assert.deepEqual(before.get(rows[1]), [cards[1], call, cards[2]]);
  assert.equal(before.size, 1);
  assert.deepEqual(tail, []);
  assert.deepEqual(source.before.get(rows[1]), [call]);
  assert.deepEqual(withBotCards(source, cards, { rows }).tail, [cards[3]]);
});

test('same-second direct replies follow their DM and stay ordered against calls', () => {
  const rows = [{ createdAt: 1500 }, { createdAt: 1800 }];
  const call = { startedAt: 1650 };
  const source = { before: new Map([[rows[1], [call]]]), tail: [] };
  const cards = [1600, 1700, 1800].map(createdMs => ({ createdMs, created: 1, direct: true, surface: 'message' }));
  const { before, tail } = withBotCards(source, cards, { rows, hasOlder: true });
  assert.deepEqual(before.get(rows[1]), [cards[0], call, cards[1]]);
  assert.deepEqual(tail, [cards[2]]);
});

test('an advertised app stays optional until authorized, then overrides navigation even offline', () => {
  const peer = { id: 'group', group: { creator: 'me', members: [{ id: 'sales', bot: {} }] } };
  const view = { id: 'page', surface: 'tab', supportsAppOnly: true, approved: true, canApprove: true };
  const offer = { ...view, id: 'new', approved: false };
  const app = { tabs: [], approvals: [offer, { ...offer, id: 'unsupported', supportsAppOnly: false }], loading: true };
  const chat = { account: { id: 'me' }, connection: 'online', botUI: { forPeer: () => app } };
  assert.equal(appRoute(chat, peer), 'loading');
  app.loading = false;
  assert.equal(appRoute(chat, peer), undefined);
  assert.deepEqual(managedApps(chat, peer), [offer]);
  app.tabs.push(view);
  assert.deepEqual(managedApps(chat, peer), [view, offer]);
  assert.deepEqual(managedApps({ ...chat, account: { id: 'other' } }, peer), []);
  app.appOnly = view;
  assert.deepEqual(managedApps(chat, peer), [view]);
  chat.connection = 'offline';
  app.loading = true;
  assert.equal(appRoute(chat, peer), view);
  assert.equal(selectedTab(app, { peer: peer.id, view: 'private' }), view);
  delete app.appOnly;
  assert.equal(appRoute(chat, peer), undefined);
});

test('a live tab keeps its local segments through repaints, scoped to one publisher and audience', () => {
  const tab = { surface: 'tab', botId: 'sales', id: 'sales-tab', contentVersion: 1, revision: 1 };
  const key = botKey('me', 'room', tab);
  assert.equal(key, botKey('me', 'room', { ...tab, contentVersion: 2, revision: 2 }));
  assert.notEqual(key, botKey('me', 'room', { ...tab, botId: 'different' }));
  assert.notEqual(key, botKey('me', 'room', { ...tab, id: 'reissued' }));
  assert.notEqual(key, botKey('me', 'other', tab));
  assert.notEqual(key, botKey('other', 'room', tab));
});

test('unchanged message form updates keep their identity, while another audience or new content resets it', () => {
  const key = (peer, contentVersion, revision) => botKey('me', peer, {
    id: 'feed', surface: 'message', botId: 'rss', contentVersion, revision,
  });
  assert.equal(key('group', 1, 1), key('group', 1, 2));
  assert.notEqual(key('group', 1, 2), key('group', 3, 3));
  assert.notEqual(key('group', 1, 2), key('other', 1, 2));
});
