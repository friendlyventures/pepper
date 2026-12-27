export const dateChip = {
  height: 22, gap: 12, slot: 34, fadeThreshold: 17,
  lingerMs: 300, fadeInMs: 300, fadeOutMs: 400,
} as const;

// In an inverted transcript, opening the row raises its top while collapsing
// the composer lowers it. Cancel only this send's remaining travel. Wait for
// the entire pill to fit inside the row's clip before starting the fade.
export function landingDate(row: number, dockDelta: number, progress: number, elapsed: number) {
  'worklet';
  const translateY = (row + dockDelta) * (progress - 1);
  return { translateY, ready: elapsed >= 215 && -translateY <= dateChip.gap / 2 };
}

function sameDay(a: Date, b: Date) {
  return a.getDate() === b.getDate() && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
}

export function startsNewDay(previous: number | undefined, timestamp: number) {
  return previous === undefined || !sameDay(new Date(previous), new Date(timestamp));
}

export function dayTitle(timestamp: number, now = Date.now()) {
  const day = new Date(timestamp);
  const today = new Date(now);
  if (sameDay(day, today)) return 'Today';
  return day.toLocaleDateString(undefined, {
    month: 'long', day: 'numeric', year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
}

// Natural pill tops in visual order, in the same coordinates as pinTop.
// A page beginning mid-day can supply -Infinity for its first separator.
// Inline pills own the line itself. Clip the floating chip above that line
// as the next separator pushes it out. The first half-slot of travel
// (distance < fadeThreshold) remains visible even when scrolling stops.
export function pinnedDate(days: readonly { stamp: number; top: number }[], pinTop: number) {
  'worklet';
  let lo = 0, hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (days[mid].top < pinTop) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return;
  const next = days[lo];
  const offset = next ? Math.min(0, next.top - pinTop - dateChip.slot) : 0;
  if (offset <= -dateChip.height) return;
  const day = days[lo - 1];
  return { stamp: day.stamp, offset, distance: pinTop - day.top };
}
