// The draft and transcript share their text wrap width. The list itself
// stays edge to edge so a scroll can start in either margin.
export const maxColumn = 760;
export const pageInset = 14;
// Make use of the gap beside the Duo rail without putting controls under it.
export const railGutter = 2;

// Only use the empty space around Send. Never steal touches from the
// editor, the preview above the button or the Duo rail.
export function sendHitSlop(rail: 'left' | 'right' | undefined, padding: number, preview: boolean) {
  return {
    left: rail === 'left' ? railGutter : 0,
    right: rail === 'left' ? 0 : rail ? railGutter : pageInset,
    top: preview ? 0 : padding, bottom: padding,
  };
}

export function transcriptLayout(width: number, sideRail: boolean) {
  const column = sideRail ? width : Math.min(width, maxColumn);
  return { column, paddingHorizontal: pageInset + (width - column) / 2 };
}

// An Android tray can stay open across rotation and split-window resizing.
// A previous orientation's keyboard height must not displace the composer.
export function attachmentHeights(height: number, layout: string, panel?: { layout: string; size: number }) {
  const keyboard = panel?.layout === layout ? panel.size : 0;
  const expanded = Math.round(height * 0.6);
  // Keep room for two rows of controls above three-button navigation.
  const regular = keyboard || Math.max(168, Math.min(336, Math.round(height * 0.37)));
  return { regular: Math.min(expanded, regular), expanded };
}

// Measured in the chat pane. Reserve one 48dp target for each extra action.
export function libraryLabel(width: number, expanded: boolean, gif: boolean, label: string) {
  if (width < (expanded ? 390 : 340) + (gif ? 54 : 0)) return;
  return width < 460 ? 'Photos' : label;
}
