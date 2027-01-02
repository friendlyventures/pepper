import type { BotBlock } from './botBlock';

type Button = Extract<BotBlock, { type: 'button' }>;
type Section = Extract<BotBlock, { type: 'section' }>;
type Lane = 'primary' | 'secondary';
type Grid = { caption?: BotBlock; tiles: Button[] };
type Board = { primary: Grid; secondary: Grid; shelves: { section: Section; tiles: Button[] }[] };

// Opt-in, bounded layout. Never infer intent from a label, checked state,
// color or position. Unsupported layouts keep normal invocation semantics.
function tiles(block: BotBlock, style?: Lane): Button[] | undefined {
  if (block.type !== 'grid' || block.browse || !block.blocks.length) return;
  if (block.blocks.every((b): b is Button => b.type === 'button' && !!b.tile &&
      b.style === style && !b.disabled && !b.confirm &&
      b.tile.move === (style === 'primary' ? 'secondary' : 'primary'))) {
    return block.blocks;
  }
}

function board(blocks: BotBlock[]): Board | undefined {
  if (blocks[0]?.type !== 'quickAdd' || !blocks[0].collection?.moves) return;
  const result: Board = { primary: { tiles: [] }, secondary: { tiles: [] }, shelves: [] };
  let caption: BotBlock | undefined;
  for (const b of blocks.slice(1)) {
    if (b.type === 'section' && b.blocks.length === 1) {
      const cells = tiles(b.blocks[0]);
      if (!cells) return;
      result.shelves.push({ section: b, tiles: cells });
    } else if (result.shelves.length) return;
    else if (b.type === 'text' && b.style === 'caption' && !caption) caption = b;
    else {
      const first = b.type === 'grid' && b.blocks[0];
      if (!first || first.type !== 'button' || (first.style !== 'primary' && first.style !== 'secondary')) return;
      const cells = tiles(b, first.style);
      if (!cells || result[first.style].tiles.length || result.secondary.tiles.length) return;
      result[first.style] = { caption, tiles: cells };
      caption = undefined;
    }
  }
  // A lone caption in an empty board is the empty-state hint.
  if (caption && (result.primary.tiles.length || result.secondary.tiles.length)) return;
  // The wire permits the same action in two buttons. Such a board
  // cannot identify the source cell unequivocally.
  const ids = new Set<string>();
  for (const grid of [result.primary, result.secondary, ...result.shelves]) {
    for (const tile of grid.tiles) {
      if (ids.has(tile.actionId)) return;
      ids.add(tile.actionId);
    }
  }
  return result;
}

export function moveTile(blocks: BotBlock[], actionId: string) {
  const layout = board(blocks);
  if (!layout) return;
  for (const lane of [layout.primary, layout.secondary, ...layout.shelves]) {
    const tile = lane.tiles.find(b => b.actionId === actionId);
    if (tile) return tile;
  }
}

// A queued tap can cross an unrelated repaint, never a change of identity,
// control, displayed value or requested operation.
export function sameTile(a: Button, b?: Button) {
  // Decorative masks may be omitted on a bigger repaint.
  return b && a.actionId === b.actionId && a.style === b.style && a.label === b.label &&
    a.tile?.move === b.tile?.move && a.tile?.detail === b.tile?.detail && a.tile?.checked === b.tile?.checked;
}

// Local-only busy state. No wire flag can impersonate an in-flight move.
const pending = new WeakSet<BotBlock>();
export function isMovingTile(block: BotBlock) {
  return pending.has(block);
}

// Presentation only. No new action or edit capability exists until the
// worker publishes the next revision with a fresh id.
export function previewMoves(blocks: BotBlock[], moves: Button[]): BotBlock[] {
  if (!moves.length) return blocks;
  const layout = board(blocks);
  if (!layout) return blocks;
  const moving = new Set(moves.map(b => b.actionId));
  const keep = (b: Button) => !moving.has(b.actionId);
  const primary = layout.primary.tiles.filter(keep);
  const secondary = layout.secondary.tiles.filter(keep);
  for (const button of moves) {
    const checked = button.style === 'primary';
    const tile = { ...button.tile, checked, edit: undefined, move: undefined };
    const preview: Button = { ...button, tile, disabled: true, style: checked ? 'secondary' : 'primary' };
    pending.add(preview);
    if (checked) secondary.unshift(preview);
    else {
      // Insert after peers with the same order. This also works on
      // successive previews while an earlier move is being confirmed.
      const order = tile.order;
      const at = order === undefined ? -1 : primary.findIndex(b => (b.tile?.order ?? Infinity) > order);
      if (at < 0) primary.push(preview);
      else primary.splice(at, 0, preview);
    }
  }
  const result: BotBlock[] = [blocks[0]];
  function append(cells: Button[], caption?: BotBlock) {
    if (!cells.length) return;
    if (caption) result.push(caption);
    result.push({ type: 'grid', blocks: cells });
  }
  append(primary, layout.primary.caption);
  // A worker omits empty grids. Supply their opt-in caption on the very
  // first move, so confirmation doesn't shift the grid underneath a tap.
  const caption = blocks[0].type === 'quickAdd' && blocks[0].collection?.secondaryCaption;
  append(secondary, layout.secondary.caption ?? (caption
    ? { type: 'text', style: 'caption', text: caption } : undefined));
  for (const { section, tiles } of layout.shelves) {
    const cells = tiles.filter(keep);
    if (cells.length) result.push({ ...section, blocks: [{ type: 'grid', blocks: cells }] });
  }
  return result;
}
