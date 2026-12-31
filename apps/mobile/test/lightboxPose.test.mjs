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
        const { tx, ty, scale } = pose;
        near(width / 2 + tx, from.x + (width / 2 - from.x) * p);
        near(height / 2 + ty, from.y + (height / 2 + drag - from.y) * p);
        if (step === 20) {
          near(scale * pose.zoom, 1);
        } else {
          near(pose.width * scale, from.w + (w - from.w) * p);
          near(pose.height * scale, from.h + (h - from.h) * p);
          near(pose.left, width / 2 + tx - pose.width * scale / 2);
          near(pose.bottom, height / 2 + ty + pose.height * scale / 2);
          near(Math.min(w / pose.width, h / pose.height), 1);
        }
      }
    }
  }
});

test('zoom keeps its pan when settled or fading back without an available thumbnail', () => {
  for (const from of [null, { x: 120, y: 140, w: 160, h: 180 }]) {
    const pose = lightboxPose(from, from ? 1 : 0.3, 393, 852, 393, 500, 2.5, -64, 75);
    assert.equal(pose.zoom * pose.scale, 2.5);
    assert.equal(pose.panX, -64);
    assert.equal(pose.panY, 75);
  }
});

test('dragging and returning keep circular corners, including the join above a caption', () => {
  const from = { x: 160, y: 402, w: 292, h: 193 };
  const radius = (y, p, target) => {
    const pose = lightboxPose(from, p, 466, 678, 466, 308, 1, 0, y);
    return pose.round * target * pose.scale;
  };
  for (const target of [18, 4, 6, 0]) {
    for (const drag of [-140, 0, 140]) {
      near(radius(0, 1, target), 0);
      const release = radius(drag, 1, target);
      if (target && drag) {
        assert.ok(radius(drag / 2, 1, target) > 0);
        assert.ok(radius(drag / 2, 1, target) < release && release < target);
      }
      near(radius(drag, 1 - 1e-8, target), release);
      near(radius(drag, 0.5, target), (target + release) / 2);
      near(radius(drag, 0, target), target);
    }
  }
});
