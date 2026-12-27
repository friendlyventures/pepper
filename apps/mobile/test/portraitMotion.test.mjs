import assert from 'node:assert/strict';
import { test } from 'node:test';
import { portraitMotion, portraitPlacement } from '../portraitMotion.ts';

test('a short standalone first bubble stays fully visible at rest as the dock moves', () => {
  // Smaller than a single line with its author, even at small type sizes.
  const bubble = { y: 2, height: 40 };
  for (const dock of [56, 104, 384]) {
    const cell = { y: dock + 6, height: bubble.height + 4 };
    for (const reduced of [false, true]) {
      assert.deepEqual(portraitPlacement(dock + 8, cell, bubble, true, true, 28, reduced),
        { opacity: 1, scale: 1, translateY: -2 });
    }
  }
});

test('the whole portrait fades inside the space between the previous sender and composer', () => {
  for (const size of [28, 32]) for (const reduced of [false, true]) {
    let previous = 0;
    for (let room = -2; room <= size * 2; room += 0.25) {
      const { opacity, scale, translateY } = portraitMotion(room, size, reduced);
      assert.ok(opacity >= previous && opacity - previous < 0.05);
      previous = opacity;
      if (reduced) {
        assert.equal(scale, 1);
        assert.equal(translateY, 0);
      }
      if (!opacity) continue;
      const center = size / 2 - translateY;
      assert.ok(center - size * scale / 2 >= -1e-6);
      assert.ok(center + size * scale / 2 <= room + 1e-6);
    }
    assert.equal(previous, 1);
  }
});

test('one sticky owner across inverted cells in either direction, excluding date and receipt space', () => {
  const cells = [
    { y: 80, height: 60, bubble: { y: 2, height: 38 } },
    { y: 140, height: 42, bubble: { y: 2, height: 38 } },
    { y: 182, height: 96, bubble: { y: 42, height: 52 } },
  ];
  for (const limit of [70, 100, 139.75, 140, 182, 208, 182, 140, 139.75, 100, 70]) {
    const owners = cells.flatMap((cell, i) => {
      const pose = portraitPlacement(limit, cell, cell.bubble, i === 2, i === 0, 28, false);
      // Scaling about the center shifts the lower edge up by half the shrink.
      return !pose?.opacity ? [] : [cell.y - pose.translateY + 14 * (1 - pose.scale)];
    });
    assert.deepEqual(owners, [Math.max(100, limit)]);
  }
  const first = cells[2];
  // Even with the other cells recycled, reaching the date hides the portrait.
  assert.equal(portraitPlacement(236, first, first.bubble, true, false, 28, false), null);
});

test('every point on a sticky portrait is tappable in its own cell, with only one visible owner', () => {
  const bubble = { y: 2, height: 36 };
  const cells = [{ y: 0, height: 40 }, { y: 40, height: 40 }];
  for (let edge = 12; edge <= 40; edge += 0.25) {
    const targets = cells.map(cell => portraitPlacement(edge, cell, bubble, false, false, 28, false));
    assert.equal(targets.filter(t => t?.opacity).length, 1);
    for (let dy = 0; dy < 28; dy++) {
      const index = edge + dy >= 40 ? 1 : 0;
      assert.equal(cells[index].y - targets[index].translateY, edge);
    }
    // A new sender must never inherit the preceding run's hit target.
    if (edge < 40) assert.equal(portraitPlacement(edge, cells[1], bubble, false, true, 28, false).translateY, -2);
  }
});
