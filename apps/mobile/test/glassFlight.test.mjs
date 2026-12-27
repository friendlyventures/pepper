import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glassDuration, glassFrame, receiptOpacity } from '../screens/glassFlight.ts';

test('a text send gathers along the trailing edge, then settles without moving the landing point', () => {
  // Positions measured in a 350pt-wide rendering of the reference send.
  const from = { x: 54, y: 232, width: 193, height: 39 };
  const to = { x: 204, y: 185, width: 81, height: 35, footerHeight: 0 };
  const at = ms => glassFrame(ms, from, to, { leading: false, space: 38 });
  // At 60 Hz, avoid jumping across the field in the first frame. By
  // the end of the transcript push, the text should barely move.
  assert.ok(at(1000 / 60).x - from.x < 7);
  assert.ok(at(250).lift > 0.9);
  assert.ok(Math.abs(at(335).textX - to.x) < 2);
  assert.ok(Math.abs(at(160).x - 224) < 2);
  assert.ok(at(60).x > from.x + 20);
  assert.ok(Math.abs(at(60).textY - from.y) < 2);
  for (let frame = 0; frame <= 60; frame++) {
    const { x, width, scale, textX } = at(frame * glassDuration / 60);
    assert.ok(Math.abs(x + width * scale - 285) < 0.01);
    assert.equal(textX, x);
    assert.ok(width >= to.width);
  }
});

test('multiline sends cover the inset action on either rail and land exactly with the timestamp', () => {
  const from = { x: 76, y: 442, width: 240, height: 102 };
  const to = { x: 120, y: 346, width: 231, height: 98, footerHeight: 17 };
  for (const leading of [true, false]) {
    const at = ms => glassFrame(ms, from, to, { leading, space: 38 });
    const start = at(0), end = at(glassDuration);
    assert.deepEqual([start.textX, start.textY, start.scale], [from.x, from.y, 1]);
    assert.deepEqual([start.x, start.y, start.width, start.height], [leading ? 38 : 76, 440, 278, 102]);
    assert.deepEqual([end.textX, end.textY, end.scale], [to.x, to.y, 1]);
    assert.deepEqual([end.x, end.y, end.width, end.height], [to.x, to.y, to.width, 115]);
  }
});

test('a tall draft does not pull its first line down further than a three-line draft while gathering', () => {
  function firstLine(lines, ms) {
    const from = { x: 65, y: 302, width: 240, height: 18 + 21 * lines };
    const to = { x: 100, y: 225, width: 230, height: 14 + 21 * lines, footerHeight: 0 };
    const { textY, scale } = glassFrame(ms, from, to, { leading: false, space: 38 });
    return textY + 7 * scale;
  }
  for (let ms = 0; ms <= glassDuration; ms += 10) {
    assert.ok(Math.abs(firstLine(6, ms) - firstLine(3, ms)) < 0.01);
  }
});

test('a scrolled draft stays inside the shell and the receipt waits until the fill clears it', () => {
  for (const tall of [false, true]) {
    const from = { x: 72, y: tall ? 300 : 405, width: 240, height: tall ? 144 : 39 };
    const to = { x: 120, y: tall ? 106 : 356, width: 230, height: tall ? 266 : 35, footerHeight: tall ? 18 : 0 };
    let opacity = 0;
    for (let frame = 0; frame <= 60; frame++) {
      const ms = frame * glassDuration / 60;
      const { textY, textHeight, y, height, scale } = glassFrame(ms, from, to, { leading: false, space: 38 });
      const bottom = y + height * scale;
      assert.ok(textY + textHeight * scale <= bottom + 0.01);
      assert.ok(receiptOpacity(ms) >= opacity);
      opacity = receiptOpacity(ms);
      if (opacity > 0) assert.ok(bottom <= to.y + to.height + to.footerHeight + 2);
    }
    assert.equal(opacity, 1);
  }
});

test('Mac glass uses the external send slot and preserves the draft baseline through handoff', () => {
  const from = { x: 125, y: 428, width: 680, height: 130 };
  const to = { x: 776, y: 349, width: 139, height: 128, footerHeight: 15 };
  const at = ms => glassFrame(ms, from, to, { space: 0, leading: false, insetDelta: 1, pivotHeight: 73 });
  const start = at(0), end = at(glassDuration);
  assert.deepEqual([start.x, start.y, start.width], [125, 427, 680]);
  assert.equal(start.textY + 7, start.y + 8);
  for (let ms = 0; ms <= glassDuration; ms++) {
    const f = at(ms);
    assert.ok(f.textY + f.textHeight * f.scale <= f.y + f.height * f.scale + 0.01);
  }
  assert.deepEqual([end.textX, end.textY, end.textHeight, end.height], [776, 349, 128, 143]);
});
