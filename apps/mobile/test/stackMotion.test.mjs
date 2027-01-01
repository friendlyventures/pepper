import assert from 'node:assert/strict';
import { test } from 'node:test';

import { interruptedPose, stackAttachment, stackDrag, stackDuration, stackHandoff, stackInterrupt, stackPose, stackWait } from '../stackMotion.ts';

test('dragging tracks the finger without surrendering the cover before release', () => {
  for (const dx of [-1200, -120, -35, 35, 120, 1200]) {
    const progress = stackDrag(dx, 240);
    const cover = stackPose(0, progress);
    const next = stackPose(-Math.sign(dx), progress);
    assert.ok(cover.zIndex > next.zIndex);
    if (Math.abs(dx) <= 120) assert.ok(Math.abs(cover.x * 240 - dx) < 0.01);
    else assert.ok(Math.abs(cover.x) < Math.abs(stackPose(0, stackHandoff).x));
  }
});

test('only the two photos trading places can show through the middle of a larger album', () => {
  for (const direction of [-1, 1]) {
    for (let ms = 1; ms < stackDuration; ms++) {
      const depth = offset => stackPose(offset * direction, direction * ms / stackDuration).zIndex;
      const order = ms / stackDuration < stackHandoff ? [0, 1, -1, 2] : [1, 0, 2, -1];
      assert.deepEqual(order.map(depth), [4, 3, 2, 1]);
    }
  }
});

test('only the trading cards reveal reactions and the exposed back edges settle cleanly', () => {
  for (const direction of [-1, 1]) {
    const opacity = (offset, ms) => stackPose(offset * direction, direction * ms / stackDuration).reactionOpacity;
    assert.equal(opacity(0, 0), 1);
    assert.equal(opacity(1, 0), 0);
    assert.ok(opacity(0, 100) > 0 && opacity(0, 100) < 1);
    assert.ok(opacity(1, 250) > 0 && opacity(1, 250) < 1);
    assert.equal(opacity(-1, 200), 0);
    assert.equal(opacity(0, stackDuration), 0);
    assert.equal(opacity(1, stackDuration), 1);
  }
});

test('each swipe settles into the same tilted fan as the initial layout', () => {
  for (const direction of [-1, 1]) {
    const angle = stackPose(-direction, 0).rotation;
    assert.equal(angle, -direction * 2);
    assert.ok(Math.abs(stackPose(0, direction * (1 - 1 / stackDuration)).rotation - angle) < 0.01);
  }
});

// Project the two tilted corners onto x using the tallest supported cover.
function extent(card) {
  const radians = Math.abs(card.rotation) * Math.PI / 180;
  return card.scale * (Math.cos(radians) + Math.sin(radians) / 0.85) / 2;
}

test('depth switches only while the rotating photo bounds are clear, even for portrait albums', () => {
  for (const direction of [-1, 1]) {
    const before = direction * (stackHandoff - 0.0001);
    assert.ok(stackPose(0, before).zIndex > stackPose(direction, before).zIndex);
    // AppKit samples these curves every 5 ms. Allow a full sample on either side.
    for (const dt of [-5, 0, 5]) {
      const time = direction * (stackHandoff + dt / stackDuration);
      const a = stackPose(0, time);
      const b = stackPose(direction, time);
      assert.ok(Math.abs(a.x - b.x) > extent(a) + extent(b));
      if (!dt) assert.ok(a.zIndex < b.zIndex);
    }
    for (let index = -3; index <= 3; index++) {
      assert.deepEqual(stackPose(index, direction), stackPose(index - direction, 0));
    }
  }
});

test('re-grabbing the fan while it settles preserves the moving photographs', () => {
  for (const direction of [-1, 1]) {
    for (const time of [0.25, 0.5, 0.75, 0.95]) {
      const tails = stackInterrupt([], 0, 0, direction, direction * time);
      for (let index = -2; index <= 2; index++) {
        const before = stackPose(index, direction * time);
        const after = interruptedPose(index, direction, 0, tails, 0);
        for (const key of ['x', 'y', 'rotation', 'scale', 'opacity', 'reactionOpacity']) {
          assert.ok(Math.abs(before[key] - after[key]) < 1e-8, key);
        }
      }
    }
  }
});

test('a third flick picks up both moving cards and delays its depth swap until the edges clear', () => {
  const first = stackInterrupt([], 0, 0, 1, 0.25);
  const progress = stackDrag(-145, 240);
  const second = stackInterrupt(first, 105, 1, 2, progress);
  for (let slot = 0; slot < 5; slot++) {
    assert.deepEqual(interruptedPose(slot, 2, 0, second, 105), interruptedPose(slot, 1, progress, first, 105));
  }
  assert.equal(stackAttachment(0, second, 105), stackAttachment(progress, first, 105));
  const release = 137;
  const wait = stackWait(second, release, progress, 1.5);
  const earliest = release + wait + (stackHandoff - progress) * stackDuration / 1.5;
  const a = interruptedPose(2, 2, stackHandoff, second, earliest);
  const b = interruptedPose(3, 2, stackHandoff, second, earliest);
  assert.ok(Math.abs(a.x - b.x) > extent(a) + extent(b));
  assert.equal(b.zIndex, 4);
});
