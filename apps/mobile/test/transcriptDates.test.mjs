import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateChip, dayTitle, landingDate, pinnedDate, startsNewDay } from '../transcriptDates.ts';

test('a new date fades at its final height as the row opens and the composer shrinks', () => {
  // Text, emoji, media and file rows with different composer collapses.
  for (const [row, dock] of [[72, 50], [142, 50], [464, 164], [110, 185]]) {
    const restingTop = 800 - row - 50;
    let visible = false;
    for (let ms = 0; ms <= 335; ms += 5) {
      const progress = 1 - (1 - ms / 335) ** 3;
      const top = 800 - row * progress - (dock + (50 - dock) * progress);
      const frame = landingDate(row, 50 - dock, progress, ms);
      if (ms < 200) assert.equal(frame.ready, false);
      if (visible) assert.equal(frame.ready, true);
      if (!frame.ready) continue;
      if (!visible) assert.ok(ms < 335);
      visible = true;
      assert.ok(Math.abs(top + frame.translateY - restingTop) < 0.001);
      assert.ok(top <= restingTop + dateChip.gap / 2);
    }
    assert.ok(visible);
  }
});

test('day separators and titles follow local midnight through clock and year changes', t => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => { if (zone) process.env.TZ = zone; else delete process.env.TZ; });
  const early = +new Date(2026, 10, 1, 0, 1);
  const late = +new Date(2026, 10, 1, 23, 59);
  const midnight = +new Date(2026, 10, 2);
  assert.equal(startsNewDay(undefined, early), true);
  assert.equal(startsNewDay(early, late), false);
  assert.equal(startsNewDay(late, midnight), true);
  assert.equal(dayTitle(early, late), 'Today');
  const format = { month: 'long', day: 'numeric' };
  assert.equal(dayTitle(early, midnight), new Date(early).toLocaleDateString(undefined, format));
  const december = +new Date(2026, 11, 31);
  const january = +new Date(2027, 0, 1);
  assert.equal(dayTitle(december, january), new Date(december).toLocaleDateString(undefined, { ...format, year: 'numeric' }));
});

test('a pinned date yields to the next inline separator without overlapping or duplicating it', () => {
  const days = [{ top: -Infinity, stamp: 1 }, { top: 100, stamp: 2 }, { top: 250, stamp: 3 }];
  assert.equal(pinnedDate([], 0), undefined);
  assert.equal(pinnedDate(days.slice(1), 95), undefined);
  assert.deepEqual(pinnedDate(days, 0), { stamp: 1, offset: 0, distance: Infinity });
  for (let top = 100 - dateChip.slot; top < 100 - dateChip.gap; top++) {
    const pinned = pinnedDate(days, top);
    assert.equal(pinned.stamp, 1);
    assert.equal(top + pinned.offset + dateChip.height, 100 - dateChip.gap);
  }
  assert.equal(pinnedDate(days, 100 - dateChip.gap), undefined);
  assert.equal(pinnedDate(days, 100), undefined);
  assert.deepEqual(pinnedDate(days, 100.5), { stamp: 2, offset: 0, distance: 0.5 });
  assert.deepEqual(pinnedDate(days, 400), { stamp: 3, offset: 0, distance: 150 });
});
