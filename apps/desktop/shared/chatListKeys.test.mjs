import assert from 'node:assert/strict';
import test from 'node:test';
import { chatListKey, chatListTarget, createChatListCursor } from './chatListKeys.ts';

test('arrow and Vim keys walk from pins into recent chats and stop at both ends', () => {
  const chats = ['first pin', 'second pin', 'recent'];
  let cursor;
  function press(key) {
    cursor = chatListTarget(chats, cursor, chatListKey(key));
    return cursor;
  }
  assert.deepEqual(['ArrowDown', 'j', 'j', 'ArrowDown', 'k', 'ArrowUp', 'k'].map(press),
    [...chats, 'recent', 'second pin', 'first pin', 'first pin']);
  assert.equal(chatListTarget(chats, undefined, 'previous'), 'recent');
  assert.equal(chatListTarget([], undefined, 'next'), undefined);
});

test('Enter follows a chat that moved and cannot open a replacement at its old index', () => {
  const cursor = chatListTarget(['a', 'b'], 'a', 'next');
  const enter = chatListKey('Enter');
  assert.equal(chatListTarget(['b', 'a'], cursor, enter), 'b');
  assert.equal(chatListTarget(['b', 'a'], cursor, 'next'), 'a');
  assert.equal(chatListTarget(['a', 'c'], cursor, enter), undefined);
  assert.equal(chatListTarget(['a'], undefined, enter), undefined);
});

test('a restored position stays unarmed and only keyboard navigation renews the highlight', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hidden = [];
  const cursor = createChatListCursor(id => hidden.push(id));
  const ids = ['pin', 'requests', 'chat'];
  assert.equal(cursor.target(ids, 'open', 'pin'), undefined);
  assert.equal(cursor.target(ids, 'next', 'pin'), 'requests');
  t.mock.timers.tick(1500);
  assert.equal(cursor.target(ids, 'next'), 'chat');
  t.mock.timers.tick(1500);
  assert.equal(cursor.target(ids, 'open'), 'chat');
  t.mock.timers.tick(500);
  assert.deepEqual(hidden, ['chat']);
  assert.equal(cursor.target(ids, 'open', 'chat'), undefined);
  assert.equal(cursor.target(ids, 'previous', 'chat'), 'requests');
  cursor.clear();
  assert.equal(cursor.target(ids, 'open'), undefined);
  t.mock.timers.tick(3000);
  assert.deepEqual(hidden, ['chat', 'requests']);
});
