import assert from 'node:assert/strict';
import test from 'node:test';

import { attachmentHeights, libraryLabel, maxColumn, pageInset, sendHitSlop, transcriptLayout } from '../conversationLayout.ts';

test('Send takes the outer gutter and vertical padding without overlapping the text or the Duo rail', () => {
  assert.deepEqual(sendHitSlop(undefined, 6, false), { left: 0, right: pageInset, top: 6, bottom: 6 });
  assert.deepEqual(sendHitSlop('left', 6, false), { left: 2, right: 0, top: 6, bottom: 6 });
  assert.deepEqual(sendHitSlop('right', 6, false), { left: 0, right: 2, top: 6, bottom: 6 });
  for (const rail of [undefined, 'left', 'right']) {
    assert.equal(sendHitSlop(rail, 6, true).top, 0, 'the preview retains its own taps');
  }
});

test('a resized pane keeps the outgoing landing and draft at the same wrap width', () => {
  for (const pane of [320, 477.5, 750, 920, 1224]) {
    const { column, paddingHorizontal } = transcriptLayout(pane, false);
    const draft = Math.min(pane, maxColumn) - 2 * pageInset;
    assert.equal(pane - 2 * paddingHorizontal, draft);
    assert.equal(column - 2 * pageInset, draft);
  }
  // The Duo rail already supplies its own protected margins.
  assert.equal(transcriptLayout(850, true).paddingHorizontal, pageInset);
});

test('the expanded attachment row keeps its six icons when the pane narrows', () => {
  const label = 'Photos & videos';
  assert.equal(libraryLabel(760, true, true, label), label);
  assert.equal(libraryLabel(400, false, true, label), 'Photos');
  assert.equal(libraryLabel(400, true, true, label), undefined);
  assert.equal(libraryLabel(320, true, true, label), undefined);
});

test('an open Android picker follows window resize and reuses the keyboard height only on return', () => {
  const panel = { layout: '800x1280', size: 410 };
  const portrait = attachmentHeights(1280, panel.layout, panel);
  assert.equal(portrait.regular, 410);
  const split = attachmentHeights(360, '720x360', panel);
  assert.equal(split.regular, attachmentHeights(360, '720x360').regular);
  assert.ok(split.regular < split.expanded && 360 - split.expanded >= 140);
  assert.deepEqual(attachmentHeights(1280, panel.layout, panel), portrait);
});
