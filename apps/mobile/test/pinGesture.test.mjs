import assert from 'node:assert/strict';
import test from 'node:test';
import { pinDropZone, pinMoved, pinTarget, unpinLanding } from '../pinGesture.ts';

const stage = { top: 80, left: 10, width: 380, height: 650 };
const grid = { stage, tile: { left: 10, top: 80, width: 121, height: 130 },
  columns: 3, count: 4, diameter: 88, narrow: false, gridBottom: 340, rtl: false, first: true };

test('dragging through the partially filled second row can still reorder or cancel', () => {
  const { edge } = unpinLanding(grid);
  assert.equal(pinDropZone(80, 298, edge, stage), 'pins');
  assert.equal(pinDropZone(80, 344, edge, stage), 'pins');
  assert.equal(pinDropZone(80, 393, edge, stage), 'list');
  for (const [x, y] of [[5, 393], [400, 393], [80, 72], [80, 735]]) {
    assert.equal(pinDropZone(x, y, edge, stage), 'cancel');
  }
});

test('the preview lands at the row avatar after the last pin row collapses', () => {
  const { x, y, scale } = unpinLanding(grid);
  assert.equal(x, 48);
  assert.equal(y - (65 - 11 - 44) * scale, 130 + 11 + 28);
  const previous = { top: 340, height: 93, left: 10, width: 380 };
  const last = unpinLanding({ ...grid, count: 5, previous, first: false, rtl: true });
  assert.equal(last.x, stage.width - x);
  assert.equal(last.y - y, 130 + previous.height);
});

test('drag-unpin keeps the whole chat row aligned after the pin block shrinks', () => {
  for (const width of [72, 280, 380]) {
    const tile = { ...grid.tile, width, height: width === 72 ? 62 : 86 };
    const row = { ...grid, tile, stage: { ...stage, width }, count: 2, gridBottom: stage.top + tile.height * 2 };
    const previous = { ...tile, top: row.gridBottom, height: 92 };
    const { x, y, scale, edge } = unpinLanding({ ...row, first: false, previous });
    assert.equal(x, width / 2);
    assert.equal(y, tile.height * 1.5 + previous.height);
    assert.equal(scale, 1);
    assert.equal(pinDropZone(tile.left + x, row.gridBottom - 1, edge, row.stage), 'pins');
    assert.equal(pinDropZone(tile.left + x, row.gridBottom + 18, edge, row.stage), 'list');
  }
});

test('a stationary hold tolerates finger drift, dragging back never reopens the menu', () => {
  assert.equal(pinMoved(false, 6, 6), false);
  const dragged = pinMoved(false, 8, 8);
  assert.equal(dragged, true);
  assert.equal(pinMoved(dragged, 0, 0), true);
});

test('the highlighted slot stays put near a boundary and follows a centered final row', () => {
  const slots = [
    { x: 0, y: 0, index: 0 }, { x: 100, y: 0, index: 1 }, { x: 200, y: 0, index: 2 },
    { x: 50, y: 125, index: 3 }, { x: 150, y: 125, index: 4 },
  ];
  let current = 0;
  const path = [[52, 0], [56, 0], [48, 0], [138, 100], [61, 115], [0, 0]];
  assert.deepEqual(path.map(([x, y]) => current = pinTarget(slots, x, y, current)), [0, 1, 1, 4, 3, 0]);
});
