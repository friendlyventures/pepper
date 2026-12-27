// Batch the receipts, not the visibility checks. A whole page can pass
// through the viewport and unmount before a scroll ever comes to rest.
export function readWindow(collect: (ids: Set<string>, settled: boolean) => void, report: (ids: string[]) => void) {
  const exposed = new Set<string>();
  const recent = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let jumping = false;
  let disposed = false;

  function flush() {
    if (!exposed.size) return;
    // Keep only the last batch for de-duplication. Never retain IDs for
    // every page in a long session. SQLite guards reads across sessions.
    const ids = Array.from(exposed).filter(id => !recent.has(id));
    recent.clear();
    exposed.forEach(id => recent.add(id));
    exposed.clear();
    if (ids.length) report(ids);
  }

  function schedule() {
    if (disposed) return;
    // Give new layouts time to settle. Only debounce programmatic jumps.
    if (jumping) {
      clearTimeout(timer);
      timer = undefined;
    }
    timer ??= setTimeout(() => {
      timer = undefined;
      jumping = false;
      collect(exposed, true);
      flush();
    }, 300);
  }

  function scroll() {
    if (!jumping) collect(exposed, false);
    schedule();
  }

  // The frames between the ends of a programmatic jump aren't reading.
  function jump() {
    jumping = true;
    schedule();
  }

  function dispose() {
    disposed = true;
    clearTimeout(timer);
    // Persist rows already seen before a route/focus change. Don't measure
    // the new chat or anything behind an overlay during cleanup.
    flush();
  }

  return { schedule, scroll, jump, dispose };
}

type Bounds = { top: number; bottom: number; height: number };
type Bubble = { getBoundingClientRect(): Bounds };

// Viewability tokens save work during a fling but FlatList needn't refresh
// them on focus or when a preview becomes a real message in the same cell.
export function collectVisible(exposed: Set<string>, candidates: Iterable<string>, members: Map<string, string[]>,
  bubbles: Map<string, Bubble>, top: number, end: number) {
  if (top >= end) return;
  for (const key of candidates) {
    const ids = members.get(key);
    if (!ids || ids.every(member => exposed.has(member))) continue;
    const body = bubbles.get(key)?.getBoundingClientRect();
    if (!body?.height) continue;
    const overlap = Math.min(end, body.bottom) - Math.max(top, body.top);
    if (overlap > 0 && overlap >= Math.min(body.height - 1, (end - top) * 0.6)) ids.forEach(member => exposed.add(member));
  }
}

// Inverted list offsets increase as the row moves *down* the screen.
// Zero is the live edge. Don't leave empty space after a short unread run.
export function unreadOffset(offset: number, markerTop: number, headerBottom: number) {
  return Math.max(0, offset + headerBottom + 6 - markerTop);
}
