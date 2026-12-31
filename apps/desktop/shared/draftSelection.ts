import type { Draft } from './composer';

type Range = { start: number; end: number };
type Drafts = Map<string, Draft>;

// Selection belongs to this window, not to the draft synced across devices.
// The draft map survives a compact pane replacement, but not logout.
const selections = new WeakMap<Drafts, Map<string, Range & { text: string }>>();

export function rememberSelection(drafts: Drafts, peer: string, text: string, range?: Range) {
  const positions = selections.get(drafts) ?? new Map<string, Range & { text: string }>();
  positions.delete(peer);
  if (!text || !range || range.start < 0 || range.end < range.start ||
      range.end > text.length || range.start === text.length) return;
  positions.set(peer, { text, start: range.start, end: range.end });
  if (positions.size > 16) positions.delete(positions.keys().next().value!);
  selections.set(drafts, positions);
}

export function restoredSelection(drafts: Drafts, peer: string, text: string): Range {
  const positions = selections.get(drafts);
  const saved = positions?.get(peer);
  if (saved?.text === text) return { start: saved.start, end: saved.end };
  positions?.delete(peer);
  return { start: text.length, end: text.length };
}
