import { registerVideoEviction, videoVictims } from '../../../mobile/videoReplay';
import type { temporaryVideo } from './videoStorage';

// Only validated downloads enter this OPFS directory. The renderer can seek
// into the same File after navigating back, without copying gigabytes in JS.
type Entry = {
  key: string; touched: number; size: number; readers: number; handle: FileSystemFileHandle;
};
const entries = new Map<string, Entry>();
let directory: FileSystemDirectoryHandle;

// Serialize lookup, promotion and removal, never the download or playback.
let tail = Promise.resolve();
function serial<T>(work: () => Promise<T>) {
  const task = tail.then(work);
  tail = task.then(() => {}, () => {});
  return task;
}

async function remove(entry: Entry) {
  entries.delete(entry.key);
  await directory.removeEntry(entry.handle.name).catch(() => {});
}

async function trim() {
  for (const key of videoVictims([...entries.values()])) {
    const entry = entries.get(key);
    if (entry && !entry.readers) await remove(entry);
  }
}

async function open() {
  if (directory) return;
  const root = await navigator.storage.getDirectory();
  const cache = await root.getDirectoryHandle('pepper-video-replay', { create: true });
  for await (const handle of cache.values()) {
    const match = /^([a-f0-9]{64})-(\d{13})\.mp4$/.exec(handle.name);
    if (handle.kind !== 'file' || !match) continue;
    const [, key, time] = match;
    const { size } = await handle.getFile();
    entries.set(key, { key, touched: Number(time), size, readers: 0, handle });
  }
  directory = cache;
  await trim();
}

export function discardReplay(key?: string) {
  void serial(async () => {
    await open();
    for (const entry of entries.values()) {
      if (key === undefined || key === entry.key) await remove(entry);
    }
  });
}

registerVideoEviction(discardReplay);
// Expire cold files on launch even if this session never watches a movie.
void serial(open);

// Electron supports atomic moves inside OPFS. Encode the last use in the
// filename so refreshing recency doesn't rewrite the entire file.
async function touch(entry: Entry) {
  const name = entry.key + '-' + entry.touched + '.mp4';
  if (name === entry.handle.name) return;
  const handle = entry.handle as FileSystemFileHandle & {
    move(destination: FileSystemDirectoryHandle, name: string): Promise<void>;
  };
  await handle.move(directory, name);
}

function lease(entry: Entry, file: File) {
  entry.readers++;
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await serial(async () => {
      entry.readers--;
      if (!entry.readers) await trim();
    });
  };
  return { file, release };
}

export function cachedVideo(key: string, size: number, active: () => boolean, mode: 'play' | 'poster') {
  return serial(async () => {
    await open();
    const entry = entries.get(key);
    if (!entry || !active()) return;
    if (entry.size !== size || videoVictims([entry]).length) {
      if (!entry.readers) await remove(entry);
      return;
    }
    try {
      if (mode === 'play' && !entry.readers) {
        entry.touched = Date.now();
        await touch(entry);
      }
      const file = await entry.handle.getFile();
      if (file.size !== size) throw new Error('Incomplete video.');
      if (active()) return lease(entry, file);
    } catch {
      if (!entry.readers) await remove(entry);
    }
  }).catch(() => undefined);
}

export function keepVideo(key: string, clip: Awaited<ReturnType<typeof temporaryVideo>>, active: () => boolean) {
  return serial(async () => {
    try { await open(); } catch { return clip; }
    if (!active() || entries.has(key)) return clip;
    const entry = { key, handle: clip.handle, size: clip.file.size, readers: 0, touched: Date.now() };
    // Preserve the scratch file if promotion fails, e.g. insufficient space.
    try { await touch(entry); } catch { return clip; }
    try {
      const file = await entry.handle.getFile();
      if (!active()) throw new Error('Video unavailable.');
      entries.set(key, entry);
      const held = lease(entry, file);
      await trim();
      return held;
    } catch (error) {
      await remove(entry);
      throw error;
    }
  });
}
