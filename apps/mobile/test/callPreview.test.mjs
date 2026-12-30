import assert from 'node:assert/strict';
import test from 'node:test';
import { cameraFit, clampPoint, cornerPoint, nearestCorner, previewSize } from '../callPreview.ts';

test('a remote camera fits on rotation and before the first frame has arrived', () => {
  const window = { width: 375, height: 512 };
  assert.equal(cameraFit(window), 'contain');
  assert.equal(cameraFit(window, 720, 960), 'cover');
  assert.equal(cameraFit(window, 1920, 1080), 'contain');
  assert.equal(cameraFit({ width: 844, height: 475 }, 1920, 1080), 'cover');
});

test('a drag past an edge snaps to the closest clear corner and survives rotation', () => {
  const upright = { width: 365, height: 548 };
  const tile = previewSize(upright);
  const drag = clampPoint(upright, tile, { x: 10, y: 1000 });
  assert.equal(drag.y + tile.height, upright.height);
  const selected = nearestCorner(upright, tile, drag);
  assert.equal(selected, 'bottomLeft');

  for (const stage of [{ width: 722, height: 154 }, { width: 280, height: 105 }, { width: 64, height: 48 }]) {
    const next = previewSize(stage, true);
    const restored = cornerPoint(stage, next, selected);
    assert.equal(restored.x, 0);
    assert.equal(restored.y + next.height, stage.height);
    assert.ok(restored.y >= 0 && next.width <= stage.width);
    assert.ok(next.height >= 48 && next.width >= 48);
  }
});

test('all four destinations remain distinct in a narrow pane while a collapsed pane has no tile', () => {
  const stage = { width: 215, height: 184 };
  const tile = previewSize(stage);
  for (const [x, y, expected] of [
    [-30, -50, 'topLeft'], [153, 6, 'topRight'], [27, 110, 'bottomLeft'], [225, 194, 'bottomRight'],
  ]) {
    const corner = nearestCorner(stage, tile, clampPoint(stage, tile, { x, y }));
    assert.equal(corner, expected);
    const point = cornerPoint(stage, tile, corner);
    assert.deepEqual(clampPoint(stage, tile, point), point);
  }
  assert.deepEqual(previewSize({ width: -24, height: -24 }, true), { width: 0, height: 0 });
});
