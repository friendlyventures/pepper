import type { openDatabaseSync } from 'expo-sqlite';

import { classifyShared } from './classifyShared';
import type { Message } from './model';

export type SearchFilter = 'all' | 'chats' | 'messages' | 'media' | 'files' | 'links';
export type SearchPage = { messages: Message[]; next?: string };

export function foldSearch(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

export function searchText(message: Message) {
  const file = message.attachment?.kind === 'file' ? message.attachment.name : '';
  return message.body && file ? message.body + '\n' + file : message.body || file;
}

// Flags overlap. For example, a photo caption can also contain a link.
const flags = { all: 0, chats: 0, messages: 0, media: 1, files: 2, links: 4 };
// Preserve the schema for older bundles. Only link searches need to
// revisit rows written before bare domains were recognized.
const indexedBareDomains = 8;
function project(message: Message) {
  let kinds = indexedBareDomains;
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
      WHERE s.sender IS NULL OR ((?=0 OR (s.kinds & ?)<>0) AND instr(s.terms,?)>0)
         OR b.sequence=(SELECT sequence FROM batch ORDER BY stamp,sequence LIMIT 1)
      ORDER BY b.stamp DESC,b.sequence DESC LIMIT 128
    `, peer ?? null, stamp, sequence, peer ?? null, stamp, sequence,
    mask, flags.links, indexedBareDomains, mask, mask, needle);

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
