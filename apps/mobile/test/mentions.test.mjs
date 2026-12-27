import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editMentions, insertMention, maxMentions, mentionMember, mentionMenu, mentionParts, trimMentions, validMentions,
} from '../mentions.ts';

const me = { id: 'me', name: 'Alex' };
const eric = { id: 'one', name: 'Eric Smith' };
const other = { id: 'two', name: 'Eric Gómez' };
const group = {
  id: 'group:1', name: 'Friends',
  group: {
    creator: me.id, members: [me, eric, other, { id: 'old', name: 'Old', deleted: true }],
    pending: [{ id: 'new', name: 'New' }],
  },
};
const query = (text, peer = group) => mentionMenu(text, text.length, peer, me);

test('autocomplete is local to joined participants and only suggests GIF search for a standalone command', () => {
  const menu = query('@');
  assert.deepEqual(menu.choices, [{ kind: 'gif' }, { kind: 'person', person: eric }, { kind: 'person', person: other }]);
  assert.deepEqual(query('Hello @er').choices, menu.choices.slice(1));
  assert.deepEqual(query('(@GoM').choices, [menu.choices[2]]);
  assert.deepEqual(query('@Eric go').choices, [menu.choices[2]]);
  assert.deepEqual(query('@er', eric).choices, [menu.choices[1]]);
  assert.equal(query('@er', { ...me, saved: true }), null);
  assert.equal(mentionMenu('@gif', 4, group, me, false), null);
  for (const text of ['me@er', 'https://site/@er', 'say @gif', '@gif @er']) assert.equal(query(text), null);
  const gif = query('@Gi');
  assert.deepEqual(insertMention('@Gi', [], gif, gif.choices[0]), { text: '@gif ', mentions: [], caret: 5 });
  assert.equal(mentionMenu('@Gi private words', 3, group, me), null);
  assert.equal(insertMention('@Gi private words', [], gif, gif.choices[0]).text, '@Gi private words');
  const disguised = query('@gi', { ...other, name: '@gif' });
  assert.equal(insertMention('@gi', [], disguised, disguised.choices[1]).text, 'gif ');
});

test('profile labels cannot introduce links, markup or invalid node payloads', () => {
  for (const label of ['www.example.org', 'https://test.com', 'x:y', '\u200b', '🎉'.repeat(26)]) {
    assert.deepEqual(query('@', { ...other, name: label }).choices, [{ kind: 'gif' }]);
  }
  const menu = query('@', { ...other, name: '**Eric** Smith' });
  assert.equal(insertMention('@', [], menu, menu.choices[1]).text, 'Eric ');
  const spans = Array.from({ length: maxMentions + 1 }, (_, start) => ({ id: eric.id, start, length: 1 }));
  assert.deepEqual(validMentions('X'.repeat(spans.length), spans), []);
});

test('inserting a first name in the middle preserves the suffix, UTF-16 offsets and other identities', () => {
  const text = '  👋 @er, ask Eric  ';
  const menu = mentionMenu(text, text.indexOf(','), group, me);
  const previous = [{ id: eric.id, start: text.indexOf('Eric'), length: 4 }];
  const draft = insertMention(text, previous, menu, menu.choices[1]);
  assert.equal(draft.text, '  👋 Eric, ask Eric  ');
  assert.equal(draft.caret, draft.text.indexOf(','));
  const trimmed = trimMentions(draft.text, draft.mentions);
  assert.deepEqual(trimmed, { text: '👋 Eric, ask Eric', mentions: [
    { id: other.id, start: 3, length: 4 }, { id: eric.id, start: 13, length: 4 },
  ] });
  const parts = mentionParts(trimmed.text, trimmed.mentions, group, me);
  assert.equal(parts.map(part => part.text).join(''), trimmed.text);
  assert.deepEqual(parts.flatMap(part => part.person ?? []), [other, eric]);
  const bare = query('@er');
  assert.deepEqual(insertMention('@er', undefined, bare, bare.choices[0]), {
    text: 'Eric ', caret: 5, mentions: [{ id: eric.id, start: 0, length: 4 }],
  });
});

test('a changed name loses its link, a shifted one keeps it and duplicate names do not swap identities', () => {
  const names = 'Eric Eric';
  const one = { id: eric.id, start: 0, length: 4 };
  const two = { id: other.id, start: 5, length: 4 };
  const both = [one, two];
  assert.deepEqual(editMentions(names, 'Eri Eric', both), [{ ...two, start: 4 }]);
  assert.deepEqual(editMentions(names, 'Eric', both, { start: 0, end: 5 }), [{ ...two, start: 0 }]);
  assert.deepEqual(editMentions(names, 'Eric', both, { start: 4, end: 9 }), [one]);
  assert.deepEqual(editMentions(names, 'Eric', both), []);
  assert.deepEqual(editMentions(names, '👋 Eric Eric', both), [{ ...one, start: 3 }, { ...two, start: 8 }]);
});

test('only valid ranges resolve profiles, including a mention of the recipient', () => {
  const self = { id: me.id, start: 0, length: 4 };
  assert.equal(mentionMember(me.id, group, me), me);
  assert.equal(mentionMember(me.id, eric, me), me);
  assert.equal(mentionMember(other.id, eric, me), undefined);
  assert.equal(mentionParts('Alex', [self], group, me)[0].person, me);
  assert.equal(mentionParts('Alex', [{ ...self, id: 'new' }], group, me)[0].person, undefined);
  assert.equal(mentionParts('Eric', [], group, me)[0].person, undefined);
  for (const bad of [[self, self], [null], [{ ...self, start: -1 }], [{ ...self, start: 1.2 }],
    [{ ...self, length: 5 }], [{ ...self, length: 99 }]]) {
    assert.deepEqual(trimMentions('Alex 👋', bad).mentions, []);
  }
  assert.deepEqual(validMentions('👋', [{ ...self, length: 1 }]), []);
});
