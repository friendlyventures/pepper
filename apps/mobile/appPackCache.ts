import { fromByteArray, toByteArray } from 'base64-js';
import type { BotCommand, BotView } from './botUi';
import { parseCollectionPack, type CollectionPack } from './collectionPack';

const maxBytes = 4 * 1024 * 1024;
const chunkBytes = 256 * 1024;
const maxResident = 4;

export type AppPackStore = {
  digest(text: string): Promise<string>;
  read(peer: string, key: string): string | undefined;
  write(peer: string, key: string, text: string): void;
  retain(peer: string, keys: Set<string>): void;
};

type Pin = { peer: string; key: string; pack: string };
type Request = (command: BotCommand) => Promise<unknown>;
type Job = Pin & {
  revision: number;
  view(): BotView | undefined;
  online(): boolean;
  ready(): void;
};

export function packPin(peer: string, access: string | undefined, v: BotView): Pin | undefined {
  const block = v.blocks[0];
  const pack = block?.type === 'quickAdd' && block.collection?.pack;
  if (v.approved && v.surface === 'tab' && pack && /^[0-9a-f]{64}$/.test(pack)) {
    const key = JSON.stringify([peer, access, v.botId, v.groupAppRevision, pack]);
    return { peer, key, pack };
  }
}

// Some desktop runtimes lack TextDecoder. decodeURIComponent also rejects
// invalid UTF-8. Split at code point boundaries and keep ASCII runs intact.
function decode(bytes: Uint8Array) {
  if (typeof TextDecoder !== 'undefined' && typeof TextEncoder !== 'undefined') {
    const text = new TextDecoder().decode(bytes);
    const encoded = new TextEncoder().encode(text);
    if (encoded.length !== bytes.length || !bytes.every((b, i) => encoded[i] === b)) return;
    return text;
  }
  const parts: string[] = [];
  for (let i = 0; i < bytes.length;) {
    let end = Math.min(i + 4096, bytes.length);
    while (end < bytes.length && (bytes[end] & 192) === 128) end++;
    if (end - i > 4100) return;
    parts.push(decodeURIComponent(String.fromCharCode(...bytes.subarray(i, end))
      .replace(/[%\x80-\xff]/g, c => '%' + c.charCodeAt(0).toString(16))));
    i = end;
  }
  return parts.join('');
}

async function download(job: Job, request: Request) {
  let bytes: Uint8Array | undefined;
  for (let offset = 0; !bytes || offset < bytes.length; offset += chunkBytes) {
    const view = job.view();
    if (!view || !job.online()) return;
    const reply = await request({ action: 'pack', peer: job.peer, id: view.id,
      revision: view.revision, pack: job.pack, offset }) as {
      pack: string; offset: number; size: number; data: string;
    };
    if (reply?.pack !== job.pack || reply.offset !== offset || !Number.isSafeInteger(reply.size) ||
        reply.size < 1 || reply.size > maxBytes || (bytes && reply.size !== bytes.length)) return;
    const n = Math.min(chunkBytes, reply.size - offset);
    if (typeof reply.data !== 'string' || reply.data.length !== 4 * Math.ceil(n / 3)) return;
    const part = toByteArray(reply.data);
    if (part.length !== n || fromByteArray(part) !== reply.data) return;
    bytes ??= new Uint8Array(reply.size);
    bytes.set(part, offset);
  }
  return job.view() && decode(bytes);
}

async function verified(store: AppPackStore, job: Job, text: string | undefined) {
  if (!text || text.length > maxBytes || await store.digest(text) !== job.pack || !job.view()) return;
  return parseCollectionPack(JSON.parse(text));
}

// One per mailbox. Only one partial download exists at a time. Never put
// parsed rows, artwork, or transient failures into the view's JSON snapshot.
export function createAppPackCache(store: AppPackStore, request: Request) {
  const resident = new Map<string, { peer: string; data: ReadonlyMap<string, CollectionPack> }>();
  const queue = new Map<string, Job>();
  const retry = new Map<string, { until: number; revision: number }>();
  let active: Job | undefined;

  async function load(job: Job) {
    if (!job.view()) return;
    let pack: CollectionPack | undefined;
    try {
      pack = await verified(store, job, store.read(job.peer, job.key));
    } catch { /* Missing or damaged local data can be refetched. */ }
    if (!pack && job.online() && job.view()) {
      try {
        const text = await download(job, request);
        pack = await verified(store, job, text);
        if (text && pack && job.view()) store.write(job.peer, job.key, text);
      } catch { /* Keep the inline view and allow a verified pack even on disk-full. */ }
      if (!pack && job.view() && job.online()) {
        if (retry.size >= 16) retry.delete(retry.keys().next().value!);
        retry.set(job.key, { until: Date.now() + 10_000, revision: job.revision });
      }
    }
    if (!pack || !job.view()) return;
    retry.delete(job.key);
    if (resident.size >= maxResident) resident.delete(resident.keys().next().value!);
    resident.set(job.key, { peer: job.peer, data: new Map([[job.pack, pack]]) });
    job.ready();
  }

  async function drain() {
    if (active) return;
    while (queue.size) {
      const job = queue.values().next().value!;
      queue.delete(job.key);
      if (resident.has(job.key)) continue;
      active = job;
      try { await load(job); } finally { active = undefined; }
    }
  }

  return {
    lookup(pin: Pin) { return resident.get(pin.key)?.data; },
    ensure(job: Job) {
      // The home node advances the UI revision when a shared pack arrives
      // after its view. Do not wait for a timeout in that case.
      const failure = retry.get(job.key);
      if (resident.has(job.key) || (failure && failure.revision === job.revision && failure.until > Date.now()) ||
          (active?.key === job.key && active.revision === job.revision && active.view())) return;
      if (queue.size >= maxResident) queue.delete(queue.keys().next().value!);
      queue.set(job.key, job);
      void drain();
    },
    retain(peer: string, keys: Set<string>) {
      for (const entries of [resident, queue]) {
        for (const [key, value] of entries) if (value.peer === peer && !keys.has(key)) entries.delete(key);
      }
      try { store.retain(peer, keys); } catch { /* Never gate view updates on storage. */ }
    },
  };
}
