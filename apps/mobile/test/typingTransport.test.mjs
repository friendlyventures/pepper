import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createTypingRoster, createTypingWriter } from '../typingTransport.ts';

test('a delayed start cannot overtake a stop or block a different chat', async () => {
  const calls = [];
  const first = Promise.withResolvers();
  const write = createTypingWriter((peer, active) => {
    calls.push([peer, active]);
    if (calls.length === 1) return first.promise;
  });
  write('a', true);
  write('a', true);
  write('b', true);
  write('a', false);
  assert.deepEqual(calls, [['a', true], ['b', true]]);
  first.reject(new Error('lost acknowledgment'));
  await setImmediate();
  assert.deepEqual(calls, [['a', true], ['b', true], ['a', false]]);
});

test('renewal and cancellation affect only their chat and never restart an unrelated hint', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  const shown = [];
  const roster = createTypingRoster(peers => shown.push(peers));
  roster.replace('direct', { typing: ['b', 'a'], typingRemainingMs: { a: 1000, b: 1600 } });
  t.mock.timers.tick(400);
  roster.replace('groups', { typing: ['group:g'], typingRemainingMs: { 'group:g': 900 } });
  roster.replace('direct', { typing: ['a', 'b'], typingRemainingMs: { a: 600, b: 6000 } });
  assert.deepEqual(shown, [['a', 'b'], ['a', 'b', 'group:g']]);
  t.mock.timers.tick(600);
  assert.deepEqual(shown.at(-1), ['b', 'group:g']);
  roster.replace('direct', { typing: [] });
  assert.deepEqual(shown.at(-1), ['group:g']);
  t.mock.timers.tick(300);
  assert.deepEqual(shown.at(-1), []);
});

test('legacy hints expire locally and invalid remaining times never extend them', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  let visible;
  const roster = createTypingRoster(peers => { visible = peers; });
  roster.replace('direct', { typing: ['old'] });
  assert.deepEqual(visible, ['old']);
  t.mock.timers.tick(5500);
  assert.deepEqual(visible, []);
  roster.replace('direct', { typing: ['a', 'b', 'c'], typingRemainingMs: { a: 0, b: 6001 } });
  assert.deepEqual(visible, []);
});

test('joined group members appear once, hold their order, and expire independently of the group', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  const peers = [], faces = [];
  const roster = createTypingRoster(ids => peers.push(ids), 'me', members => faces.push(members));
  const id = 'group:g';
  function report(order, hints) {
    roster.replace('groups', {
      typing: [id], typingRemainingMs: { [id]: 3000 },
      groups: [{ id, group: { members: order.map(id => ({ id, deleted: id === 'deleted' })) } }],
      groupTypingRemainingMs: { [id]: hints },
    });
  }
  report(['me', 'a', 'b', 'a', 'deleted', 'bad'], { me: 900, a: 1200, b: 3000, deleted: 900, bad: 4000, invited: 1000 });
  assert.deepEqual(faces, [{ [id]: ['a', 'b'] }]);
  t.mock.timers.tick(500);
  report(['b', 'a'], { b: 3000, a: 700 });
  assert.equal(faces.length, 1);
  report(['c', 'b', 'a'], { c: 2000, b: 3000, a: 700 });
  assert.deepEqual(faces.at(-1)[id], ['a', 'b', 'c']);
  t.mock.timers.tick(700);
  assert.deepEqual(faces.at(-1)[id], ['b', 'c']);
  report(['b'], { b: 3000, c: 1300 });
  assert.deepEqual(faces.at(-1)[id], ['b']);
  assert.deepEqual(peers, [[id]]);
  // A downgrade can keep the dots but must forget all previously named typists.
  roster.replace('groups', { typing: [id] });
  assert.deepEqual(faces.at(-1), {});
  assert.deepEqual(peers, [[id]]);
  report(['a'], { a: 3000 });
  roster.clear();
  assert.deepEqual(faces.at(-1), {});
  assert.deepEqual(peers.at(-1), []);
});
