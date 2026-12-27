import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextHeaderLift } from '../headerMotion.ts';

function transcript() {
  let previous = null;
  let lift = 0;
  return (y, scrollStart = null, pull = 0) => {
    const keyboard = pull === 300 ? 'dismissed' : pull ? { open: 300, height: 300 - pull } : null;
    const frame = { y, scrollStart, keyboard };
    lift = nextHeaderLift(lift, frame, previous);
    previous = frame;
    return lift;
  };
}

test('pulling the keyboard takes over from scrolling and retraces the last 58 points', () => {
  const frame = transcript();
  frame(0);
  // Approximate Duo capture: the first 13 points move just the transcript.
  assert.equal(frame(8, 0), 8);
  assert.equal(frame(13, 0, 21), 34);
  assert.equal(frame(13, 0, 73), 58);
  assert.equal(frame(13, 0, 33), 18);
  assert.equal(frame(13, 0, 16), 1);
  assert.equal(frame(13, 0, 15), 0);
  assert.equal(frame(13, 0), 0);
});

test('restoring history shows the header, and reversing a long scroll reveals it immediately', () => {
  const frame = transcript();
  frame(0);
  assert.equal(frame(750), 0);
  assert.equal(frame(760, 750), 10);
  assert.equal(frame(831, 750), 58);
  assert.equal(frame(831), 58);
  assert.equal(frame(830, 831), 57);
  assert.equal(frame(777, 831), 4);
  assert.equal(frame(773, 831), 0);
  assert.equal(frame(773, null, 280), 58);
  assert.equal(frame(773, null, 300), 58);
  assert.equal(frame(773), 58);
});

test('composer-only cancellation restores the original position and a full dismissal settles at the live edge', () => {
  const frame = transcript();
  frame(0);
  assert.equal(frame(0, null, 27), 27);
  assert.equal(frame(0, null, 8), 8);
  assert.equal(frame(0), 0);
  assert.equal(frame(0, null, 180), 58);
  assert.equal(frame(0, null, 270), 30);
  assert.equal(frame(0, null, 300), 0);
  assert.equal(frame(-8, 0), 0);
  assert.equal(frame(0, -8), 0);
});
