import type { CallRecord } from './calling';
import type { Message } from './model';

// Anchor events to existing chronological rows (including collapsed albums).
// Calls have their own read cursor and never enter the message data source.
export function callTimeline<T extends Pick<Message, 'createdAt'>>(
  peer: string, history: readonly CallRecord[] | undefined, rows: readonly T[],
  { hasOlder, hasNewer }: { hasOlder?: boolean; hasNewer?: boolean } = {},
) {
  const before = new Map<T, CallRecord[]>();
  const tail: CallRecord[] = [];
  const events = history?.filter(row => row.peer === peer).sort((a, b) => a.startedAt - b.startedAt);
  if (!events?.length || (!rows.length && (hasOlder || hasNewer))) return { before, tail };
  const seen = new Set<string>();
  let next = 0;
  for (const event of events) {
    if (seen.has(event.id) || (hasOlder && event.startedAt < rows[0].createdAt)) continue;
    seen.add(event.id);
    while (next < rows.length && rows[next].createdAt <= event.startedAt) next++;
    const anchor = rows[next];
    if (anchor) {
      const items = before.get(anchor);
      if (items) items.push(event);
      else before.set(anchor, [event]);
    } else if (!hasNewer) tail.push(event);
  }
  return { before, tail };
}

export function callDuration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return (hours ? hours + ':' + two(minutes % 60) : minutes) + ':' + two(seconds % 60);
}

export function callEventLabel(row: CallRecord) {
  const direction = row.incoming ? 'Incoming' : 'Outgoing';
  const outcome = { missed: 'Missed', declined: 'Declined', failed: 'Failed', cancelled: 'Cancelled', completed: direction }[row.outcome];
  const duration = row.outcome === 'completed' && row.durationMs > 0 ? ' · ' + callDuration(row.durationMs) : '';
  return outcome + (row.peer.startsWith('group:') ? ' group call' : row.kind === 'voice' ? ' voice call' : ' video call') + duration;
}
