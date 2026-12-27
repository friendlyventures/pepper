import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectVisible, readWindow, unreadOffset } from '../readWindow.ts';

test('an unread run opens below the header, or at the live edge if the run fits', () => {
  for (const header of [54, 72, 98]) {
    const top = unreadOffset(0, -500, header);
    assert.equal(-500 + top, header + 6);
    assert.equal(unreadOffset(top, header + 6, header), top);
    assert.equal(unreadOffset(120, 560, header), 0);
  }
});

test('opening and refocusing read visible messages even with no scroll or viewability events', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bounds = (top, height = 40) => ({ getBoundingClientRect: () => ({ top, height, bottom: top + height }) });
  const bubbles = new Map([
    ['under-header', bounds(20)], ['one', bounds(90)], ['two', bounds(140)], ['three', bounds(200)],
    ['preview', bounds(250)], ['under-composer', bounds(470)], ['clipped', bounds(0, 0)],
  ]);
  const members = new Map([...bubbles.keys()].filter(id => id !== 'preview').map(id => [id, [id]]));
  const batches = [];
  function open() {
    const reads = readWindow((ids, settled) =>
      collectVisible(ids, settled ? bubbles.keys() : [], members, bubbles, 76, 490), ids => batches.push(ids));
    reads.schedule();
    return reads;
  }
  const reads = open();
  t.mock.timers.tick(300);
  assert.deepEqual(batches, [['one', 'two', 'three']]);
  reads.dispose();
  for (const id of batches[0]) members.delete(id);
  members.set('preview', ['photo-a', 'photo-b']);
  const obscured = open();
  obscured.dispose();
  t.mock.timers.tick(500);
  assert.equal(batches.length, 1);
  const resumed = open();
  t.mock.timers.tick(300);
  assert.deepEqual(batches[1], ['photo-a', 'photo-b']);
  resumed.dispose();
});
