// In an inverted list, increasing contentOffset.y moves messages down.
// Only accumulate movement while the person is scrolling. Relayouts, page
// loads and restoring a position deep in history aren't gestures.
export const headerTravel = 58;

export type HeaderFrame = {
  y: number;
  scrollStart: number | null;
  keyboard: { open: number; height: number } | 'dismissed' | null;
};

export function nextHeaderLift(lift: number, frame: HeaderFrame, previous: HeaderFrame | null) {
  'worklet';
  const keyboard = frame.keyboard === 'dismissed' ? null : frame.keyboard;
  const last = previous?.keyboard === 'dismissed' ? null : previous?.keyboard;
  if (!previous || (frame.y <= 0 && !keyboard)) return 0;
  const from = previous.scrollStart !== null ? previous.y : frame.scrollStart;
  const scroll = from === null ? 0 : Math.max(0, frame.y) - Math.max(0, from);
  // Clamp the accumulated distance, not the input. Once hidden, even a
  // small reversal should immediately bring the controls back into view.
  const pull = keyboard ? (last?.height ?? keyboard.open) - keyboard.height
    : last ? last.height - (frame.keyboard === 'dismissed' ? 0 : last.open) : 0;
  // Only the live edge forces the title back when the keyboard leaves.
  const limit = keyboard && frame.y <= 0 ? Math.min(headerTravel, keyboard.height) : headerTravel;
  return Math.max(0, Math.min(limit, lift + scroll + pull));
}
