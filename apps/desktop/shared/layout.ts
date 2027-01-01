// Presentation identity survives a changed cover photo or acknowledgement.
// Only consult the archive for missing keys: evicting a page isn't deletion.
export function removedRowKeys<T>(before: readonly T[], after: readonly T[], key: (row: T) => string,
  deleted: (row: T) => boolean) {
  const kept = new Set(after.map(key));
  const removed: string[] = [];
  for (const row of before) {
    const id = key(row);
    if (!kept.has(id) && deleted(row)) removed.push(id);
  }
  return removed;
}

// Reserve only the unmounted rows. A rolling average would resize the
// whole spacer every time one tall link or short message comes into view.
export function transcriptMetrics<T>(key: (row: T) => string) {
  const heights = new Map<string, number>();
  let page: readonly T[] | undefined;
  let prefixes: ReadonlyMap<T, number> | undefined;
  let offsets: number[] | undefined;
  return {
    measure(id: string, height: number) {
      if (height <= 0 || heights.get(id) === height) return;
      heights.set(id, height);
      offsets = undefined;
    },
    offsets(rows: readonly T[], extra?: ReadonlyMap<T, number>) {
      // Keep call rows outside message measurements and read receipts.
      if (prefixes !== extra) {
        prefixes = extra;
        offsets = undefined;
      }
      if (page !== rows) {
        page = rows;
        offsets = undefined;
        const retained = new Set(rows.map(key));
        for (const id of heights.keys()) if (!retained.has(id)) heights.delete(id);
      }
      if (!offsets) {
        offsets = [0];
        for (const row of rows) offsets.push(offsets[offsets.length - 1] + (heights.get(key(row)) ?? 64) + (extra?.get(row) ?? 0));
      }
      return offsets;
    },
  };
}

type RowRange = { first: number; end: number };

// Keep a viewport in reserve on each side. Refill in batches so ordinary
// wheel ticks do a few comparisons without scheduling React work.
export function transcriptRange(offsets: readonly number[], current: RowRange, y: number, height: number): RowRange {
  const limit = offsets.length - 1;
  const above = y - offsets[current.first];
  const below = offsets[current.end] - y - height;
  if ((!current.first || above >= height * 0.65) && (current.end === limit || below >= height * 0.65) &&
      above <= height * 3 && below <= height * 3) return current;
  let first = current.first, end = current.end;
  while (first > 0 && offsets[first] > y - height * 1.5) first--;
  while (first < limit && offsets[first + 1] <= y - height * 1.5) first++;
  while (end < limit && offsets[end] < y + height * 2.5) end++;
  while (end > first && offsets[end - 1] >= y + height * 2.5) end--;
  return first === current.first && end === current.end ? current : { first, end };
}

// Prepending at the archive cap also drops rows at the opposite end.
// Keep the mounted identities even when the total count hasn't changed.
export function rebaseTranscript<T>(before: readonly T[], after: readonly T[], current: RowRange, key: (row: T) => string) {
  const span = current.end - current.first;
  const indices = new Map(after.map((row, i) => [key(row), i]));
  // Even if both outer rows were deleted, keep the first surviving
  // message in the same slot. Never expand to the entire replacement.
  let start = current.first;
  for (let i = current.first; i < current.end; i++) {
    const index = indices.get(key(before[i]));
    if (index !== undefined) {
      start += index - i;
      break;
    }
  }
  const first = Math.max(0, Math.min(start, after.length - span));
  return { first, end: Math.min(after.length, first + span) };
}

// A native pin can land before the list receives a scroll, or without
// emitting one at all. Keep the restored page mounted until the recycler
// has observed a scroll for this layout, even if we know the target offset.
export function observedPage(event: {
  contentSize: { height: number }; layoutMeasurement: { height: number };
} | null, sizes: { content: number; viewport: number }) {
  return !!event && sizes.content > 0 && sizes.viewport > 0 &&
    Math.abs(event.contentSize.height - sizes.content) < 1 &&
    Math.abs(event.layoutMeasurement.height - sizes.viewport) < 1;
}

// Only animate while the old and new screens overlap. A longer jump
// replaces the history window and anchors directly to the newest row.
export function canAnimateToLatest(distance: number, viewport: number) {
  return distance > 0 && distance < viewport;
}

// A normal row must be fully exposed. A tall message can never fit, so
// count it when it fills most of the unobstructed reading area.
export function readableRow(y: number, height: number, start: number, end: number) {
  const shown = Math.min(end, y + height) - Math.max(start, y);
  return shown > 0 && shown >= Math.min(height, (end - start) * 0.6);
}

// Place the first unread row below the header, or follow the end if
// everything after it fits. Fabric may measure the row before the page.
// In that case AppKit clamps the offset and syncViewport catches up.
export function restoreOffset(rowTop: number, header: number, { content, viewport }: { content: number; viewport: number }) {
  const top = Math.max(0, rowTop - header);
  return content > 0 ? Math.min(top, Math.max(0, content - viewport)) : top;
}

// Center in the unobstructed transcript. For oversized messages keep the
// beginning readable below the floating header.
export function jumpOffset(row: { y: number; height: number }, viewport: number, top: number, bottom: number) {
  const above = Math.max(0, (viewport - top - bottom - row.height) / 2);
  return Math.max(0, row.y - top - above);
}

// Match the Mac strip. Reserve space for selections before filling gaps
// with regular shortcuts. Overflow stays accessible on the message.
export function reactionChoices(quick: readonly string[], selected: readonly string[]) {
  const extra = selected.filter(emoji => !quick.includes(emoji));
  if (!extra.length) return quick;
  const available = Math.max(0, quick.length - selected.length);
  const rest = quick.filter(emoji => !selected.includes(emoji)).slice(0, available);
  const visible = quick.filter(emoji => selected.includes(emoji) || rest.includes(emoji));
  return [...extra, ...visible].slice(0, quick.length);
}

export const emojiPickerHeight = 310;

// Desktop uses the OS context gesture. Lift immediately from the bubble
// instead of delaying a mouse or keyboard command for a touch hold.
export const messageLift = {
  gap: 8, spring: 0.42, backdrop: 0.2, wave: 0.14, scale: 0.82,
};

// Pointer positions include the sidebar. Reserve the taller of the two
// surfaces where possible to keep the quick strip anchored on expansion.
export function messageMenuLayout(
  pane: { x: number; y: number; width: number; height: number },
  point: { x: number; y: number } | undefined,
  menuHeight: number,
  reactions: boolean,
  bubble?: { left: number; top: number; right: number; bottom: number },
) {
  const inset = 8;
  const width = Math.min(reactions ? 270 : 294, pane.width - 2 * inset);
  let maxHeight = pane.height - 2 * inset;
  const height = Math.min(maxHeight, Math.max(menuHeight, reactions ? emojiPickerHeight : 0));
  const x = point ? point.x - pane.x : pane.width / 2;
  const y = point ? point.y - pane.y : (pane.height - height) / 2;
  let left = x - width / 2;
  let top = y;
  if (bubble) {
    const after = bubble.bottom - pane.y + messageLift.gap;
    const before = bubble.top - pane.y - messageLift.gap;
    const right = bubble.right - pane.x + messageLift.gap;
    const leftEdge = bubble.left - pane.x - messageLift.gap;
    // Prefer directly below the selection. In a wide pane a tall message
    // can stay in view beside the menu. Keep the picker on screen even
    // when the bubble itself fills a compact window.
    if (after + height <= pane.height - inset) top = after;
    else if (before - height >= inset) top = before - height;
    else if (right + width <= pane.width - inset) left = right;
    else if (leftEdge - width >= inset) left = leftEdge - width;
    else {
      // In very short windows scroll actions before covering the text.
      // Keep the reaction strip and at least two rows usable for a photo
      // which by itself takes up almost the entire pane.
      const below = pane.height - after >= before;
      maxHeight = Math.min(maxHeight, Math.max(136, (below ? pane.height - after : before) - inset));
      top = below ? after : before - maxHeight;
    }
  }
  return {
    width, maxHeight,
    left: Math.max(inset, Math.min(left, pane.width - width - inset)),
    top: Math.max(inset, Math.min(top, pane.height - Math.min(height, maxHeight) - inset)),
  };
}
