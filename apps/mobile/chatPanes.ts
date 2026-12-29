export const avatarRail = 72;

type Window = { width: number; height: number; fontScale: number };
type Insets = { paddingLeft: number; paddingRight: number; fold: { start: number; gap: number } | null };

// Work in the current window, not the physical display. A narrow tablet
// window needs the phone stack even if it was just showing both panes.
export function chatPanes(window: Window, screen: Insets, tablet: boolean) {
  const usable = Math.floor(window.width - screen.paddingLeft - screen.paddingRight);
  const fold = screen.fold;
  if (fold) {
    if (fold.start < 240 || usable - fold.start - fold.gap < 260) return;
    return { preferred: fold.start, gap: fold.gap, fixed: true } as const;
  }
  if (usable < 600 || window.height < (tablet ? 360 : 480) || window.fontScale > 1.5) return;
  // Leave room for the conversation even at the narrowest split. Retain
  // Duo's compact range, and let a landscape tablet show longer previews.
  const maximum = Math.min(usable - 320, tablet ? Math.min(440, Math.floor(usable * 0.48)) : 340);
  const preferred = tablet ? Math.min(maximum, Math.max(300, Math.min(380, Math.round(usable * 0.32)))) : 280;
  return { preferred, minimum: tablet ? 280 : 244, maximum, fixed: false, tablet } as const;
}

export type SidebarBounds = Extract<ReturnType<typeof chatPanes>, { fixed: false }>;

// Older Duo installs stored a single width. Zero follows the window's default.
export function sidebarPreference(value: unknown) {
  const prior = typeof value === 'object' && value !== null;
  const width = prior && 'width' in value ? value.width : value;
  return {
    width: typeof width === 'number' && Number.isFinite(width) && width > avatarRail ? width : 0,
    collapsed: prior && 'collapsed' in value ? value.collapsed === true : value === avatarRail,
  };
}

// A temporary clamp on rotation or resize must not overwrite a wider choice.
export function sidebarWidth(bounds: SidebarBounds, saved?: number) {
  if (saved === avatarRail) return avatarRail;
  if (!saved || !Number.isFinite(saved) || saved < bounds.minimum) return bounds.preferred;
  return Math.min(bounds.maximum, saved);
}

// Keep only the foreground route's scroll position. A previous copy of
// the sidebar may still receive keyboard/layout events during navigation.
export function chatListPosition() {
  let offset: number | undefined;
  let owner: object | undefined;
  return {
    read: () => offset,
    focus(list: object) {
      owner = list;
      return () => { if (owner === list) owner = undefined; };
    },
    scroll(list: object, y: number) {
      if (owner === list) offset = Math.max(0, y);
    },
  };
}
