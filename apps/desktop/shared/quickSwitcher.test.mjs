import assert from 'node:assert/strict';
import test from 'node:test';
import { quickFrequent, quickItem, quickKey, quickLayout, quickMatches, quickOffset, visitChat } from './quickSwitcher.ts';

const contacts = [
  { id: 'eric', name: 'Eric' }, { id: 'mike', name: 'Michael Allen' },
  { id: 'old', name: 'Al', deleted: true }, { id: 'alex', name: 'Álex King' },
  { id: 'group', name: 'Weekend Hikes', group: {} }, { id: 'me', name: 'Saved Messages', saved: true },
];
const inbox = contacts.slice(0, -1);
const find = query => quickMatches(contacts, inbox, 'eric', ['old', 'mike'], query);

test('switcher favors prefixes over recent substrings, highlights fuzzy spelling and searches off-list destinations', () => {
  assert.deepEqual(find(' AL ').map(m => m.person.id), ['alex', 'mike']);
  assert.deepEqual(find('alx')[0].parts.filter(p => p.matched).map(p => p.text), ['Ál', 'x']);
  assert.equal(find('wh')[0].person.id, 'group');
  assert.equal(find('sm')[0].person.id, 'me');
  const full = quickMatches([...contacts, { id: 'other', name: 'Alexkingston' }], [], 'eric', ['other'], 'alex  king');
  assert.equal(full[0].person.id, 'alex');
  assert.deepEqual(find('eric'), []);
  assert.deepEqual(find('unmatched'), []);
});

test('frequent destinations count our sends, break ties by recency and never duplicate recent chats', () => {
  const sends = ['mike', 'group', 'eric', 'group', 'mike', 'eric', 'group', 'me'];
  const messages = sends.map(recipient => ({ sender: 'me', recipient, status: 'sent' }));
  const frequent = quickFrequent([...messages,
    { sender: 'alex', recipient: 'group', status: 'received' },
    { sender: 'me', recipient: 'me', status: 'failed' },
    { sender: 'me', recipient: 'me', status: 'queued' },
  ], 'me');
  assert.deepEqual(frequent, ['group', 'eric', 'mike']);
  assert.deepEqual(quickFrequent([], 'me', { recentRecipients: () => sends.toReversed() }), frequent);
  const people = [...contacts, { id: 'emma', name: 'Emma' }];
  const recent = ['alex', 'old', 'emma', 'me', 'mike'];
  const rows = quickMatches(people, inbox, 'alex', recent, '', frequent);
  assert.deepEqual(rows.map(m => [m.person.id, m.section]), [
    ['emma', 'Recent'], ['me', undefined], ['mike', undefined], ['group', 'Frequent'], ['eric', undefined],
  ]);
  assert.equal(quickMatches(people, inbox, 'alex', recent, 'eric', frequent)[0].section, undefined);
});

test('switching back with Enter visits the last chat once and arrow and Tab keys wrap', () => {
  const recent = ['eric', 'alex', 'group', 'mike'].reduce(visitChat, []);
  const rows = quickMatches(contacts, inbox, 'mike', visitChat(recent, 'mike'), '');
  assert.deepEqual(rows.map(m => m.person.id), ['group', 'alex', 'eric']);
  for (const key of ['ArrowUp', 'Shift+Tab']) assert.equal(quickKey(key, 0, rows.length), 2);
  for (const key of ['ArrowDown', 'Tab']) assert.equal(quickKey(key, 2, rows.length), 0);
  assert.equal(quickKey('Enter', 0, rows.length), 'open');
  assert.equal(quickKey('Enter', 0, 0), undefined);
  assert.equal(quickKey('Escape', 0, 0), 'dismiss');
});

test('centered popup reveals each keyboard selection, including labels when wrapping', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ section: i === 0 ? 'Recent' : i === 3 ? 'Frequent' : undefined }));
  for (const [width, height] of [[320, 360], [375, 480], [930, 630]]) {
    const g = quickLayout(width, height);
    assert.ok(g.width < width && g.top > 0);
    assert.equal(g.top * 2 + g.height, height);
    assert.equal(g.headerHeight + g.listHeight + g.footerHeight, g.height);
    const bottom = quickOffset(rows, 9, 0, g.listHeight);
    assert.equal(bottom + g.listHeight, 10 * g.rowHeight + 2 * g.sectionHeight);
    const firstFrequent = quickItem(rows, 3);
    assert.equal(firstFrequent.offset, 3 * g.rowHeight + g.sectionHeight);
    assert.ok(quickOffset(rows, 3, bottom, g.listHeight) <= firstFrequent.offset);
    assert.equal(quickOffset(rows, 0, bottom, g.listHeight), 0);
  }
});
