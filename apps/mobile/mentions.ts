import type { Mention, Person } from './model';

export type MentionChoice = { kind: 'person'; person: Person } | { kind: 'gif' };
export type MentionMenu = { start: number; end: number; query: string; choices: MentionChoice[] };
export type MentionPart = { text: string; start: number; person?: Person };
export type MentionSelection = { start: number; end: number };
export type MentionDraft = { text: string; mentions: Mention[] };

export const maxMentions = 32;

function participants(peer: Person, account: Person) {
  if (peer.saved || peer.deleted || peer.id === account.id) return [];
  const roster = peer.group ? peer.group.members : [account, peer];
  return roster.filter(person => person.id && !person.deleted && !person.saved && !person.group);
}

export function mentionMember(id: string, peer: Person, account: Person): Person | undefined {
  return participants(peer, account).find(person => person.id === id);
}

// Match the node's label limits. Never turn a display name such as "@gif"
// into a command that could submit the rest of the draft to GIF search.
function validLabel(label: string) {
  return /[^\p{Cf}]/u.test(label) && !/[\s@/\\:<>`\p{Cc}\p{Cs}\p{Bidi_Control}\ufffd]/u.test(label) &&
    !/www\.|\*\*|__|~~/i.test(label) &&
    (label.length * 3 <= 100 || new TextEncoder().encode(label).length <= 100);
}

function firstName(person: Person) {
  for (const word of person.name.split(/\s+/)) {
    const label = word.replace(/\*\*|__|~~|`/g, '').replace(/^@+/, '');
    if (validLabel(label)) return label;
  }
}

function fold(value: string) {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

export function mentionMenu(text: string, caret: number, peer: Person, account: Person, allowGif = true): MentionMenu | null {
  if (!Number.isInteger(caret) || caret < 1 || caret > text.length || /^@gif /i.test(text)) return null;
  // Only start on a standalone trigger, never within an email or URL.
  const start = text.lastIndexOf('@', caret - 1);
  if (start < 0 || (start > 0 && !/[\s([{"“‘]/.test(text[start - 1]))) return null;
  const query = text.slice(start + 1, caret);
  if (query.trim() !== query || /[^\S ]|[@/\\:?!,;#]/.test(query)) return null;
  const prefix = fold(query);
  const choices: MentionChoice[] = [];
  if (allowGif && start === 0 && caret === text.length && 'gif'.startsWith(prefix)) choices.push({ kind: 'gif' });
  const seen = new Set([account.id]);
  for (const person of participants(peer, account)) {
    const label = firstName(person);
    if (seen.has(person.id) || !label) continue;
    seen.add(person.id);
    const name = fold(person.name.trim()).replace(/\s+/g, ' ');
    if (name.startsWith(prefix) || fold(label).startsWith(prefix) || name.split(/[\s@-]+/).some(word => word.startsWith(prefix))) {
      choices.push({ kind: 'person', person });
    }
  }
  return choices.length ? { start, end: caret, query, choices } : null;
}

// Ranges use the same UTF-16 indices as TextInput and the browser. Treat
// malformed metadata as plain text. Never infer identity by matching names.
export function validMentions(text: string, mentions?: readonly Mention[]): Mention[] {
  if (!Array.isArray(mentions) || mentions.length > maxMentions) return [];
  let end = 0;
  for (const item of mentions) {
    if (!item || typeof item.id !== 'string' || !item.id ||
        !Number.isInteger(item.start) || item.start < end ||
        !Number.isInteger(item.length) || item.length <= 0) return [];
    end = item.start + item.length;
    if (end > text.length || !validLabel(text.slice(item.start, end))) return [];
  }
  return mentions.map(({ id, start, length }) => ({ id, start, length }));
}

export function mentionParts(text: string, mentions: readonly Mention[] | undefined, peer: Person, account: Person): MentionPart[] {
  const parts: MentionPart[] = [];
  let start = 0;
  for (const item of validMentions(text, mentions)) {
    const person = mentionMember(item.id, peer, account);
    if (!person) continue;
    if (start < item.start) parts.push({ text: text.slice(start, item.start), start });
    start = item.start + item.length;
    parts.push({ text: text.slice(item.start, start), start: item.start, person });
  }
  if (start < text.length) parts.push({ text: text.slice(start), start });
  return parts;
}

export function trimMentions(text: string, mentions?: readonly Mention[]): MentionDraft {
  const offset = text.length - text.trimStart().length;
  const ranges = validMentions(text, mentions);
  return { text: text.trim(), mentions: offset ? ranges.map(m => ({ ...m, start: m.start - offset })) : ranges };
}

// Keep tokens entirely outside the edit. Overwriting part of a name turns
// it back into ordinary text. A known selection resolves repeated names.
export function editMentions(before: string, after: string, mentions?: readonly Mention[], previousSelection?: MentionSelection): Mention[] {
  const ranges = validMentions(before, mentions);
  if (!ranges.length || before === after) return ranges;
  const delta = after.length - before.length;
  let prefix = 0;
  while (prefix < before.length && before[prefix] === after[prefix]) prefix++;
  let suffix = before.length;
  while (suffix && before[suffix - 1] === after[suffix - 1 + delta]) suffix--;
  // With identical text on both sides of an edit there can be several
  // valid alignments. Only keep unambiguous spans without a selection.
  let start = Math.min(prefix, suffix, suffix + delta);
  let end = Math.max(suffix, prefix, prefix - delta);
  if (previousSelection && previousSelection.start >= 0 && previousSelection.end <= before.length &&
      previousSelection.start <= prefix && previousSelection.end >= suffix) {
    const { start: left, end: right } = previousSelection;
    if (left === right && delta < 0) {
      start = left + delta;
      end = right;
    } else if (right >= left && right - left + delta >= 0) {
      start = left;
      end = right;
    }
  }
  return ranges.flatMap(m => {
    if (m.start + m.length <= start) return [m];
    if (m.start >= end) return [{ ...m, start: m.start + delta }];
    return [];
  });
}

export function gifCompletion() {
  const text = '@gif ';
  return { text, mentions: [] as Mention[], caret: text.length };
}

export function insertMention(text: string, mentions: readonly Mention[] | undefined, menu: MentionMenu,
  choice: MentionChoice): MentionDraft & { caret: number } {
  const { start, end, query } = menu;
  const ranges = validMentions(text, mentions);
  // A tap can race another keystroke or a chat change.
  if (text.slice(start, end) !== '@' + query || !menu.choices.some(item =>
    choice.kind === 'gif' ? item.kind === 'gif' : item.kind === 'person' && item.person.id === choice.person.id)) {
    return { text, mentions: ranges, caret: Math.min(end, text.length) };
  }
  if (choice.kind === 'gif') {
    if (start !== 0 || end !== text.length) return { text, mentions: ranges, caret: end };
    return gifCompletion();
  }
  const name = firstName(choice.person);
  if (!name) return { text, mentions: ranges, caret: end };
  const suffix = text.slice(end);
  const space = !suffix || !/^[\s.,;:!?)\]}]/.test(suffix);
  const next = text.slice(0, start) + name + (space ? ' ' : '') + suffix;
  const updated = editMentions(text, next, ranges, { start, end });
  if (updated.length < maxMentions) {
    updated.push({ id: choice.person.id, start, length: name.length });
    updated.sort((a, b) => a.start - b.start);
  }
  return { text: next, mentions: updated, caret: start + name.length + (space || suffix.startsWith(' ') ? 1 : 0) };
}
