import type { ChatsProps, Message, Person } from '../../mobile/model';

export type QuickMatch = { person: Person; parts: { text: string; matched: boolean }[]; section?: 'Recent' | 'Frequent' };

const recentLimit = 3;
const rowHeight = 40;
const sectionHeight = 24;

// Freeze on open. Count our own sends, so a chatty group can't displace
// the people we actually contact. A tie favors the most recent send.
export function quickFrequent(messages: readonly Message[], accountId: string, history?: ChatsProps['history']): string[] {
  let recipients = history?.recentRecipients?.(accountId);
  if (!recipients) {
    // In-memory demos supply the actual transcript instead of summaries.
    recipients = [];
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 1000) && recipients.length < 200; i--) {
      const m = messages[i];
      if (m.sender === accountId && !m.botNotice && m.status !== 'failed' && m.status !== 'queued' && m.status !== 'received') {
        recipients.push(m.recipient);
      }
    }
  }
  const counts = new Map<string, number>();
  for (const id of recipients) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

function rank(person: Person, query: string) {
  const name = person.name.normalize('NFC');
  const text = fold(name);
  const prefix = (index: number) => !index || /[\s._-]/.test(text[index - 1]);
  // Prefer whole names, then first/last name prefixes, then substrings.
  // For disjoint letters prefer initials over a scattered match.
  const hit = text.indexOf(query);
  let score = 0;
  const ranges: number[] = [];
  if (hit >= 0) {
    score = text === query ? 6 : hit === 0 ? 5 : prefix(hit) ? 4 : 3;
    for (let i = 0; i < query.length; i++) ranges.push(hit + i);
  } else {
    query = query.replace(/\s/g, '');
    for (const initials of [true, false]) {
      ranges.length = 0;
      for (let i = 0; i < text.length && ranges.length < query.length; i++) {
        if (text[i] === query[ranges.length] && (!initials || prefix(i))) ranges.push(i);
      }
      if (ranges.length === query.length) {
        score = initials ? 2 : 1;
        break;
      }
    }
    if (!score) return;
  }
  // Match indices belong to the folded text. Keep accent marks and whole
  // surrogate pairs in the displayed spelling, coalescing adjacent runs.
  const parts: QuickMatch['parts'] = [];
  let cursor = 0, next = 0;
  for (const char of name) {
    const length = fold(char).length;
    const last = parts.at(-1);
    const matched = length ? ranges[next] === cursor : !!last?.matched;
    cursor += length;
    while (ranges[next] < cursor) next++;
    if (last?.matched === matched) last.text += char;
    else parts.push({ text: char, matched });
  }
  return { person, parts, score };
}

// Supply all contacts (including Saved Messages), latest-message order and
// most recently visited IDs first. The current chat is never a destination.
export function quickMatches(contacts: readonly Person[], sorted: readonly Person[], current: string | undefined,
  recent: readonly string[], query: string, frequentIds: readonly string[] = []): QuickMatch[] {
  const needle = fold(query).trim().replace(/\s+/g, ' ');
  const eligible = new Map(contacts.filter(p => !p.deleted && p.id !== current).map(p => [p.id, p]));
  if (!needle) {
    const matches: QuickMatch[] = [];
    function append(section: QuickMatch['section'], ids: readonly string[], limit: number) {
      const start = matches.length;
      for (const id of ids) {
        const person = eligible.get(id);
        if (!person) continue;
        eligible.delete(id);
        matches.push({ person, parts: [{ text: person.name, matched: false }], section: matches.length === start ? section : undefined });
        if (matches.length - start === limit) break;
      }
    }
    append('Recent', [...recent, ...sorted.map(p => p.id)], recentLimit);
    append('Frequent', frequentIds, 8);
    return matches;
  }
  const ordered: Person[] = [];
  for (const id of [...recent, ...sorted.map(p => p.id)]) {
    const person = eligible.get(id);
    if (person) ordered.push(person);
    eligible.delete(id);
  }
  // Saved Messages and contacts without an existing thread can be absent
  // from the inbox. Keep them reachable without inventing a new conversation.
  ordered.push(...eligible.values());
  return ordered.map(person => rank(person, needle)).filter(result => !!result).sort((a, b) => b.score - a.score);
}

export function visitChat(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter(peer => peer !== id)].slice(0, 24);
}

export function quickKey(key: string, selected: number, count: number): number | 'open' | 'dismiss' | undefined {
  if (key === 'Escape') return 'dismiss';
  if (!count) return;
  if (key === 'Enter') return 'open';
  if (key === 'ArrowUp' || key === 'Shift+Tab') return (selected + count - 1) % count;
  if (key === 'ArrowDown' || key === 'Tab') return (selected + 1) % count;
}

// A section label belongs to its first row, never a keyboard destination.
// Only the first recentLimit + 1 entries can carry a heading.
export function quickItem(rows: readonly QuickMatch[], index: number) {
  let offset = index * rowHeight;
  for (let i = 0; i < index && i <= recentLimit; i++) if (rows[i]?.section) offset += sectionHeight;
  return { index, offset, length: rowHeight + (rows[index]?.section ? sectionHeight : 0) };
}

export function quickOffset(rows: readonly QuickMatch[], index: number, currentOffset: number, listHeight: number) {
  const { offset, length } = quickItem(rows, index);
  return Math.max(offset + length - listHeight, Math.min(currentOffset, offset));
}

export function quickLayout(width: number, height: number) {
  const narrow = width < 440;
  const headerHeight = 52, footerHeight = 36;
  const panelHeight = Math.min(396, height - 32);
  return { width: Math.min(380, width - (narrow ? 24 : 32)), height: panelHeight, top: (height - panelHeight) / 2,
    narrow, rowHeight, sectionHeight, headerHeight, footerHeight, listHeight: panelHeight - headerHeight - footerHeight };
}
