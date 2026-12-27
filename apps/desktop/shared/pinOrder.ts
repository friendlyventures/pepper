// A drag opens one slot. Only the neighbors between the source and drop
// point shift. The active pin follows the pointer on both desktops.
export function pinNeighborSlot(index: number, source: number, target: number) {
  if (source < 0 || target < 0) return index;
  if (index > source && index <= target) return index - 1;
  if (index < source && index >= target) return index + 1;
  return index;
}

// A narrow rail is a single column. Down into a short final row lands
// on its last occupied slot, matching a drop in that row's empty space.
export function pinKeyTarget(index: number, key: string, columns: number, count: number): number {
  if (index < 0 || index >= count || columns < 1) return index;
  switch (key) {
    case 'ArrowLeft': return Math.max(0, index - 1);
    case 'ArrowRight': return Math.min(count - 1, index + 1);
    case 'ArrowUp': return index >= columns ? index - columns : index;
    case 'ArrowDown': return (Math.floor(index / columns) + 1) * columns < count
      ? Math.min(index + columns, count - 1) : index;
    default: return index;
  }
}
