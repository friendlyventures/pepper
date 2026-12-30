import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removedSpaces } from '../deletionMotion.ts';

function page(keys, dayStarts = [], receipt) {
  return { keys, starts: keys.map(key => dayStarts.includes(key)), receipt, hasNewer: false };
}
const heights = new Map([['a', 80], ['b', 42], ['c', 91], ['d', 34], ['e', 105], ['f', 55]]);
const original = page([...heights.keys()], ['a', 'c']);

test('the latest row takes its day with it, but a surviving newer neighbor inherits its separator', () => {
  const next = page(['b', 'd', 'e', 'f'], ['b']);
  assert.deepEqual([...removedSpaces(original, next, heights, 34, 19)], [['b', 80], ['d', 57]]);
});

test('disjoint holes close independently and account for a transferred receipt', () => {
  const next = page(['a', 'd', 'f'], ['a'], 'd');
  assert.deepEqual([...removedSpaces({ ...original, receipt: 'b' }, next, heights, 34, 19)],
    [['d', 42 + 91 - 19], ['f', 105]]);
});

test('pagination and a changed album cover leave no phantom spaces', () => {
  const shifted = { ...page(['c', 'd', 'e', 'f', 'g']), hasNewer: true };
  assert.equal(removedSpaces(original, shifted, heights, 34, 19).size, 0);
  assert.equal(removedSpaces(shifted, original, heights, 34, 19).size, 0);
  assert.equal(removedSpaces(original, { ...original }, heights, 34, 19).size, 0);
});
