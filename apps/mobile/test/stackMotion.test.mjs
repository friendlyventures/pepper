import assert from 'node:assert/strict';
import { test } from 'node:test';

import { stackDrag, stackDuration, stackPose } from '../stackMotion.ts';

test('dragging tracks the finger without surrendering the cover before release', () => {
  for (const dx of [-1200, -120, -35, 35, 120, 1200]) {
    const progress = stackDrag(dx, 240);
    const cover = stackPose(0, progress);
    const next = stackPose(-Math.sign(dx), progress);
    assert.ok(cover.zIndex > next.zIndex);
    if (Math.abs(dx) <= 120) assert.ok(Math.abs(cover.x * 240 - dx) < 0.01);
    else assert.ok(Math.abs(cover.x) < 0.6);
  }
});

test('only the two photos trading places can show through the middle of a larger album', () => {
  for (const direction of [-1, 1]) {
    for (const ms of [1, 99, 100, 101, 300, stackDuration - 1]) {
      const depth = offset => stackPose(offset * direction, direction * ms / stackDuration).zIndex;
      const order = ms < 100 ? [0, 1, -1, 2] : [1, 0, 2, -1];
      assert.deepEqual(order.map(depth), [4, 3, 2, 1]);
    }
  }
});

test('only the trading cards reveal reactions and the exposed back edges settle cleanly', () => {
  for (const direction of [-1, 1]) {
    const opacity = (offset, ms) => stackPose(offset * direction, direction * ms / stackDuration).reactionOpacity;
    assert.equal(opacity(0, 0), 1);
    assert.equal(opacity(1, 0), 0);
    assert.ok(opacity(1, 100) > 0 && opacity(1, 100) < 1);
    assert.ok(opacity(0, 200) > 0 && opacity(0, 200) < 1);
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

test('both swipes peel, change depth at maximum reach and settle without a reset jump', () => {
  for (const direction of [-1, 1]) {
    const at = (ms, offset = 0) => stackPose(offset, direction * ms / stackDuration);
    // Reference frames at 2.142, 2.242 and 2.342 seconds.
    const peak = at(100);
    const next = at(100, direction);
    assert.ok(at(90).zIndex > at(90, direction).zIndex && peak.zIndex < next.zIndex);
    assert.ok(Math.abs(peak.x * direction + 0.60) < 0.01 && Math.abs(peak.scale - 0.70) < 0.01);
    assert.ok(Math.abs(peak.rotation * direction + 12) < 0.5 && next.scale > 0.94);
    assert.ok(Math.abs(at(200).x * direction + 0.40) < 0.02);
    assert.ok(Math.abs(at(300).x * direction + 0.23) < 0.02);
    for (let index = -3; index <= 3; index++) {
      assert.deepEqual(at(stackDuration, index), stackPose(index - direction, 0));
    }
  }
});
