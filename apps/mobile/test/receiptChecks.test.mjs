import assert from 'node:assert/strict';
import test from 'node:test';
import { receiptChecks } from '../receiptChecks.ts';

test('both chat checks fit in the pending clock slot including round caps', () => {
  const { width, height, stroke, single, double } = receiptChecks;
  assert.equal(width, 14);
  assert.ok(height <= 14);
  const radius = stroke / 2;
  for (const [x1, y1, x2, y2] of [...single, ...double]) {
    for (const x of [x1, x2]) assert.ok(x >= radius && x <= width - radius);
    for (const y of [y1, y2]) assert.ok(y >= radius && y <= height - radius);
  }
});

test('the double check leaves clear space between parallel strokes', () => {
  const { double: [, first, second], stroke } = receiptChecks;
  const [x, y, endX, endY] = first;
  const dx = endX - x, dy = endY - y;
  assert.equal(second[2] - second[0], dx);
  assert.equal(second[3] - second[1], dy);
  const distance = Math.abs(dy * (second[0] - x) - dx * (second[1] - y)) / Math.hypot(dx, dy);
  assert.ok(distance - stroke >= 1);
});
