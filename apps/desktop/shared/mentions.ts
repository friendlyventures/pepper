// The editor keeps focus. Call only for unmodified keystrokes outside IME composition.
export function mentionKey(key: string, index: number, count: number) {
  if (count <= 0) return;
  switch (key) {
    case 'ArrowUp': return (index + count - 1) % count;
    case 'ArrowDown': return (index + 1) % count;
    case 'Enter':
    case 'Tab': return 'choose' as const;
    case 'Escape': return 'dismiss' as const;
  }
}

export const mentionRowHeight = 44;
export function mentionPanelHeight(count: number, available: number) {
  // A partial last row hints that the menu scrolls.
  return Math.max(0, Math.min(available, mentionRowHeight * Math.min(count, 4.5) + 8));
}
