import { collectionChoices, collectionIndex, collectionTileArt, normalized } from './collectionIndex';
import type { CollectionPack } from './collectionPack';
import type { BotBlock } from './botUi';

type QuickAdd = Extract<BotBlock, { type: 'quickAdd' }>;
type Art = { mask?: string; image?: string; icon?: string };
type Suggestion = Art & {
  label: string; value: string; detail?: string; recent: boolean;
  amount?: string; custom?: boolean;
  modified?: boolean; preferred?: boolean;
};

export function supportsQuickQuantity(input: QuickAdd) {
  return !!input.collection?.quantity;
}

// Search ignores accents. Notes are user content, so “café” and “cafe”
// can identify two separate lines even when they match the same search.
function variantKey(id: string, note: string) {
  return id + '\0' + note.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ');
}

function byteLength(text: string) {
  let size = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    size += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return size;
}

// Keep the raw quantity in the submitted line, even when the title is a
// completion. A recent is already a full entry and can have its own amount.
const number = /^\s*(?:\d+\s+\d+\/\d+|\d+(?:[.,/]\d+)?|\d*[¼½¾⅓⅔])/;

function includesTerm(text: string, terms?: Set<string>) {
  if (!terms?.size) return false;
  const phrase = ' ' + normalized(text) + ' ';
  for (const word of terms) {
    if (phrase.includes(/[\p{L}\p{N}]/u.test(word) ? ' ' + word + ' ' : word)) return true;
  }
  return false;
}

// A view is the whole boundary for artwork. Reuse a matching tile's
// illustration without copying its callback, edit fields, or checked state.
function illustrations(blocks: BotBlock[], pack?: CollectionPack) {
  const art = new Map<string, Art>();
  function visit(items: BotBlock[]) {
    for (const item of items) {
      if (item.type === 'button' && item.tile) {
        const { mask, image, icon } = collectionTileArt(pack, item.label, item.tile);
        const name = normalized(item.label);
        if ((mask || image || icon) && !art.has(name)) {
          art.set(name, { mask, image, icon });
        }
      }
      if ('blocks' in item) visit(item.blocks);
    }
  }
  visit(blocks);
  return art;
}

function initial(label: string, data: ReturnType<typeof collectionIndex>): Art {
  const char = label.match(/[\p{L}\p{N}]/u)?.[0] ?? '?';
  const letter = char.normalize('NFKD').toUpperCase()[0];
  const mask = data?.initial(letter);
  return mask ? { mask } : { icon: char };
}

type Candidate = Suggestion & { keys: string[]; id: string; variant?: string };
const ideaCount = 8;
const resultCount = 24;

// Only compare inferred forms against actual names. The original strings
// remain intact, including identifiers the app expects back verbatim.
function singular(name: string) {
  if (/[^aeiou]ies$/.test(name)) return name.slice(0, -3) + 'y';
  if (/(ches|shes|xes|sses)$/.test(name)) return name.slice(0, -2);
  return name.length > 3 && /[^siu]s$/.test(name) ? name.slice(0, -1) : name;
}

function rank(key: string, query: string) {
  if (key === query) return 0;
  if (key.startsWith(query)) return 2;
  if (query.length < 2) return Infinity;
  if (key.includes(' ' + query) || key.includes('-' + query)) return 4;
  return key.includes(query) ? 6 : Infinity;
}

// Optimistic tile moves replace the grids while retaining the immutable
// options from the same wire view. Keep only the search vocabulary here.
// Art, active rows and purchase history always come from the current tab.
const catalogs = new WeakMap<QuickAdd['options'], ReturnType<typeof compile>>();

function compile(input: QuickAdd['options'], descriptions: boolean, data: ReturnType<typeof collectionIndex>) {
  const choices = data ? collectionChoices(input, data) : undefined;
  const catalog = choices?.options ?? input;
  const names = new Map<string, Candidate>();
  const options: Candidate[] = catalog.map(({ label, value, aliases, detail }) => {
    const keys = [label, ...aliases ?? []].map(normalized);
    const id = value === undefined || value === label ? keys[0] : '\0' + value;
    return { label, value: value ?? label, detail, recent: false, keys, id };
  });
  // A literal label wins over a different option’s alias.
  for (const row of options) if (!names.has(row.keys[0])) names.set(row.keys[0], row);
  for (const row of options) {
    for (const key of row.keys) if (!names.has(key)) names.set(key, row);
  }
  const lookup = (name: string) => {
    const literal = names.get(name);
    if (literal || name.length < 3) return literal;
    const plural = /[^aeiou]y$/.test(name) ? name.slice(0, -1) + 'ies'
      : /(ch|sh|x|s|z|o)$/.test(name) ? name + 'es' : name + 's';
    return names.get(singular(name)) ?? names.get(plural);
  };
  const ambiguous = new Set<string>();
  if (descriptions) for (const row of options) {
    for (const key of row.keys) if (names.get(key)?.id !== row.id) ambiguous.add(key);
  }
  // Derive families from complete product endings. A compound with its
  // own subtypes is a better alternative than a very specific flavor.
  const families = new Map<string, Candidate[]>();
  if (descriptions) for (const row of options) {
    const key = row.keys[0];
    for (let i = key.indexOf(' '); i >= 0; i = key.indexOf(' ', i + 1)) {
      const tail = key.slice(i + 1);
      if (!names.has(tail)) continue;
      const family = families.get(tail) ?? [];
      family.push(row);
      families.set(tail, family);
    }
  }
  for (const [name, family] of families) {
    const strength = (row: Candidate) => (families.get(row.id)?.length ?? 0) * 10 +
      row.keys.filter(key => key.endsWith(' ' + name)).length;
    family.sort((a, b) => strength(b) - strength(a) || a.label.length - b.label.length);
  }
  return { descriptions, data, options, lookup, ambiguous, families, tileNames: choices?.tileNames };
}

// Build once per tab revision. Typing only scans normalized keys and
// materializes the small number of suggestions we can actually display.
export function quickAddIndex(block: QuickAdd, blocks: BotBlock[] = [], appArt?: Map<string, Art>, pack?: CollectionPack) {
  const descriptions = !!block.collection?.descriptions;
  const data = collectionIndex(pack);
  function unitPhrase(line: string) {
    return data?.unitPhrases.has(normalized(line.split(':')[0]));
  }
  function splitLine(line: string) {
    const count = line.match(number)?.[0] ?? '';
    const rest = line.slice(count.length);
    const spaces = rest.match(/^\s*/)?.[0] ?? '';
    let prefix = count && spaces ? count + spaces : '';
    // Terms are inert strings, never executable patterns. Prefer longer
    // units, except when a word belongs to the complete item name.
    if (count && data?.units.size && !(spaces && unitPhrase(rest))) {
      const tail = rest.slice(spaces.length);
      for (const unit of data.units) {
        if (count.length + spaces.length + unit.length < prefix.length ||
            normalized(tail.slice(0, unit.length)) !== unit) continue;
        const gap = tail.slice(unit.length).match(/^\s+/)?.[0];
        if (gap) prefix = line.slice(0, count.length + spaces.length + unit.length + gap.length);
      }
    }
    const label = line.slice(prefix.length).trim();
    const name = normalized(label.split(':')[0]);
    return { prefix, label, name };
  }
  const quantities = supportsQuickQuantity(block);
  const customQuantities = quantities && !descriptions;
  const art = appArt ?? illustrations(blocks, pack);
  let table = catalogs.get(block.options);
  if (table?.descriptions !== descriptions || table.data !== data) {
    table = compile(block.options, descriptions, data);
    catalogs.set(block.options, table);
  }
  const { options, lookup, tileNames, ambiguous, families } = table;
  const recent: Candidate[] = block.recent.map(value => {
    const { prefix, label, name } = splitLine(value);
    const option = lookup(name);
    const keys = [...new Set([name, normalized(label), ...option?.keys ?? []])];
    const id = option?.id ?? name;
    // Keep different notes selectable, but collapse older amounts for the same line.
    const variant = variantKey(id, label.split(':').slice(1).join(':'));
    return { label, value, amount: prefix.trim(), recent: true, keys, id, variant };
  });
  const recentIds = new Set(recent.map(row => row.id));
  const occupied = new Set(recentIds);
  const active = new Map<string, Extract<BotBlock, { type: 'button' }> | undefined>();
  const activeVariants = new Map<string, Extract<BotBlock, { type: 'button' }> | undefined>();
  const lines: [string, Extract<BotBlock, { type: 'button' }>][] = [];
  for (const row of blocks) {
    if (row.type !== 'grid') continue;
    for (const cell of row.blocks) {
      if (cell.type !== 'button' || !cell.tile) continue;
      const name = normalized(cell.label);
      const id = lookup(name)?.id ?? name;
      occupied.add(id);
      if (cell.style === 'primary' && !cell.tile.checked) {
        active.set(id, active.has(id) ? undefined : cell);
        if (descriptions) lines.push([id, cell]);
      }
    }
  }
  // When a large view trims its catalog, the local pack may use a
  // different spelling. Only a unique active text tile can supply the
  // original line for an explicit quantity change. Never rewrite app IDs.
  const edits: Candidate[] = [];
  for (const [id, cell] of lines) {
    if (!cell.tile) continue;
    const name = normalized(cell.label);
    const option = lookup(name);
    if (option && option.value !== option.label) continue;
    const { edit, detail } = cell.tile;
    if (edit && edit.prompt.field !== block.collection?.quantity) continue;
    const prompt = edit?.prompt.value ?? '';
    const [qty, ...notes] = prompt.split(':');
    // A compact prompt can omit its note. Recover it from the tile
    // detail, or leave the entry to the full editor if uncertain.
    let note = notes.join(':').trim();
    if (!note && detail && detail !== qty) {
      if (qty && detail.startsWith(qty + ' · ')) note = detail.slice(qty.length + 3);
      else if (qty === '1' || !qty) note = detail.split(' · ').at(-1)!;
      else continue;
    }
    const label = note ? cell.label + ': ' + note : cell.label;
    const variant = variantKey(id, note);
    activeVariants.set(variant, activeVariants.has(variant) ? undefined : cell);
    if (active.get(id) !== cell || cell.disabled || cell.confirm) continue;
    edits.push({ id, label, value: label, variant, recent: false,
      keys: [name, normalized(label), ...option?.keys ?? []] });
  }
  const drawn: Candidate[] = [];
  const other: Candidate[] = [];
  for (const row of options) {
    if (!occupied.has(row.id)) (art.has(row.keys[0]) ? drawn : other).push(row);
  }
  const ideas = [...drawn, ...other];
  const candidates = [
    ...edits,
    ...recent.filter(row => !row.variant || !activeVariants.has(row.variant)),
    ...options.filter(row => !recentIds.has(row.id) && !(descriptions && row.value === row.label && active.has(row.id))),
  ];

  function artwork(key: string, label: string): Art {
    const exact = art.get(key);
    if (exact) return exact;
    if (data) {
      const mask = data.mask(key);
      return mask ? { mask } : initial(label, data);
    }
    const words = key.split(' ');
    // Only borrow masks from related items, never another item's photo.
    const mask = art.get(words.at(-1)!)?.mask ??
      art.get(words[0])?.mask ?? art.get(words[0] + 's')?.mask;
    return mask ? { mask } : initial(label, data);
  }

  // Split only at word boundaries. Keep the strongest complete product
  // and the user's original text on either side. Incomplete or
  // ambiguous suggestions may be tapped, but must not take over Return.
  function described(label: string, prefix: string, exact: Candidate | undefined, pending: Set<string>) {
    const picks: Suggestion[] = [];
    const none = { picks, blocked: false, target: undefined };
    if (!label.includes(' ') || /[:,;\p{C}]/u.test(label) ||
        label.length > 192 || (exact && exact.value !== exact.label) || unitPhrase(label)) return none;
    const words = label.split(/\s+/);
    if (words.length > 16) return none;
    const keys = words.map(normalized);
    const hits: { row: Candidate; note: string; complete: boolean }[] = [];
    const ids = new Set<string>();
    function add(row: Candidate, note: string, complete: boolean) {
      const id = tileNames?.get(row.id) ?? row.id;
      if (row.value !== row.label || ids.has(id) || /[:,;\p{C}]/u.test(row.label) ||
          includesTerm(note, data?.connectors) ||
          byteLength(row.label) > 96 || !/\p{L}/u.test(note) || byteLength(note) > 96 ||
          byteLength(prefix.trim() + ' · ' + note) > 128) return;
      ids.add(id);
      hits.push({ row, note, complete });
    }
    for (let n = Math.min(6, words.length - 1); n && !hits.length; n--) {
      const aliases: { row: Candidate; note: string }[] = [];
      for (let i = 0; i <= words.length - n; i++) {
        const key = keys.slice(i, i + n).join(' ');
        if (key.length < 2) continue;
        const row = lookup(key);
        if (!row || !row.keys.includes(key)) continue;
        if (ambiguous.has(key) || row.value !== row.label) return none;
        const note = [...words.slice(0, i), ...words.slice(i + n)].join(' ');
        if (exact && !data?.qualities.has(normalized(note))) continue;
        if (row.keys[0] === key) add(row, note, true);
        else aliases.push({ row, note });
      }
      for (const { row, note } of aliases) add(row, note, true);
      // Do not reinterpret a partial compound as its first noun plus
      // a note. Finish the longest product prefix instead.
      if (!exact && !hits.length) {
        const key = keys.slice(-n).join(' ');
        if (key.length < 2) continue;
        const note = words.slice(0, -n).join(' ');
        for (const row of options) {
          if (row.keys[0].startsWith(key)) add(row, note, false);
          if (hits.length === 6) break;
        }
      }
    }
    const first = hits[0];
    if (!first) return none;
    const detailKey = normalized(first.note);
    const other = lookup(detailKey);
    const full = keys.join(' ');
    const partial = !exact && options.some(row => row.keys[0].startsWith(full));
    const uncertain = includesTerm(detailKey, data?.uncertain);
    const confident = hits.length === 1 && first.complete && !partial && !uncertain &&
      (!other || (other.id === first.row.id && detailKey !== other.keys[0]) || data?.qualities.has(detailKey));
    const target = confident ? first.row.label + ': ' + first.note : undefined;
    for (const row of families.get(first.row.id) ?? []) {
      if (row.id !== exact?.id && !row.id.startsWith(detailKey + ' ') &&
          !data?.qualities.has(row.id.slice(0, -first.row.id.length).trim())) add(row, first.note, false);
      if (hits.length >= 6) break;
    }
    let blocked = false;
    for (const hit of hits.slice(0, 6)) {
      const { row, note } = hit;
      const variant = variantKey(row.id, note);
      const cell = activeVariants.get(variant);
      const preferred = hit === first && confident;
      if (pending.has(variant) || (activeVariants.has(variant) &&
          (!prefix || !cell || cell.disabled || cell.confirm))) {
        if (preferred) blocked = true;
        continue;
      }
      const previous = !cell && recent.find(item => item.variant === variant);
      const detail = previous ? previous.label.slice(previous.label.indexOf(':') + 1).trim() : note;
      const product = cell?.label ?? (previous ? previous.label.split(':')[0].trim() : row.label);
      const amount = prefix.trim() || (previous ? previous.amount : '');
      const value = previous && !prefix ? previous.value : prefix + product + ': ' + detail;
      picks.push({ label: product, value, detail, amount, recent: !!previous, modified: true,
        preferred, ...artwork(row.keys[0], row.label) });
    }
    return { picks, blocked, target };
  }

  function search(text: string, discover = false, queued: string[] = [], relatedTo?: string) {
    const { prefix, label, name } = splitLine(text);
    const query = normalized(label);
    const exact = lookup(query);
    const pendingVariants = new Set<string>();
    const pending = new Set(queued.map(value => {
      const line = splitLine(value);
      const id = lookup(line.name)?.id ?? line.name;
      pendingVariants.add(variantKey(id, line.label.split(':').slice(1).join(':')));
      return id;
    }));
    // Offer "item 2" as a quantity alongside the literal entry. Never
    // reinterpret a known product ending in a number or an app identifier.
    const ending = descriptions && !prefix && !exact && !label.includes(':') &&
      query.match(/^(.+?) (\d+(?:[.,/]\d+)?(?:\s*([^\d\s].*))?)$/);
    const suffix = ending && (!ending[3] || data?.quantityUnits.has(ending[3])) ? ending : undefined;
    const product = suffix ? lookup(suffix[1]) : undefined;
    const quantityEdit = product && product.value === product.label ? product.id : undefined;
    const buckets: Candidate[][] = [];
    const rows = discover ? (relatedTo ? neighbors(relatedTo) : ideas)
      : query ? candidates : recent.length ? recent : options;
    for (const row of rows) {
      // An explicit quantity is an edit. Keep a free-form submission
      // available via Enter even if the item is already on the board.
      const withSuffix = quantityEdit === row.id;
      if (!prefix && !withSuffix) {
        if (descriptions && row.variant ? pendingVariants.has(row.variant) : pending.has(row.id)) continue;
        if (active.has(row.id) && !(descriptions && row.recent)) continue;
      }
      let score = !query || row.id === exact?.id || withSuffix ? 0 : Infinity;
      if (score === Infinity) {
        // One letter should show names the user can recognize at a
        // glance, not matches on hidden translations or secondary words.
        const count = query.length === 1 ? 1 : row.keys.length;
        for (let i = 0; i < count; i++) {
          score = Math.min(score, rank(row.keys[i], query) + (i === 0 ? 0 : 1));
          if (!score) break;
        }
      }
      if (score !== Infinity) (buckets[score] ??= []).push(row);
    }
    const seen = new Set<string>();
    const values = new Set<string>();
    const result: Suggestion[] = [];
    const limit = query ? resultCount : ideaCount;
    for (const bucket of buckets) {
      if (result.length === limit) break;
      if (!bucket) continue;
      for (const row of bucket) {
        const id = row.variant ?? tileNames?.get(row.id) ?? row.id;
        if (seen.has(id)) continue;
        // An opaque option on a quantity-only tab must round trip exactly.
        // Its amount is a separate edit, never part of the option ID.
        const opaque = customQuantities && !row.recent && row.value !== row.label;
        const qty = opaque ? '' : suffix && quantityEdit === row.id ? suffix[2] + ' ' : prefix;
        const value = qty ? qty + (row.recent ? row.label : row.value) : row.value;
        if (values.has(value) || queued.includes(value)) continue;
        seen.add(id);
        values.add(value);
        result.push({ label: row.label, value, detail: row.detail, recent: row.recent, amount: qty.trim() || row.amount,
          ...artwork(row.keys[0], row.label) });
        if (result.length === limit) break;
      }
    }
    let blocked = false;
    let target: string | undefined;
    if (descriptions && (!block.collection?.pack || data) && !suffix && !discover && !/[\r\n]/.test(text)) {
      const extra = described(label, prefix, exact, pendingVariants);
      blocked = extra.blocked;
      target = extra.target;
      const picks = extra.picks.filter(item => !values.has(item.value));
      if (picks.length) {
        const direct = picks.splice(0, 3);
        const at = (direct[0].preferred || exact) ? 0 : result.length;
        result.splice(at, 0, ...direct);
        result.push(...picks);
        result.splice(limit);
      }
    }
    const duplicate = exact || seen.has(query) || values.has(text.trim()) ||
      result.some(row => normalized(row.label) === query || (row.recent && splitLine(row.label).name === query));
    if (query && !duplicate && (prefix || (!active.has(query) && !(descriptions && activeLabel(text)) && !pending.has(query)))) {
      // Artwork can be available for literal entries outside the option list.
      result.push({ ...(data ? artwork(name, label) : art.get(name) ?? initial(label, data)), label, amount: prefix.trim(),
        value: text.trim(), custom: true, recent: false });
    }
    return { suggestions: result, blocked, target };
  }
  function match(...args: Parameters<typeof search>) {
    return search(...args).suggestions;
  }
  function activeItem(text: string) {
    // A colon or leading number can be part of a custom app's item name.
    const name = customQuantities ? normalized(text) : splitLine(text).name;
    const id = lookup(name)?.id ?? name;
    if (descriptions && text.includes(':')) return activeVariants.get(variantKey(id, text.split(':').slice(1).join(':')));
    return active.get(id);
  }
  function activeLabel(text: string) {
    return activeItem(text)?.label;
  }
  function quantityChoices(value: string): string[] {
    if (!quantities) return [];
    const count = value.trim().match(number)?.[0];
    if (!count) return [];
    const unit = value.trim().slice(count.length).trim();
    if (unit && !data?.quantityUnits.has(normalized(unit))) return [];
    const sizes = /^(g|ml)$/i.test(unit) ? [100, 200, 250, 500, 750, 1000] : [1, 2, 3, 4, 5, 6];
    return sizes.map(size => unit ? size + ' ' + unit : String(size));
  }

  // Prefer the same shelf and related categories. Each suggestion
  // remains an ordinary quick pick and never inherits a shelf action.
  function neighbors(label: string) {
    const { name } = splitLine(label);
    const added = lookup(name);
    const ids = new Set<string>();
    for (const section of blocks) {
      if (section.type !== 'section') continue;
      const labels = section.blocks.flatMap(grid => grid.type === 'grid' ? grid.blocks.flatMap(cell =>
        cell.type === 'button' && cell.tile ? [normalized(cell.label)] : []) : []);
      if (labels.some(key => key === name || (added && lookup(key)?.id === added.id))) {
        for (const key of labels) ids.add(lookup(key)?.id ?? key);
      }
    }
    const row = data?.items.get(added?.keys[0] ?? name);
    const category = row?.group;
    const links = new Map<string, number>();
    for (const id of row?.related ?? []) {
      const target = data?.names.get(id);
      if (target) links.set(target, links.size);
    }
    const explicit: Candidate[] = [];
    const related: Candidate[] = [];
    const other: Candidate[] = [];
    for (const row of ideas) {
      if (row.id === (added?.id ?? name)) continue;
      if (links.has(row.id)) explicit.push(row);
      else if (ids.has(row.id) || (category && related.length < ideaCount && data?.items.get(row.keys[0])?.group === category)) related.push(row);
      else other.push(row);
    }
    explicit.sort((a, b) => links.get(a.id)! - links.get(b.id)!);
    return [...explicit, ...related, ...other];
  }
  return { match, search, activeLabel, activeItem, quantityChoices };
}

export function quickSuggestions(block: QuickAdd, text: string, art = new Map<string, Art>()) {
  return quickAddIndex(block, [], art).match(text);
}
