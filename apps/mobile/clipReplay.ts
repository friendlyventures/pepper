import { Directory, File, Paths } from 'expo-file-system';
import type { ChatsProps, Message } from './model';
import { downloadClip, removeClip } from './receivedVideoFile';
import { registerVideoEviction, videoReplayKey, videoVictims } from './videoReplay';

type Entry = { key: string; size: number; touched: number; file: File; readers: number };
type Loader = ChatsProps['loadVideo'];
export type ClipLease = { file: File; release: () => void; invalidate: () => void };

// Only completed, authorized downloads enter this directory. Keep recency in
// the filename so a restart needs no database or reads of the actual movies.
const directory = () => new Directory(Paths.cache, 'video-replay');
const entries = new Map<string, Entry>();
let indexed = false;

function discard(entry: Entry) {
  if (entries.get(entry.key) !== entry) return;
  entries.delete(entry.key);
  removeClip(entry.file);
}

function trim() {
  for (const key of videoVictims([...entries.values()])) {
    const entry = entries.get(key);
    if (entry && !entry.readers) discard(entry);
  }
}

function index() {
  if (indexed) return;
  const dir = directory();
  if (dir.exists) {
    for (const file of dir.list()) {
      if (!(file instanceof File)) continue;
      const match = /^([a-f0-9]{64})-(\d{13})\.mp4$/.exec(file.name);
      if (!match || !file.size) { removeClip(file); continue; }
      const key = match[1];
      const touched = Number(match[2]);
      const old = entries.get(key);
      if (old && old.touched >= touched) { removeClip(file); continue; }
      if (old) discard(old);
      entries.set(key, { key, touched, size: file.size, file, readers: 0 });
    }
  }
  indexed = true;
  trim();
}

registerVideoEviction(key => {
  // Authorization changes take precedence even over active players.
  try {
    if (key === undefined) {
      entries.clear();
      indexed = false;
      const dir = directory();
      if (dir.exists) dir.delete();
    } else {
      index();
      const entry = entries.get(key);
      if (entry) discard(entry);
    }
  } catch { /* The OS may have evicted the directory already. */ }
});

function hold(entry: Entry): ClipLease {
  entry.readers++;
  return {
    file: entry.file,
    release() {
      // Keep the path stable while either a player or a decoder holds it.
      const name = entry.key + '-' + entry.touched + '.mp4';
      if (--entry.readers === 0 && entries.get(entry.key) === entry && name !== entry.file.name) {
        try { entry.file.rename(name); } catch { /* Keep the older timestamp on disk. */ }
      }
      trim();
    },
    invalidate() { discard(entry); },
  };
}

// The thumbnail decoder may borrow an existing movie but never starts a full download.
export function cachedClip(message: Message, load: Loader) {
  return borrow(message, videoReplayKey(message, load), false);
}

export function hasCachedClip(message: Message, load: Loader) {
  return !!availableClip(message, videoReplayKey(message, load));
}

function availableClip(message: Message, key: string | undefined) {
  if (!key) return;
  try {
    index();
    const entry = entries.get(key);
    if (!entry) return;
    if (entry.file.size !== message.image?.size || (!entry.readers && videoVictims([entry]).length)) {
      discard(entry);
      return;
    }
    return entry;
  } catch { return; }
}

function borrow(message: Message, key: string | undefined, playback: boolean): ClipLease | undefined {
  const entry = availableClip(message, key);
  if (!entry) return;
  if (playback) entry.touched = Date.now();
  return hold(entry);
}

export async function playClip(message: Message, load: Loader, active: () => boolean): Promise<ClipLease> {
  if (!active()) throw new Error('Video unavailable.');
  const key = videoReplayKey(message, load);
  const hit = borrow(message, key, true);
  if (hit) return hit;
  // Don't force a user to clear space that our own idle replays occupy.
  const size = message.image?.size ?? 0;
  if (key && Paths.availableDiskSpace < size) {
    for (const entry of [...entries.values()].sort((a, b) => a.touched - b.touched)) {
      if (!entry.readers) discard(entry);
      if (Paths.availableDiskSpace >= size) break;
    }
  }
  const file = await downloadClip(message, load, active);
  if (!active() || (key && key !== videoReplayKey(message, load))) {
    removeClip(file);
    throw new Error('Video unavailable.');
  }
  if (key) {
    const concurrent = borrow(message, key, true);
    if (concurrent) {
      removeClip(file);
      return concurrent;
    }
    try {
      const dir = directory();
      dir.create({ idempotent: true });
      const touched = Date.now();
      file.moveSync(new File(dir, key + '-' + touched + '.mp4'));
      const entry = { key, size: file.size, touched, file, readers: 0 };
      entries.set(key, entry);
      const lease = hold(entry);
      trim();
      return lease;
    } catch { /* Keep the validated scratch file playable if persistence failed. */ }
  }
  return { file, release: () => removeClip(file), invalidate: () => {} };
}
