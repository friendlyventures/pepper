import type { openDatabaseSync } from 'expo-sqlite';

import { classifyShared } from './classifyShared';
import type { Message } from './model';

export type SearchFilter = 'all' | 'chats' | 'messages' | 'media' | 'files' | 'links';
export type SearchPage = { messages: Message[]; next?: string };

export function foldSearch(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

export function sharedSpeech(message: Message) {
  return message.attachment?.kind === 'voice' && typeof message.voiceTranscript === 'string'
    ? message.voiceTranscript : undefined;
}

export function searchText(message: Message) {
  // Speech is plain text. Never interpret it as a link or index a private preview.
  const { attachment } = message;
  const extra = attachment?.kind === 'file' ? attachment.name : sharedSpeech(message)?.replace(/\s+/g, ' ');
  return message.body && extra ? message.body + '\n' + extra : message.body || extra || '';
}

// The index is accent insensitive, but rendering slices the original UTF-16
// string. A decomposed accent or emoji before a match must not move its ink.
export function matchRange(text: string, needle: string): [number, number] | undefined {
  if (!needle) return;
  const folded = foldSearch(text);
  const at = folded.indexOf(needle);
  if (at < 0) return;
  const end = at + needle.length;
  if (folded.length === text.length && !/\p{M}/u.test(text)) return [at, end];
  let offset = 0, start = -1;
  for (const unit of text.matchAll(/\P{M}\p{M}*/gu)) {
    offset += foldSearch(unit[0]).length;
    if (start < 0 && offset > at) start = unit.index;
    if (offset >= end) return [start, unit.index + unit[0].length];
  }
}

export function searchExcerpt(text: string, range?: [number, number], prefix = '') {
  const line = text.replace(/\s/g, ' ');
  // Keep short messages intact. For late hits, leave enough context to
  // recognize the sentence while keeping the match in the two-line preview.
  let from = 0;
  if (range && line.length > 40 && range[0] > 32) {
    from = range[0] - 18;
    const before = line.lastIndexOf(' ', from - 1) + 1;
    const after = line.indexOf(' ', from);
    if (from - before <= 10) from = before;
    else if (after >= 0 && after < range[0]) from = after + 1;
    else if (/[\uDC00-\uDFFF]/.test(line[from])) from--;
  }
  let until = Math.max(from + 160, range?.[1] ?? 0);
  if (until < line.length) {
    const boundary = line.lastIndexOf(' ', until);
    if (boundary >= Math.max(until - 16, range?.[1] ?? 0)) until = boundary;
    else if (/[\uDC00-\uDFFF]/.test(line[until])) until++;
  }
  if (from) prefix += '…';
  const snippet = prefix + line.slice(from, until) + (until < line.length ? '…' : '');
  const delta = prefix.length - from;
  const match: [number, number] | undefined = range && [range[0] + delta, range[1] + delta];
  return { snippet, match, clipped: from > 0 || until < line.length };
}

export function voiceExcerpt(text: string, searchTerm: string, expanded: boolean) {
  const line = text.replace(/\s+/g, ' ');
  const range = matchRange(line, searchTerm);
  if (!range) return;
  const { snippet, match, clipped } = searchExcerpt(line, range);
  const display = expanded ? line : snippet;
  const [start, end] = expanded || !match ? range : match;
  return { before: display.slice(0, start), match: display.slice(start, end), after: display.slice(end), clipped };
}

// Flags overlap. For example, a photo caption can also contain a link.
const flags = { all: 0, chats: 0, messages: 0, media: 1, files: 2, links: 4 };
// Preserve the schema for older bundles. Only link searches need to
// revisit rows written before bare domains were recognized.
const indexedBareDomains = 8;
// Older bundles can save the new wire field but index only the body.
// Revisit their file rows lazily, including voice notes, once per row.
const indexedSpeech = 16;
function project(message: Message) {
  let kinds = indexedBareDomains | indexedSpeech;
  for (const { kind } of classifyShared(message)) {
    if (kind === 'links') kinds |= flags.links;
    else if (kind === 'files' || kind === 'audio' || kind === 'voice') kinds |= flags.files;
    else kinds |= flags.media;
  }
  return { terms: foldSearch(searchText(message)), kinds };
}

function searchable(query: string, filter: SearchFilter) {
  return filter !== 'chats' && (!!query || filter !== 'all' && filter !== 'messages');
}

function matches(item: ReturnType<typeof project>, query: string, filter: SearchFilter) {
  return (!flags[filter] || !!(item.kinds & flags[filter])) && item.terms.includes(query);
}

export function matchesSearch(message: Message, query: string, filter: SearchFilter) {
  const needle = foldSearch(query.trim());
  return message.status !== 'queued' && message.status !== 'failed' &&
    searchable(needle, filter) && matches(project(message), needle, filter);
}

type Row = { stamp: number; sequence: number; missing: number; message: string; full: number };

export function createSearchIndex(db: ReturnType<typeof openDatabaseSync>) {
  // Persist by wire sender + scoped storage ID. A rowid is only a transient
  // paging tie-breaker. The triggers also cover writes by older OTA bundles.
  db.execSync(`
    CREATE INDEX IF NOT EXISTS history_time ON history(stamp);
    CREATE TABLE IF NOT EXISTS search_items (
      sender TEXT NOT NULL, id TEXT NOT NULL, terms TEXT NOT NULL, kinds INTEGER NOT NULL,
      PRIMARY KEY(sender,id)
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS search_erase AFTER DELETE ON history BEGIN
      DELETE FROM search_items WHERE sender=OLD.sender AND id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS search_invalidate AFTER UPDATE OF message ON history
      WHEN json_extract(OLD.message,'$.body','$.attachment','$.image')
        IS NOT json_extract(NEW.message,'$.body','$.attachment','$.image')
    BEGIN
      DELETE FROM search_items WHERE sender=OLD.sender AND id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS search_invalidate_voice AFTER UPDATE OF message ON history
      WHEN json_extract(OLD.message,'$.voiceTranscript') IS NOT json_extract(NEW.message,'$.voiceTranscript')
    BEGIN
      DELETE FROM search_items WHERE sender=OLD.sender AND id=OLD.id;
    END;
  `);

  function index(message: Message, id: string) {
    const { terms, kinds } = project(message);
    db.runSync('INSERT OR REPLACE INTO search_items VALUES (?,?,?,?)', message.sender, id, terms, kinds);
  }

  function searchPage(query: string, filter: SearchFilter, peer?: string, cursor?: string): SearchPage {
    const needle = foldSearch(query.trim());
    if (!searchable(needle, filter)) return { messages: [] };
    const [stamp, sequence] = cursor ? cursor.split(':').map(Number) : [Number.MAX_SAFE_INTEGER, 0];
    const mask = flags[filter];

    // Both global and scoped searches seek in transcript order. Bound the
    // scan *before* filtering, even for an absent term. Return the last
    // inspected position to advance through slices containing zero matches.
    const rows = db.getAllSync<Row>(`
      WITH batch AS MATERIALIZED (
        SELECT stamp,rowid AS sequence FROM history WHERE ? IS NULL AND (stamp,rowid)<(?,?)
        UNION ALL SELECT stamp,rowid FROM history WHERE conversation=? AND (stamp,rowid)<(?,?)
        ORDER BY stamp DESC,sequence DESC LIMIT 1024
      )
      SELECT b.stamp,b.sequence,s.sender IS NULL AS missing,h.message,
        (SELECT count(*) FROM batch)=1024 AS full
      FROM batch b CROSS JOIN history h ON h.rowid=b.sequence
        LEFT JOIN search_items s ON s.sender=h.sender AND s.id=h.id
          AND (?<>? OR (s.kinds & ?)<>0)
          AND ((s.kinds & ?) = 0 OR (s.kinds & ?)<>0)
      WHERE s.sender IS NULL OR ((?=0 OR (s.kinds & ?)<>0) AND instr(s.terms,?)>0)
         OR b.sequence=(SELECT sequence FROM batch ORDER BY stamp,sequence LIMIT 1)
      ORDER BY b.stamp DESC,b.sequence DESC LIMIT 128
    `, peer ?? null, stamp, sequence, peer ?? null, stamp, sequence,
    mask, flags.links, indexedBareDomains, flags.files, indexedSpeech, mask, mask, needle);

    const messages: Message[] = [];
    const pending = [];
    let next: string | undefined;
    for (const row of rows) {
      const message: Message = JSON.parse(row.message);
      const last = row === rows.at(-1);
      // SQL already matched indexed rows except the final cursor marker.
      if (row.missing || last) {
        const item = project(message);
        if (row.missing) pending.push({ sequence: row.sequence, ...item });
        if (matches(item, needle, filter)) messages.push(message);
      } else {
        messages.push(message);
      }
      if (messages.length === 32 || (last && (row.full || rows.length === 128))) {
        next = row.stamp + ':' + row.sequence;
        break;
      }
    }
    // An upgraded archive fills in as it is searched. Persist a whole
    // batch in one bridge call. No cursor needs to survive interruption.
    if (pending.length) db.runSync(`INSERT OR REPLACE INTO search_items
      SELECT h.sender,h.id,json_extract(m.value,'$.terms'),json_extract(m.value,'$.kinds')
      FROM json_each(?) m CROSS JOIN history h ON h.rowid=json_extract(m.value,'$.sequence')`,
      JSON.stringify(pending));
    return { messages, next };
  }

  return { index, searchPage };
}
