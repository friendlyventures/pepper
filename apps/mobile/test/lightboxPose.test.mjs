import assert from 'node:assert/strict';
import test from 'node:test';
import { lightboxPose } from '../lightboxPose.ts';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.00001, actual + ' ≠ ' + expected);

test('the lightbox keeps the image undistorted from a cropped thumbnail to full size, and back from a drag', () => {
  for (const [width, height, w, h] of [[466, 678, 466, 621], [390, 844, 390, 120], [1024, 768, 256, 768]]) {
    const from = { x: width - 80, y: 100, w: 130, h: 130 };
    for (const drag of [0, 120]) {
      for (let step = 0; step <= 20; step++) {
        const p = step / 20;
        const pose = lightboxPose(from, p, width, height, w, h, 1, 0, drag);
        const { tx, ty, sx, sy, imageX, imageY } = pose;
        // Composite the outer mask and inner photo exactly as the viewer does.
        near(sx * imageX, sy * imageY);
        near(width / 2 + tx, from.x + (width / 2 - from.x) * p);
        near(height / 2 + ty, from.y + (height / 2 + drag - from.y) * p);
        if (step === 20) {
          near(sx * imageX, 1);
          near(sy * imageY, 1);
        } else {
          near(width * sx, from.w + (w - from.w) * p);
          near(height * sy, from.h + (h - from.h) * p);
          near(pose.left, width / 2 + tx - width * sx / 2);
          near(pose.bottom, height / 2 + ty + height * sy / 2);
          near(Math.min(imageX * w / width, imageY * h / height), 1);
        }
      }
    }
  }
});

test('zoom keeps its pan when settled or fading back without an available thumbnail', () => {
  for (const from of [null, { x: 120, y: 140, w: 160, h: 180 }]) {
    const pose = lightboxPose(from, from ? 1 : 0.3, 393, 852, 393, 500, 2.5, -64, 75);
    assert.equal(pose.imageX, 2.5);
    assert.equal(pose.imageY, 2.5);
    assert.equal(pose.panX, -64);
    assert.equal(pose.panY, 75);
  }
});
