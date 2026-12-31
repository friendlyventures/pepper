import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveLookup, selectedTab, withBotCards } from './botSurfaces.ts';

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
