import type { ActionTile, BotBlock } from './botBlock';
import type { CollectionPack } from './collectionPack';

type Options = Extract<BotBlock, { type: 'quickAdd' }>['options'];

export function normalized(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

function index(pack: CollectionPack) {
  const rows = pack.rows.map((row, i) => ({
    ...row, rank: row.rank ?? i, name: normalized(row.label), terms: (row.aliases ?? []).map(normalized),
  })).sort((a, b) => a.rank - b.rank);
  const names = new Map(rows.map(row => [row.id, row.name]));
  const items = new Map(rows.map(row => [row.name, row]));
  for (const row of rows) {
    for (const key of row.terms) if (!items.has(key)) items.set(key, row);
  }
  const get = (id?: string) => id ? pack.art?.[id] : undefined;
  const pictures = new Map(Object.entries(pack.policy?.artAliases ?? {}).map(([k, id]) => [normalized(k), get(id)]));
  const words = (list?: string[]) => new Set(list?.map(normalized));
  return {
    rows, items, names,
    qualities: words(pack.policy?.qualities),
    unitPhrases: words(pack.policy?.unitPhrases),
    units: words(pack.policy?.units),
    quantityUnits: words(pack.policy?.quantityUnits),
    connectors: words(pack.policy?.connectors),
    uncertain: words(pack.policy?.uncertain),
    mask(key: string) { return pictures.get(key) ?? get(items.get(key)?.art); },
    initial(letter: string) { return get(pack.policy?.initials?.[letter]); },
  };
}

// Index the approved immutable data once. Never put a draft, account or
// recent history in an index shared between revisions.
const indexes = new WeakMap<CollectionPack, ReturnType<typeof index>>();
export function collectionIndex(pack?: CollectionPack) {
  if (!pack) return;
  let data = indexes.get(pack);
  if (!data) {
    data = index(pack);
    indexes.set(pack, data);
  }
  return data;
}

type Data = ReturnType<typeof index>;

// Inline choices take priority, including app-owned aliases and opaque
// submissions. A shared tile groups completions, not distinct edit targets.
export function collectionChoices(options: Options, data: Data) {
  const tileNames = new Map<string, string>();
  const taken = new Set<string>();
  const labels = new Map<string, number>();
  const result = options.slice();
  options.forEach(({ label, aliases, value }, i) => {
    const name = normalized(label);
    taken.add(name);
    if (!labels.has(name)) labels.set(name, i);
    if (value) taken.add(normalized(value));
    for (const alias of aliases ?? []) taken.add(normalized(alias));
  });
  for (const row of data.rows) {
    const { name, tile, terms } = row;
    if (taken.has(name) && !labels.has(name)) continue;
    const match = labels.has(name) ? name : terms.find(k => labels.has(k));
    const aliases = (row.aliases ?? []).filter((_, i) => !taken.has(terms[i]) && data.items.get(terms[i]) === row);
    if (match) {
      const i = labels.get(match)!;
      const app = result[i];
      if (app.value !== undefined) continue;
      if (tile && !app.detail && match === name) tileNames.set(name, '\u0001' + tile);
      if (aliases.length) result[i] = { ...app, aliases: [...app.aliases ?? [], ...aliases] };
    } else {
      if (tile) tileNames.set(name, '\u0001' + tile);
      result.push({ label: row.label, aliases });
    }
  }
  return { options: result, tileNames };
}

// Fill only absent artwork and matching initials from the same pack.
// Never override an app-supplied photograph, icon or individual drawing.
export function collectionTileArt(pack: CollectionPack | undefined, label: string, tile: ActionTile) {
  if (!pack || tile.image) return tile;
  const data = collectionIndex(pack)!;
  const name = normalized(label);
  const letter = name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase();
  if (tile.icon && tile.icon.toUpperCase() !== letter) return tile;
  if (tile.mask && (!letter || tile.mask !== data.initial(letter))) return tile;
  const mask = data.mask(name);
  return mask && mask !== tile.mask ? { ...tile, mask, icon: undefined } : tile;
}
