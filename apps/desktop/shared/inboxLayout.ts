import { isSettingsSection, type SettingsSection } from '../../mobile/settingsSections.ts';

export const rowHeight = 60;
export const railWidth = 78;
export const sheetLayout = {
  maxWidth: 460, maxHeight: 600, margin: 16, radius: 20, barHeight: 52, button: 32,
  compactWidth: 440, compactHeight: 430,
} as const;
const percent = 30;
export const splitSidebar = { width: `${percent}%`, minWidth: 242, maxWidth: 314 } as const;

export function windowMode(width: number) {
  return width >= 680 ? 'wide' : width >= 440 ? 'compact' : 'single';
}

// Keep the same portrait size and center spacing regardless of pin count.
// Reserve both 6pt list gutters and the divider before fitting columns.
export function pinGrid(width: number, rows = false) {
  const available = Math.max(90, width - 13);
  // Keep a single reorder surface in both layouts. A row occupies the
  // whole sidebar so its drag target, keyboard step and scroll offset agree.
  if (rows) return { columns: 1, stride: available, height: rowHeight, size: 44 };
  const columns = available < 270 ? 2 : Math.max(3, Math.floor(available / 121));
  // Full pins use an 83pt portrait on 114pt centers. Keep compact sidebars
  // responsive without changing the column count or the small rail avatars.
  const stride = Math.min(114, Math.floor(available / columns));
  const size = Math.min(83, Math.floor(width * 0.23 + 8), stride - 16);
  return { columns, stride, size, height: size + 38 };
}

export function inboxLayout(mode: ReturnType<typeof windowMode>, hidden: boolean, hasDetail: boolean, searching: boolean) {
  if (mode === 'wide' && !hidden) return 'split';
  if (searching || !hasDetail) return 'list';
  return mode === 'compact' && !hidden ? 'rail' : 'detail';
}

// Keep the origin in the route itself. Opening My Profile from the menu
// should never inherit the Back destination of an earlier Settings visit.
export type AccountPanel = 'settings' | 'profile' | 'settingsProfile' | 'contactInvitations' | SettingsSection;

export function accountNavigation(page: string | null) {
  const parent = page === 'settingsProfile' || page === 'contactInvitations' || isSettingsSection(page)
    ? 'settings' as const : null;
  return {
    parent,
    retainChat: page === 'contacts' || page === 'settings' || page === 'profile' || page === 'news' || page === 'requests' || !!parent,
  };
}

export function sidebarWidth(width: number, split: boolean) {
  return split ? Math.max(splitSidebar.minWidth, Math.min(splitSidebar.maxWidth, width * percent / 100)) : width;
}

const narrowListWidth = 345;
const narrowSplitWidth = 940;

export function filterLayout(width: number, split: boolean, scoped: boolean) {
  if (split && !scoped && width < narrowSplitWidth) return 'rows';
  return split || width < narrowListWidth ? 'compact' : 'regular';
}

// Native layout sizes the panes continuously. Invalidate the shell only when the
// navigation mode, search controls or actual pin geometry changes.
export function inboxWidthChanged(before: number, after: number, split: boolean, pins: boolean) {
  if (windowMode(before) !== windowMode(after) || (before < narrowListWidth) !== (after < narrowListWidth) ||
      (before < narrowSplitWidth) !== (after < narrowSplitWidth)) return true;
  if (!pins) return false;
  const a = pinGrid(sidebarWidth(before, split));
  const b = pinGrid(sidebarWidth(after, split));
  return a.columns !== b.columns || a.size !== b.size || a.stride !== b.stride;
}

export const chatSearchBar = { height: 36, gap: 6, action: 28, margin: 10 } as const;

// The Chats bar takes the place of its heading during global search.
// Chat-specific Find and the compact icon rail keep their own controls.
export const inboxSearchBar = { height: 44, heading: 52, gap: 8, duration: 260 } as const;
// Start and dismiss at the first chat, below the scrollable search field.
export const searchRowHeight = inboxSearchBar.height + inboxSearchBar.gap;

// Keep recent conversations directly beneath an empty field. Let people
// browse all media, files or links without first entering a query.
export function inboxFilters(query: string, filter: string, expanded: boolean) {
  return !!query.trim() || filter !== 'all' || expanded;
}
