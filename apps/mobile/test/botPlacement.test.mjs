import test from 'node:test';
import assert from 'node:assert/strict';

import { applicationMode, archiveCard, botDestination, botTimeline, privateUpdates } from '../botPlacement.ts';

test('private receipts stay anchored to one window, archived cards require their original sender and row', () => {
  const messages = [{ id: 'a', sender: 'bot', createdAt: 2000 }, { id: 'b', sender: 'me', createdAt: 4000 }];
  const story = { id: 'a', botId: 'bot', archive: true, created: 2 };
  const vote = { id: 'vote', private: true, created: 3 };
  const alert = { id: 'alert', created: 5 };
  const rows = [story, vote, alert];
  const page = botTimeline(rows, messages, true, true);
  assert.deepEqual(page.before, new Map([[messages[1], [vote]]]));
  assert.deepEqual(page.tail, []);
  assert.equal(archiveCard(page.archived, messages[0]), story);
  assert.equal(archiveCard(page.archived, { ...messages[0], sender: 'someone' }), undefined);
  assert.equal(archiveCard(page.archived, messages[1]), undefined);
  assert.deepEqual(botTimeline(rows, [], false, false).tail, [vote, alert]);
  assert.deepEqual(botTimeline(rows, messages, false, false).tail, [alert]);
  assert.equal(botTimeline(rows, messages.slice(1), true, false).before.size, 0);
});

test('temporary visits bypass the saved tab until an explicit choice, and do not leak to the next visit', () => {
  const feeds = { id: 'feeds' }, saved = { id: 'saved' }, vote = { id: 'vote' };
  const show = (override, visit, id) => botDestination(override, visit, id, feeds, [feeds, saved], [vote]);
  assert.equal(show(), feeds);
  assert.equal(show({ mode: 'chat' }), undefined);
  assert.equal(show(undefined, '1', 'saved'), saved);
  assert.equal(show(undefined, '1', 'vote'), vote);
  assert.equal(show(undefined, '1', 'removed'), undefined);
  assert.equal(botDestination(undefined, '2', vote.id, feeds, [feeds], [{ ...vote, archive: true }]), undefined);
  const explicit = { mode: 'preference', visit: '1' };
  assert.equal(show(explicit, '1', 'saved'), feeds);
  assert.equal(show(explicit, '2'), undefined);
  assert.equal(show(explicit, '2', 'saved'), saved);
});

test('active apps supersede transcript routes and remain available offline', () => {
  const online = { connection: 'online', botUI: {} };
  const cached = { loading: true, appOnly: { id: 'app' } };
  assert.equal(applicationMode({ connection: 'connecting' }), true);
  assert.equal(applicationMode(online, { loading: true }), true);
  assert.equal(applicationMode(online, { loading: false, tabs: [{ supportsAppOnly: true }] }), false);
  assert.equal(applicationMode(online), false);
  assert.equal(applicationMode({ connection: 'offline' }, cached), true);
  assert.equal(applicationMode({ connection: 'offline' }, { loading: true }), false);
  assert.equal(applicationMode({ connection: 'revoked' }, cached), false);
});

test('Updates prioritizes a private notification without including public or archived messages', () => {
  const item = { surface: 'message', private: true };
  const messages = [{ ...item, id: 'old', created: 1 }, { ...item, id: 'new', created: 2 },
    { ...item, id: 'public', private: false }, { ...item, id: 'archive', archive: true }];
  assert.deepEqual(privateUpdates(messages).map(v => v.id), ['new', 'old']);
  assert.deepEqual(privateUpdates(messages, 'old').map(v => v.id), ['old', 'new']);
  assert.deepEqual(privateUpdates(messages, 'public').map(v => v.id), ['new', 'old']);
});
