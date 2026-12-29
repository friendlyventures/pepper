// A native pin can land before FlatList receives a scroll, or without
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

export const emojiPickerHeight = 310;

// Pointer positions include the sidebar. Reserve the taller of the two
// surfaces so expanding the picker never moves the reaction strip.
export function messageMenuLayout(
  pane: { x: number; y: number; width: number; height: number },
  point: { x: number; y: number } | undefined,
  menuHeight: number,
  reactions: boolean,
) {
  const inset = 8;
  const width = Math.min(reactions ? 270 : 294, pane.width - 2 * inset);
  const maxHeight = pane.height - 2 * inset;
  const height = Math.min(maxHeight, Math.max(menuHeight, reactions ? emojiPickerHeight : 0));
  const x = point ? point.x - pane.x : pane.width / 2;
  const y = point ? point.y - pane.y : (pane.height - height) / 2;
  return {
    width, maxHeight,
    left: Math.max(inset, Math.min(x - width / 2, pane.width - width - inset)),
    top: Math.max(inset, Math.min(y, pane.height - height - inset)),
  };
}
