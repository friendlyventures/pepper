import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkFlight } from '../screens/linkFlight.ts';

test('a link leaves its measured composer slot and lands without a width or height correction', () => {
  const to = { x: 68, y: 126, width: 290, height: 215, quoteHeight: 0, footerHeight: 0 };
  for (const [from, quoteHeight, footerHeight] of [
    [{ x: 61, y: 277, width: 286, height: 205 }, 0, 0], // loaded
    [{ x: 56, y: 304, width: 208, height: 60 }, 51, 19], // compact reply with clock
    [{ x: 45, y: 338, width: 290, height: 12 }, 0, 19], // Send during initial reveal
  ]) {
    const target = { ...to, quoteHeight, footerHeight };
    const start = linkFlight(from, target, 0);
    assert.equal(start.x, from.x);
    assert.equal(start.y + quoteHeight * start.scale, from.y);
    assert.ok(Math.abs(start.width * start.scale - from.width) < 0.001);
    assert.ok(Math.abs((start.height - quoteHeight) * start.scale - from.height) < 0.001);
    for (let step = 1; step <= 60; step++) {
      const frame = linkFlight(from, target, step / 60);
      assert.equal(frame.width, target.width);
      assert.ok(frame.height > 0 && frame.scale > 0);
      assert.ok(Math.abs(frame.y + quoteHeight * frame.scale - (from.y + (to.y - from.y) * step / 60)) < 0.001);
    }
    assert.deepEqual(linkFlight(from, target, 1), {
      x: to.x, y: to.y - quoteHeight, width: to.width,
      height: to.height + quoteHeight + footerHeight, scale: 1,
    });
  }
});
