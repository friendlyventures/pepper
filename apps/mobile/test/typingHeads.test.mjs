import assert from 'node:assert/strict';
import test from 'node:test';
import { typingHeads } from '../typingHeads.ts';

const people = ['Me', 'Eric', 'Tyler', 'Kim', 'Joe'].map(name => ({ id: name, name }));
const peer = { name: 'Team', group: { members: [...people, { id: 'left', deleted: true }] } };

test('group typing shows joined peers in a stable order and announces overflow', () => {
  const roster = typingHeads(peer, 'Me', ['Joe', 'left', 'Tyler', 'Eric', 'Me', 'Kim', 'Tyler', 'pending']);
  assert.deepEqual(roster.heads.map(h => h.person.name), ['Eric', 'Tyler', 'Kim']);
  assert.equal(roster.label, 'Eric, Tyler, Kim and 1 other are typing');
  assert.equal(typingHeads(peer, 'Me', ['Kim']).label, 'Kim is typing');
  assert.equal(typingHeads(peer, 'Me', ['Kim', 'Eric']).label, 'Eric and Kim are typing');
});

test('legacy and direct indicators stay anonymous or direct without invented portraits', () => {
  assert.deepEqual(typingHeads(peer, 'Me'), { heads: [], label: 'Someone is typing in Team' });
  assert.deepEqual(typingHeads(people[1], 'Me', ['Tyler']), { heads: [], label: 'Eric is typing' });
});
