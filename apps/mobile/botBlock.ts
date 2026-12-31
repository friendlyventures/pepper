/** Only these inert values cross from a bot into a Pepper control. */
export type BotBlock =
  | { type: 'text'; text: string; style?: 'title' | 'body' | 'caption' | 'success' | 'error' }
  | { type: 'row' | 'stack' | 'grid'; blocks: BotBlock[] }
  | { type: 'section'; label: string; blocks: BotBlock[]; collapsed?: boolean }
  | { type: 'divider' }
  | { type: 'metric'; label: string; value: string; detail?: string }
  | { type: 'chart'; label: string; values: number[]; labels?: string[] }
  | { type: 'progress'; label: string; value: number }
  | { type: 'button'; label: string; actionId: string; style?: 'primary' | 'secondary' | 'destructive'; confirm?: string; disabled?: boolean }
  | { type: 'link'; label: string; url: string }
  | { type: 'input'; id: string; label: string; placeholder?: string; value?: string; required?: boolean }
  | { type: 'choice'; id: string; label: string; options: { id: string; label: string }[]; value?: string }
  | { type: 'toggle'; id: string; label: string; value?: boolean };

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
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

export function isBotBlocks(value: unknown): value is BotBlock[] {
  const fields = new Set<string>();
  let count = 0;
  function list(items: unknown, depth: number, section = false): boolean {
    return depth <= 4 && Array.isArray(items) && items.length > 0 && items.length <= 128 &&
      items.every(item => valid(item, depth, section));
  }
  function valid(item: unknown, depth: number, section: boolean): boolean {
    if (++count > 128 || !object(item)) return false;
    const only = (...keys: string[]) => Object.keys(item).every(key => key === 'type' || keys.includes(key));
    const label = text(item.label);
    if (item.type === 'input' || item.type === 'choice' || item.type === 'toggle') {
      if (section || !label || !id(item.id) || fields.has(item.id)) return false;
      fields.add(item.id);
    }
    switch (item.type) {
      case 'text':
        return only('text', 'style') && text(item.text, 4096) && (item.style === undefined ||
          (typeof item.style === 'string' && ['title', 'body', 'caption', 'success', 'error'].includes(item.style)));
      case 'row': case 'stack': case 'grid':
        return only('blocks') && list(item.blocks, depth + 1, section);
      case 'section':
        return only('blocks', 'label', 'collapsed') && label &&
          (item.collapsed === undefined || typeof item.collapsed === 'boolean') && list(item.blocks, depth + 1, true);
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
        return only('label', 'actionId', 'style', 'confirm', 'disabled') && label && id(item.actionId) &&
          (item.style === undefined || item.style === 'primary' || item.style === 'secondary' || item.style === 'destructive') &&
          (item.confirm === undefined || text(item.confirm)) && (item.disabled === undefined || typeof item.disabled === 'boolean');
      case 'link':
        return only('label', 'url') && label && !!linkHost(item.url);
      case 'input':
        return only('id', 'label', 'value', 'placeholder', 'required') && (item.placeholder === undefined || text(item.placeholder)) &&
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
  return list(value, 1) && text(JSON.stringify(value), 48 * 1024);
}
