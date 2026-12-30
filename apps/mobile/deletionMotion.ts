// Rows run newest first. Keep only identifiers and geometry between commits,
// never the body, media or the deleted item itself.
export type DeletionPage = {
  keys: string[];
  starts: boolean[];
  receipt?: string;
  hasNewer: boolean;
};

export type ClosingSpace = { key: number; height: number };

export function removedSpaces(previous: DeletionPage, next: DeletionPage, heights: ReadonlyMap<string, number>,
  dayHeight: number, receiptHeight: number) {
  const spaces = new Map<string, number>();
  const indices = new Map(next.keys.map((key, index) => [key, index]));
  let removed = 0;
  let newer: number | undefined;
  let newerHadDate = false;
  for (const [oldIndex, key] of previous.keys.entries()) {
    const index = indices.get(key);
    if (index === undefined) {
      removed += heights.get(key) ?? 0;
      continue;
    }

    // Only close a hole between surviving neighbors or at the live edge.
    // Moving the history window can also drop an entire run of cells.
    const joined = newer === undefined
      ? !previous.hasNewer && !next.hasNewer && index === 0
      : index === newer + 1;
    if (joined && removed > 0 && heights.has(key)) {
      // A surviving row can inherit the deleted row's label or receipt.
      if (newer !== undefined && next.starts[newer] && !newerHadDate) {
        removed -= dayHeight;
      }
      if (key === next.receipt && key !== previous.receipt) removed -= receiptHeight;
      if (removed > 0) spaces.set(key, removed);
    }
    removed = 0;
    newer = index;
    newerHadDate = previous.starts[oldIndex];
  }
  return spaces;
}
