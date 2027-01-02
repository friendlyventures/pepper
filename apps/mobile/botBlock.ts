import { fromByteArray, toByteArray } from 'base64-js';

export type BotPrompt = {
  title: string; label: string; field: string; submit: string; placeholder?: string; allowEmpty?: true; value?: string;
};
export type BotMenuItem =
  | { label: string; actionId: string; prompt?: BotPrompt; confirm?: string; destructive?: boolean }
  | { label: string; blocks: BotBlock[] };
export type BotFeedback = { requestId: string; kind: 'toast' | 'error' | 'alert'; text: string; selectViewId?: string };

export type TileEdit = { actionId: string; prompt: BotPrompt & { value: string } };

export type Collection = {
  pack?: string; quantity?: string; moves?: true; secondaryCaption?: string; descriptions?: true;
};

export type DrawingShape = {
  kind: 'box' | 'oval' | 'line'; x: number; y: number; x2: number; y2: number;
  color: 'ink' | 'muted' | 'accent' | 'success' | 'danger' | 'surface'; thickness?: number;
};

export type ActionTile = { order?: number; move?: 'primary' | 'secondary'; edit?: TileEdit; icon?: string; image?: string; mask?: string; detail?: string; checked?: boolean };

/** Only these inert values cross from a bot into a Pepper control. */
export type BotBlock =
  | { type: 'quickAdd'; collection?: Collection; id: string; actionId: string; field: string; placeholder: string; allowCustom: true;
      options: { label: string; aliases?: string[]; detail?: string; value?: string }[]; recent: string[] }
  | { type: 'article'; newSince?: number; title: string; source: string; url?: string; description?: string; image?: string; featured?: boolean }
  | { type: 'image'; image: string; alt: string }
  | { type: 'text'; newSince?: number; text: string; style?: 'title' | 'body' | 'caption' | 'success' | 'error' }
  | { type: 'row' | 'stack'; blocks: BotBlock[] }
  | { type: 'grid'; browse?: string; blocks: BotBlock[] }
  | { type: 'section'; label: string; blocks: BotBlock[]; collapsed?: boolean }
  | { type: 'segments'; id: string; options: { id: string; label: string; blocks: BotBlock[] }[] }
  | { type: 'divider' }
  | { type: 'metric'; label: string; value: string; detail?: string }
  | { type: 'chart'; label: string; values: number[]; labels?: string[] }
  | { type: 'progress'; label: string; value: number }
  | { type: 'button'; label: string; actionId: string; style?: 'primary' | 'secondary' | 'destructive'; confirm?: string; disabled?: boolean; tile?: ActionTile }
  | { type: 'link'; label: string; url: string }
  | { type: 'panel'; blocks: BotBlock[]; direction?: 'row' | 'column' | 'wrap'; gap?: number; padding?: number;
      radius?: number; tone?: 'plain' | 'card' | 'accent'; motion?: 'fade' | 'rise' }
  | { type: 'when'; field: string; equals: string; blocks: BotBlock[] }
  | { type: 'drawing'; label: string; height: number; shapes: DrawingShape[] }
  | { type: 'intent'; label: string; kind: 'copy' | 'share'; text: string }
  | { type: 'range'; id: string; label: string; min: number; max: number; value: number; step?: number; unit?: string }
  | { type: 'input'; keyboard?: 'text' | 'email' | 'number' | 'decimal' | 'phone'; lines?: number; id: string; label: string; placeholder?: string; value?: string; required?: boolean; submitActionId?: string }
  | { type: 'choice'; id: string; label: string; options: { id: string; label: string }[]; value?: string }
  | { type: 'toggle'; id: string; label: string; value?: boolean };

export function returnAction(blocks: BotBlock[], input: Extract<BotBlock, { type: 'input' }>) {
  if (!input.submitActionId) return;
  const matches = blocks.filter((b): b is Extract<BotBlock, { type: 'button' }> =>
    b.type === 'button' && b.actionId === input.submitActionId);
  if (matches.length === 1 && !matches[0].disabled) return matches[0];
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function validMask(value: unknown) {
  if (typeof value !== 'string' || value.length < 300 || value.length > 3072 ||
      value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const runs = toByteArray(value);
  let pixels = 0;
  for (const run of runs) pixels += (run & 63) + 1;
  return pixels === 120 * 120 && fromByteArray(runs) === value;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && !['__proto__', 'constructor', 'prototype'].includes(value) && /^[A-Za-z0-9_.:-]{1,80}$/.test(value);
}

function text(value: unknown, limit = 256, blank = false): value is string {
  return typeof value === 'string' && value.length <= limit && !value.includes('\0') &&
    (blank || !!value.trim()) && (value.length * 3 <= limit || new TextEncoder().encode(value).length <= limit);
}

export function linkHost(value: unknown): string | undefined {
  if (!text(value, 2048) || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/.test(value) || /[\s\\\p{Cc}\p{Cf}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && url.hostname) return url.host;
  } catch { /* Unsupported URL. */ }
}

export function isBotBlock(value: unknown): value is BotBlock {
  return isBotBlocks([value]);
}

export function isBotBlocks(value: unknown, cursor?: number): value is BotBlock[] {
  return checkTree(value, cursor);
}

export function isBotMenu(value: unknown, blocks?: BotBlock[], cursor?: number): value is BotMenuItem[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 8 && checkTree(blocks, cursor, value);
}

export function isBotFeedback(value: unknown): value is BotFeedback {
  return object(value) && Object.keys(value).length === (value.selectViewId === undefined ? 3 : 4) &&
    (value.selectViewId === undefined || (value.kind === 'toast' && id(value.selectViewId))) && typeof value.requestId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.requestId) &&
    (value.kind === 'toast' || value.kind === 'error' || value.kind === 'alert') && text(value.text);
}

function prompt(value: unknown): value is BotPrompt {
  return object(value) && Object.keys(value).every(k => ['title', 'label', 'field', 'submit', 'placeholder', 'allowEmpty'].includes(k)) &&
    text(value.title) && text(value.label) && id(value.field) && text(value.submit) &&
    (value.allowEmpty === undefined || (value.allowEmpty === true && text(value.placeholder))) &&
    (value.placeholder === undefined || text(value.placeholder));
}

function integer(n: unknown, min: number, max: number): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
}

function validCollection(c: unknown) {
  return object(c) && Object.keys(c).length > 0 &&
    Object.keys(c).every(k => ['pack', 'quantity', 'moves', 'secondaryCaption', 'descriptions'].includes(k)) &&
    (c.pack === undefined || (typeof c.pack === 'string' && /^[a-f0-9]{64}$/.test(c.pack))) &&
    (c.quantity === undefined || id(c.quantity)) && (c.moves === undefined || c.moves === true) &&
    (c.secondaryCaption === undefined || (c.moves === true && text(c.secondaryCaption, 128))) &&
    (c.descriptions === undefined || c.descriptions === true);
}

function validShape(s: unknown) {
  return object(s) && Object.keys(s).every(k => ['kind', 'x', 'y', 'x2', 'y2', 'color', 'thickness'].includes(k)) &&
    (s.kind === 'box' || s.kind === 'oval' || s.kind === 'line') &&
    typeof s.color === 'string' && ['ink', 'muted', 'accent', 'success', 'danger', 'surface'].includes(s.color) &&
    [s.x, s.y, s.x2, s.y2].every(n => integer(n, 0, 1000)) &&
    (s.thickness === undefined || (s.kind === 'line' && integer(s.thickness, 1, 12)));
}

function checkTree(value: unknown, cursor?: number, menu?: unknown[]) {
  if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor <= 0)) return false;
  const validMarker = (v: unknown) => v === undefined ||
    (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && cursor !== undefined && v <= cursor);
  const segments = new Set<string>();
  const browsers = new Set<string>();
  const fields = new Set<string>();
  const actions = new Map<string, number>();
  const editActions = new Set<string>();
  function validEdit(edit: unknown) {
    if (scope || !object(edit) || Object.keys(edit).length !== 2 || !id(edit.actionId) ||
        actions.has(edit.actionId) || editActions.has(edit.actionId) || !object(edit.prompt)) return false;
    const { title, label, field, value, submit } = edit.prompt;
    if (Object.keys(edit.prompt).length !== 5 || !id(field) || !text(value, 4096) ||
        ![title, label, submit].every(s => text(s)) || [title, label, value, submit].some(s =>
          typeof s !== 'string' || s.trim() !== s || /\p{Cc}/u.test(s))) return false;
    editActions.add(edit.actionId);
    return true;
  }
  let scope = 0;
  function action(key: unknown) {
    if (!id(key) || editActions.has(key) || (actions.has(key) && actions.get(key) !== scope)) return false;
    actions.set(key, scope);
    return true;
  }
  let images = 0;
  let pixels = 0;
  function image(raw: unknown) {
    if (++images > 12 || typeof raw !== 'string') return false;
    const size = botImageSize(raw);
    if (!size) return false;
    pixels += size.width * size.height;
    return pixels <= 2_097_152;
  }
  let count = 0;
  function list(items: unknown, depth: number, section = false, readOnly = false): boolean {
    return depth <= 4 && Array.isArray(items) && items.length > 0 && items.length <= 128 &&
      items.every(item => valid(item, depth, section, readOnly));
  }
  function valid(item: unknown, depth: number, section: boolean, readOnly: boolean): boolean {
    if (++count > 128 || !object(item)) return false;
    const only = (...keys: string[]) => Object.keys(item).every(key => key === 'type' || keys.includes(key));
    const label = text(item.label);
    if (item.type === 'input' || item.type === 'choice' || item.type === 'toggle' || item.type === 'range') {
      if (section || readOnly || !label || !id(item.id) || fields.has(item.id)) return false;
      fields.add(item.id);
    }
    switch (item.type) {
      case 'quickAdd': {
        if (count !== 1 || depth !== 1 || scope !== 0 || !id(item.id) || !id(item.field) ||
            fields.has(item.field) || !action(item.actionId)) return false;
        fields.add(item.field);
        const line = (v: unknown, limit = 4096) => typeof v === 'string' && text(v, limit) && !/\p{Cc}/u.test(v);
        return (item.collection === undefined || validCollection(item.collection)) &&
          only('collection', 'id', 'actionId', 'field', 'placeholder', 'allowCustom', 'options', 'recent') &&
          item.allowCustom === true && line(item.placeholder, 256) && Array.isArray(item.recent) &&
          item.recent.every(v => line(v)) && Array.isArray(item.options) && item.options.every(option =>
            object(option) && Object.keys(option).every(k => ['label', 'value', 'detail', 'aliases'].includes(k)) &&
            line(option.label, 256) && (option.value === undefined || line(option.value)) &&
            (option.detail === undefined || line(option.detail, 256)) &&
            (option.aliases === undefined || (Array.isArray(option.aliases) && option.aliases.every(v => line(v, 256)))));
      }
      case 'panel':
        return only('blocks', 'direction', 'gap', 'padding', 'radius', 'tone', 'motion') &&
          (item.direction === undefined || item.direction === 'column' || item.direction === 'row' || item.direction === 'wrap') &&
          [item.padding, item.gap, item.radius].every(n => n === undefined || integer(n, 0, 32)) &&
          (item.tone === undefined || item.tone === 'plain' || item.tone === 'card' || item.tone === 'accent') &&
          (item.motion === undefined || item.motion === 'fade' || item.motion === 'rise') &&
          list(item.blocks, depth + 1, section, readOnly);
      case 'when':
        return only('field', 'equals', 'blocks') && id(item.field) && text(item.equals, 256, true) &&
          list(item.blocks, depth + 1, true, true);
      case 'drawing':
        return only('label', 'height', 'shapes') && label && integer(item.height, 40, 400) &&
          Array.isArray(item.shapes) && item.shapes.length > 0 && item.shapes.length <= 48 && item.shapes.every(validShape);
      case 'intent':
        return !readOnly && only('label', 'kind', 'text') && label && (item.kind === 'copy' || item.kind === 'share') &&
          text(item.text, 4096);
      case 'range': {
        const step = item.step === undefined ? 1 : item.step;
        return only('id', 'label', 'min', 'max', 'step', 'value', 'unit') && integer(step, 1, 1000000) &&
          integer(item.min, -1000000, 1000000) && integer(item.max, item.min + 1, 1000000) &&
          integer(item.value, item.min, item.max) && (item.max - item.min) % step === 0 &&
          (item.value - item.min) % step === 0 && (item.unit === undefined || text(item.unit, 32));
      }
      case 'article':
        return only('title', 'source', 'url', 'description', 'image', 'featured', 'newSince') && validMarker(item.newSince) &&
          text(item.title, 4096) && text(item.source) && (item.url === undefined || !!linkHost(item.url)) &&
          (item.description === undefined || text(item.description, 4096)) &&
          (item.featured === undefined || typeof item.featured === 'boolean') &&
          (item.image === undefined || image(item.image));
      case 'image':
        return only('image', 'alt') && text(item.alt) && image(item.image);
      case 'text':
        return only('text', 'style', 'newSince') && validMarker(item.newSince) && text(item.text, 4096) && (item.style === undefined ||
          (typeof item.style === 'string' && ['title', 'body', 'caption', 'success', 'error'].includes(item.style)));
      case 'grid': {
        if (item.browse !== undefined) {
          if (!id(item.browse) || browsers.has(item.browse)) return false;
          browsers.add(item.browse);
        }
        return only('blocks', 'browse') && list(item.blocks, depth + 1, section, readOnly) &&
          (item.browse === undefined || (item.blocks as BotBlock[]).every(b => b.type === 'button' && b.tile));
      }
      case 'row': case 'stack':
        return only('blocks') && list(item.blocks, depth + 1, section, readOnly);
      case 'section':
        return only('blocks', 'label', 'collapsed') && label &&
          (item.collapsed === undefined || typeof item.collapsed === 'boolean') && list(item.blocks, depth + 1, true, readOnly);
      case 'segments': {
        if (readOnly || !only('id', 'options') || !id(item.id) || segments.has(item.id)) return false;
        segments.add(item.id);
        const options = new Set<string>();
        return Array.isArray(item.options) && item.options.length >= 2 && item.options.length <= 5 &&
          item.options.every(option => {
            if (!object(option) || !id(option.id) || options.has(option.id) || !text(option.label) ||
                Object.keys(option).length !== 3) return false;
            options.add(option.id);
            return list(option.blocks, depth + 1, section, true);
          });
      }
      case 'divider':
        return only();
      case 'metric':
        return only('label', 'value', 'detail') && label && text(item.value) && (item.detail === undefined || text(item.detail));
      case 'chart':
        return only('label', 'values', 'labels') && label && Array.isArray(item.values) &&
          item.values.length > 0 && item.values.length <= 64 && item.values.every(Number.isFinite) &&
          (item.labels === undefined || (Array.isArray(item.labels) && item.labels.length === item.values.length &&
            item.labels.every(entry => text(entry))));
      case 'progress':
        return only('label', 'value') && label && typeof item.value === 'number' && item.value >= 0 && item.value <= 1;
      case 'button':
        return !readOnly && only('label', 'actionId', 'style', 'confirm', 'disabled', 'tile') && label && action(item.actionId) &&
          (item.tile === undefined || (object(item.tile) &&
            Object.keys(item.tile).every(k => ['icon', 'image', 'mask', 'detail', 'checked', 'edit', 'move', 'order'].includes(k)) &&
            (item.tile.order === undefined || integer(item.tile.order, 0, 1000000)) &&
            (item.tile.move === undefined || item.tile.move === 'primary' || item.tile.move === 'secondary') &&
            (item.tile.edit === undefined || validEdit(item.tile.edit)) &&
            (item.tile.mask === undefined || (item.tile.image === undefined && validMask(item.tile.mask))) &&
            (item.tile.checked === undefined || typeof item.tile.checked === 'boolean') &&
            (item.tile.icon === undefined || text(item.tile.icon, 32)) &&
            (item.tile.detail === undefined || text(item.tile.detail, 128)) &&
            (item.tile.image === undefined || image(item.tile.image)))) &&
          (item.style === undefined || item.style === 'primary' || item.style === 'secondary' || item.style === 'destructive') &&
          (item.confirm === undefined || text(item.confirm)) && (item.disabled === undefined || typeof item.disabled === 'boolean');
      case 'link':
        return only('label', 'url') && label && !!linkHost(item.url);
      case 'input':
        return only('id', 'label', 'value', 'placeholder', 'required', 'submitActionId', 'keyboard', 'lines') &&
          (item.keyboard === undefined || (typeof item.keyboard === 'string' &&
            ['text', 'email', 'number', 'decimal', 'phone'].includes(item.keyboard))) &&
          (item.lines === undefined || integer(item.lines, 1, item.submitActionId === undefined ? 8 : 1)) &&
          (item.submitActionId === undefined || (scope === 0 && depth === 1 && id(item.submitActionId))) && (item.placeholder === undefined || text(item.placeholder)) &&
          (item.value === undefined || text(item.value, 4096, true)) && (item.required === undefined || typeof item.required === 'boolean');
      case 'choice': {
        const options = new Set<string>();
        return only('id', 'label', 'value', 'options') && Array.isArray(item.options) &&
          item.options.length > 0 && item.options.length <= 64 && item.options.every(option => {
            if (!object(option) || !id(option.id) || options.has(option.id) || !text(option.label) || Object.keys(option).length !== 2) return false;
            options.add(option.id);
            return true;
          }) && (item.value === undefined || (id(item.value) && options.has(item.value)));
      }
      case 'toggle':
        return only('id', 'label', 'value') && (item.value === undefined || typeof item.value === 'boolean');
      default:
        return false;
    }
  }
  // Check depth before serialization, including for malformed incoming trees.
  if (!(menu && value === undefined) && !list(value, 1)) return false;
  const labels = new Set<string>();
  for (const item of menu ?? []) {
    scope++;
    fields.clear();
    if (!object(item) || !text(item.label) || labels.has(item.label.trim())) return false;
    labels.add(item.label.trim());
    if ('blocks' in item) {
      if (Object.keys(item).length !== 2 || !list(item.blocks, 1)) return false;
    } else if (!Object.keys(item).every(k => ['label', 'actionId', 'prompt', 'confirm', 'destructive'].includes(k)) ||
        !action(item.actionId) || (item.destructive !== undefined && typeof item.destructive !== 'boolean') ||
        (item.confirm !== undefined && !text(item.confirm)) ||
        (item.prompt !== undefined && (item.confirm !== undefined || !prompt(item.prompt)))) return false;
  }
  return text(JSON.stringify(menu ? { blocks: value, menu } : value), 48 * 1024);
}

// Verify the envelope and allocation bounds before handing data to native
// decoders. Only a single baseline frame is permitted, with an exact EOI.
export function botImageSize(raw: string) {
  if (!raw || raw.length > 32_768 || raw.length % 4 || !/^[A-Za-z0-9+/]+=*$/.test(raw) || raw.endsWith('===')) return;
  const bytes = toByteArray(raw);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || fromByteArray(bytes) !== raw) return;
  const word = (i: number) => bytes[i] * 256 + bytes[i + 1];
  let size: { width: number; height: number } | undefined;
  let scan = false;
  for (let i = 2; i < bytes.length;) {
    if (bytes[i++] !== 0xff) {
      if (scan) continue;
      return;
    }
    while (bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    if (scan && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) continue;
    if (marker === 0xd9) return scan && i === bytes.length ? size : undefined;
    const length = word(i);
    if (!(length >= 2 && i + length <= bytes.length)) return;
    if (marker === 0xc0) {
      const height = word(i + 3);
      const width = word(i + 5);
      const channels = bytes[i + 7];
      if (size || bytes[i + 2] !== 8 || (channels !== 1 && channels !== 3) || length !== 8 + 3 * channels ||
          !height || height > 1024 || !width || width > 1024) return;
      size = { width, height };
    } else if (marker === 0xda) {
      if (!size || length < 8 || length !== 6 + 2 * bytes[i + 2] || i + length + 2 >= bytes.length) return;
      scan = true;
    } else if (marker !== 0xc4 && marker !== 0xdb && marker !== 0xdd && marker !== 0xfe &&
               !(marker >= 0xe0 && marker <= 0xef)) return;
    i += length;
  }
}
