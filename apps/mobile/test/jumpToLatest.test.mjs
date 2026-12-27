import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatBackLabel, jumpToLatestLabel } from '../jumpToLatest.ts';

test('Back counts other chats while Jump to latest counts only this chat', () => {
  const counts = { alex: 4, 'group:team': 20, ben: 1 };
  assert.deepEqual(chatBackLabel(counts, 'ben'), {
    label: 'Back to chats, 24 unread messages in other chats', badge: '24', unread: 24,
  });
  assert.deepEqual(jumpToLatestLabel(counts.ben), {
    label: 'Jump to latest, 1 unread message', badge: '1',
  });
  assert.equal(chatBackLabel(counts, 'group:team').unread, 5);
  for (const snapshot of [undefined, { ben: 4 }, { ben: 4, alex: 0 }]) {
    assert.deepEqual(chatBackLabel(snapshot, 'ben'), {
      label: 'Back to chats', badge: undefined, unread: 0,
    });
  }
});

test('Back caps only the visible count and keeps the full count accessible', () => {
  assert.equal(chatBackLabel({ alex: 1 }, 'ben').label, 'Back to chats, 1 unread message in other chats');
  assert.equal(chatBackLabel({ alex: 99 }, 'ben').badge, '99');
  assert.deepEqual(chatBackLabel({ alex: 99, ben: 3 }, 'sam'), {
    label: 'Back to chats, 102 unread messages in other chats', badge: '99+', unread: 102,
  });
});
