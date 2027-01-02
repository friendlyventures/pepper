import { useMemo, useRef, useState } from 'react';

import { returnAction, linkHost, type ActionTile, type BotBlock, type TileEdit } from './botBlock';
import { groceryMask } from './groceryCatalog';

type Button = Extract<BotBlock, { type: 'button' }>;
export type BotBlocksProps = {
  blocks: BotBlock[];
  /** The host freezes the baseline on entry, even while seen receipts advance. */
  seenCursor?: number;
  pending?: boolean;
  disabled?: boolean;
  onEdit?: (label: string, edit: TileEdit, restoreFocus?: () => void) => void;
  onAction: (actionId: string, fields: Record<string, string>) => void | Promise<unknown>;
  onLink: (url: string) => void | Promise<unknown>;
};

// Live sheets can replace their controls in place. Keep drafts through
// display-only refreshes, but never reuse them with a different form or
// submit action. A sheet with no fields keeps its disclosure state.
export function useBotFormKey(blocks: BotBlock[]) {
  return useMemo(() => {
    const inputs: BotBlock[] = [];
    const actions: string[] = [];
    function visit(items: BotBlock[]) {
      for (const item of items) {
        if ('blocks' in item) visit(item.blocks);
        else if ('id' in item && item.type !== 'segments' && item.type !== 'quickAdd') inputs.push(item);
        else if (item.type === 'button' && !item.tile) actions.push(item.actionId);
      }
    }
    visit(blocks);
    return inputs.length ? JSON.stringify([inputs, actions]) : '';
  }, [blocks]);
}

function fields(blocks: BotBlock[]): [string, string][] {
  return blocks.flatMap((block): [string, string][] => {
    if ('blocks' in block) return fields(block.blocks);
    if (block.type === 'input') return [[block.id, block.value ?? '']];
    if (block.type === 'toggle') return [[block.id, String(!!block.value)]];
    if (block.type === 'choice' && block.value) return [[block.id, block.value]];
    return [];
  });
}

function validate(blocks: BotBlock[], values: Map<string, string>): string | undefined {
  for (const block of blocks) {
    if ('blocks' in block) {
      const problem = validate(block.blocks, values);
      if (problem) return problem;
    } else if (block.type === 'input') {
      const value = values.get(block.id) ?? '';
      if (block.required && !value.trim()) return 'Fill in “' + block.label + '”.';
      if (value.includes('\0')) return 'Remove unsupported characters from “' + block.label + '”.';
      if (new TextEncoder().encode(value).length > 4096) return 'Shorten “' + block.label + '”.';
    }
  }
}

export function useBotBlocks({ blocks, onEdit, onAction, onLink, disabled, pending, seenCursor }: BotBlocksProps) {
  const [values, setValues] = useState(() => new Map(fields(blocks)));
  const [review, setConfirming] = useState<{ path: string; button: Button }>();
  const confirming = (path: string, button: Button) =>
    review?.path === path && JSON.stringify(review.button) === JSON.stringify(button);
  const [issue, setIssue] = useState<{ path: string; message: string }>();
  const [busy, setBusy] = useState<string>();
  const [slowTile, setSlowTile] = useState<string>();
  const lock = useRef(false);
  const blocked = !!(busy || pending || disabled);

  // The app may shed artwork to keep actions in a large view. Restore
  // only missing art or a matching placeholder initial, for display only.
  const grocery = blocks[0]?.type === 'quickAdd' && /^catalog\.grocery\.v1\..+/.test(blocks[0].id);
  function tileArt({ tile = {}, label }: Button): ActionTile {
    if (!grocery || tile.mask || tile.image) return tile;
    if (tile.icon && (!/^\p{L}$/u.test(tile.icon) ||
        tile.icon.toUpperCase() !== label.trim()[0]?.toUpperCase())) return tile;
    const mask = groceryMask(label);
    return mask ? { ...tile, icon: undefined, mask } : tile;
  }

  function set(id: string, value: string) {
    if (blocked || lock.current) return;
    setIssue(undefined);
    setConfirming(undefined);
    setValues(old => new Map(old).set(id, value));
  }

  async function press(path: string, block: Button | Extract<BotBlock, { type: 'link' }>) {
    if (blocked || lock.current) return;
    setIssue(undefined);
    if (block.type === 'button') {
      if (block.disabled) return;
      const problem = validate(blocks, values);
      if (problem) return setIssue({ path, message: problem });
      if ((block.confirm || block.style === 'destructive') && !confirming(path, block)) return setConfirming({ path, button: block });
    } else if (!linkHost(block.url)) return;
    setConfirming(undefined);
    lock.current = true;
    setBusy(path);
    // Lock immediately, but avoid flashing progress on a fast tile update.
    const timer = block.type === 'button' && block.tile
      ? setTimeout(() => setSlowTile(block.actionId), 350) : undefined;
    try {
      if (block.type === 'button') await onAction(block.actionId, Object.fromEntries(values));
      else await onLink(block.url);
    } catch {
      setIssue({ path, message: block.type === 'link' ? 'Couldn’t open the link.' : 'Couldn’t complete this action.' });
    } finally {
      clearTimeout(timer);
      setSlowTile(undefined);
      lock.current = false;
      setBusy(undefined);
    }
  }
  const isNew = (since?: number) => seenCursor !== undefined && since !== undefined && since > seenCursor;
  function submitInput(input: Extract<BotBlock, { type: 'input' }>) {
    const action = returnAction(blocks, input);
    if (action) void press(String(blocks.indexOf(action)), action);
  }
  return { values, set, tileArt, onEdit, submitInput, press, isNew, confirming, cancel: () => setConfirming(undefined), issue, blocked, busy,
    updating: !!(pending || busy), slowTile };
}

export type BotForm = ReturnType<typeof useBotBlocks>;

// Keep local display choices out of the form payload. Reordering options or
// refreshing the data preserves the chosen panel. Removal resets it once.
export function useBotSegments({ options }: Extract<BotBlock, { type: 'segments' }>) {
  const [id, select] = useState(options[0].id);
  const panel = options.find(option => option.id === id) ?? options[0];
  if (panel.id !== id) select(panel.id);
  function move(index: number, key: string) {
    const count = options.length;
    const next = key === 'Home' ? 0 : key === 'End' ? count - 1 :
      key === 'ArrowRight' ? (index + 1) % count : key === 'ArrowLeft' ? (index + count - 1) % count : undefined;
    if (next !== undefined) select(options[next].id);
    return next;
  }
  return { panel, select, move };
}

// Filtering is a local presentation preference. Keep the original path for
// validation, pending feedback and explicit confirmation of the exact button.
export function useTileGrid(cells: BotBlock[], path: string) {
  const [query, setQuery] = useState('');
  const [list, setList] = useState(false);
  const needle = query.trim().toLocaleLowerCase();
  const visible = cells.flatMap((button, i) => {
    if (button.type !== 'button' || !button.tile) return [];
    const { label, tile } = button;
    if (needle && !(label + ' ' + (tile.detail ?? '')).toLocaleLowerCase().includes(needle)) return [];
    // A shared list can repaint between pointer down and up. Retire the
    // control if a different action or item took over the same cell.
    const key = JSON.stringify([i, button.actionId, label, tile.detail, tile.checked, tile.edit]);
    return [{ button, path: path + '.' + i, key }];
  });
  return { visible, query, setQuery, list, setList };
}

export function isTileGrid(block: BotBlock): block is { type: 'grid'; browse?: string; blocks: Button[] } {
  return block.type === 'grid' && block.blocks.every(child => child.type === 'button' && !!child.tile);
}

// Group adjacent tile disclosures without changing their original action paths.
// Match by label so inserting a grid above them keeps the same disclosure open.
type Shelf = Extract<BotBlock, { type: 'section' }>;
type BlockRow = { block: BotBlock; index: number; gridCaption: boolean }
  | { shelves: { block: Shelf; index: number; key: string }[]; key: string };

export function blockRows(blocks: BotBlock[]) {
  const rows: BlockRow[] = [];
  let groups = 0;
  const names = new Map<string, number>();
  blocks.forEach((block, index) => {
    if (block.type === 'section' && block.blocks.length === 1 && isTileGrid(block.blocks[0])) {
      const last = rows[rows.length - 1];
      const occurrence = names.get(block.label) ?? 0;
      names.set(block.label, occurrence + 1);
      const shelf = { block, index, key: JSON.stringify([block.label, occurrence]) };
      if (last && 'shelves' in last) last.shelves.push(shelf);
      else rows.push({ shelves: [shelf], key: 'shelves:' + groups++ });
    } else {
      const next = blocks[index + 1];
      rows.push({ block, index, gridCaption: block.type === 'text' && block.style === 'caption' && !!next && isTileGrid(next) });
    }
  });
  return rows;
}

// A common zero line preserves comparisons for mixed gains and losses.
// Normalize before subtraction, even for data near Number.MAX_VALUE.
export function useBotChart({ values, labels }: Extract<BotBlock, { type: 'chart' }>) {
  const [width, setWidth] = useState(0);
  const [index, select] = useState(values.length - 1);
  const selected = Math.min(index, values.length - 1);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const scale = Math.max(max, -min) || 1;
  const span = max / scale - min / scale || 1;
  const baseline = -min / scale / span * 100;
  const bars = values.map((value, index) => {
    const height = Math.abs(value) / scale / span * 100;
    const caption = labels?.[index] || String(index + 1);
    const amount = Math.abs(value) >= 1e9 || (value !== 0 && Math.abs(value) < 0.001)
      ? value.toExponential(2) : value.toLocaleString();
    return {
      caption, height, bottom: value >= 0 ? baseline : Math.max(0, baseline - height),
      title: caption + ' · ' + amount,
    };
  });
  const room = width / bars.length;
  const captions = !!labels && bars.every(bar => room >= bar.caption.length * 8 + 6);
  return { bars, baseline, captions, selected, select, setWidth, gap: room > 14 ? 3 : room > 5 ? 1 : 0 };
}
