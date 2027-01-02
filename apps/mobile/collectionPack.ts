import { validMask } from './botBlock';

export type CollectionRow = {
  id: string;
  label: string;
  aliases?: string[];
  art?: string;
  group?: string;
  tile?: string;
  rank?: number;
  related?: string[];
};

const lists = ['qualities', 'units', 'quantityUnits', 'unitPhrases', 'uncertain', 'connectors'] as const;
export type CollectionPolicy = Partial<Record<typeof lists[number], string[]>> & {
  initials?: Record<string, string>;
  artAliases?: Record<string, string>;
};

export type CollectionPack = {
  version: 1;
  rows: CollectionRow[];
  art?: Record<string, string>;
  policy?: CollectionPolicy;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function safe(key: string) {
  return key !== '__proto__' && key !== 'prototype' && key !== 'constructor';
}

function id(s: unknown): s is string {
  return typeof s === 'string' && safe(s) && /^[A-Za-z0-9_-]{1,64}$/.test(s);
}

function term(s: unknown): s is string {
  return typeof s === 'string' && s.length > 0 && s.length <= 96 && s === s.trim() &&
    !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(s) &&
    (s.length <= 32 || encodeURIComponent(s).replace(/%../g, '.').length <= 96);
}

function array(value: unknown, limit: number, valid: (v: unknown) => boolean) {
  return Array.isArray(value) && value.length <= limit && value.every(valid);
}

function fields(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).every(k => allowed.includes(k));
}

const packKeys = ['version', 'rows', 'art', 'policy'];
const rowKeys = ['id', 'label', 'aliases', 'art', 'group', 'tile', 'rank', 'related'];
const policyKeys = [...lists, 'initials', 'artAliases'];

// Input comes from JSON.parse after the byte budget and content pin have been checked.
// Validate all references before exposing any of the pack, including optional artwork.
export function parseCollectionPack(value: unknown): CollectionPack | undefined {
  if (!fields(value, packKeys) || value.version !== 1 || !Array.isArray(value.rows) ||
      !value.rows.length || value.rows.length > 8192) return;
  const { art, policy } = value;
  if (art !== undefined && (!object(art) || Object.keys(art).length > 4096 ||
      !Object.keys(art).every(key => id(key) && validMask(art[key])))) return;
  const hasArt = (key: unknown) => id(key) && art !== undefined && Object.prototype.hasOwnProperty.call(art, key);
  const ids = new Set<string>();
  for (const row of value.rows) {
    if (!fields(row, rowKeys) || !id(row.id) || ids.has(row.id) || !term(row.label) ||
        (row.art !== undefined && !hasArt(row.art)) ||
        (row.group !== undefined && !id(row.group)) || (row.tile !== undefined && !id(row.tile)) ||
        (row.rank !== undefined && (typeof row.rank !== 'number' || !Number.isInteger(row.rank) ||
          row.rank < 0 || row.rank > 1_000_000)) ||
        (row.aliases !== undefined && !array(row.aliases, 32, term)) ||
        (row.related !== undefined && !array(row.related, 32, id))) return;
    ids.add(row.id);
  }
  for (const row of value.rows) {
    if (row.related?.some((key: string) => !ids.has(key))) return;
  }
  if (policy !== undefined) {
    if (!fields(policy, policyKeys)) return;
    for (const k of lists) {
      if (policy[k] !== undefined && !array(policy[k], 256, term)) return;
    }
    for (const k of ['initials', 'artAliases']) {
      const map = policy[k];
      if (map !== undefined && (!object(map) || Object.keys(map).length > (k === 'initials' ? 128 : 8192) ||
          !Object.keys(map).every(key => (k === 'initials' ? /^[A-Z]$/.test(key) : safe(key) && term(key)) &&
            hasArt(map[key])))) return;
    }
  }
  return value as CollectionPack;
}
