import { fromByteArray, toByteArray } from 'base64-js';
import type { ObserveTransfer } from './transfers';

export const MAX_LARGE_FILE_BYTES = 4 * 1024 ** 3;
const chunkBytes = 1024 * 1024;

// Only the platform adapter can map a handle to a file. Never interpret an
// incoming file name or an ID from another client as a local path.
export type LargeFileAdapter = {
  prune?(keep: string[]): Promise<void>;
  read(id: string, offset: number, length: number): Promise<string>;
  release(id: string): Promise<void>;
  begin(name: string, size: number): Promise<string | null>;
  write(id: string, offset: number, data: string): Promise<void>;
  finish(id: string): Promise<void>;
  abort(id: string): Promise<void>;
};

let adapter: LargeFileAdapter | undefined;

export function registerLargeFiles(files: LargeFileAdapter) {
  adapter = files;
}

export function largeFilesAvailable() {
  return !!adapter;
}

// Windows reconciles inside Electron before allowing a new file to be staged.
// Older native bridges have no prune method. Neither needs a second queue read.
export async function reconcileUploads(readQueue: () => string[]) {
  if (!adapter?.prune) return;
  try {
    const keep = readQueue();
    if (keep.every(validFileId)) await adapter.prune(keep);
  } catch {
    // A locked database or incomplete native cleanup can wait until next launch.
    // In particular, a failed read must never become an empty keep list.
  }
}

export function validFileId(id: string) {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}

// Album selections reserve UUIDv8 for the submission. A local file handle
// remains a UUIDv4, never the album ID or an ID received from a peer.
function validSubmission(id: string) {
  if (validFileId(id)) return true;
  const match = typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-8a([2-6])([0-5])-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.exec(id);
  return !!match && match[2] < match[1];
}

export async function discardFile(id: string) {
  if (!adapter || !validFileId(id)) throw new Error('File unavailable.');
  await adapter.release(id);
}

export function checkChunk(data: string, size: number) {
  if (typeof data !== 'string' || data.length !== Math.ceil(size / 3) * 4 ||
      data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) !== size ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) throw new Error('Incomplete file chunk.');
}

// Register just one observer per attempt, regardless of how many native
// transfers it takes. An old sample must not move progress backwards.
function progress(size: number, observe?: ObserveTransfer, cancelable = false) {
  let completed = 0;
  let cancelled = false;
  let retrying = false;
  let read: Parameters<ObserveTransfer>[0];
  let cancel: (() => Promise<void>) | undefined;
  let route: (() => Promise<number>) | undefined;
  observe?.(async () => {
    const sample = read;
    const fraction = await sample?.();
    // Opening another connection is not progress. Hold the retry label until
    // bytes arrive, or until a verified write on bridges without byte counts.
    if (sample === read && fraction === 'retrying') retrying = true;
    if (sample !== read || typeof fraction !== 'number' || !(fraction > 0 && fraction <= 1)) {
      return retrying ? 'retrying' : completed / size;
    }
    retrying = false;
    // Only the acknowledgement or successful local write finishes a piece.
    return (completed + Math.min(fraction, 0.99) * Math.min(size - completed, chunkBytes)) / size;
  }, cancelable ? async () => {
    if (completed >= size) return;
    cancelled = true;
    await cancel?.();
  } : undefined, async () => route?.() ?? 0);
  const track: ObserveTransfer = (sample, stop, path) => {
    read = sample;
    cancel = stop;
    route = path;
  };
  return {
    track,
    advance(offset: number) { completed = offset; retrying = false; read = cancel = undefined; },
    check() { if (cancelled) throw new UploadCancelled(); },
  };
}

export class UploadCancelled extends Error {}
export class StagedFileUnavailable extends Error {}

// The node's offset is authoritative, including after a lost acknowledgement
// or a process restart. Only the final message publishes the staged bytes.
export async function uploadFile(localId: string, submissionId: string, size: number,
  request: (body: object, observe?: ObserveTransfer) => Promise<{ offset: number }>,
  active: () => boolean, observe?: ObserveTransfer) {
  const files = adapter;
  if (!files || !validFileId(localId) || !validSubmission(submissionId) ||
      !Number.isSafeInteger(size) || size <= 4 * chunkBytes || size > MAX_LARGE_FILE_BYTES) {
    throw new StagedFileUnavailable();
  }
  const transfer = progress(size, observe, true);
  function check() {
    transfer.check();
    if (!active()) throw new Error('Upload interrupted.');
  }
  const source = { id: submissionId, size };
  check();
  // The native transfer entry point only accepts media. The resume probe
  // carries no bytes, so send it as a control request and recheck cancellation.
  let { offset } = await request({ action: 'status', ...source });
  check();
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size ||
      (offset !== size && offset % chunkBytes)) throw new Error('Invalid resume position.');
  transfer.advance(offset);
  while (offset < size) {
    const length = Math.min(chunkBytes, size - offset);
    let data: string;
    try {
      data = await files.read(localId, offset, length);
      checkChunk(data, length);
    } catch {
      check();
      throw new StagedFileUnavailable();
    }
    check();
    const next = await request({ action: 'put', ...source, data, offset }, transfer.track);
    check();
    if (next.offset !== offset + length) throw new Error('Unconfirmed file chunk.');
    offset = next.offset;
    transfer.advance(offset);
  }
  return transfer.track;
}

// A share owns its own staging area. It must never replace the adapter used
// by concurrent downloads or open a separate Save dialog for each item.
export type DownloadSink = {
  active: () => boolean;
  write: (offset: number, data: string) => Promise<void>;
};

// A queued visual is still owned by the durable outbox. Use the same
// bounded, ordered reads as uploads and never open a user save dialog.
function stagedReader(id: string, size: number) {
  const files = adapter;
  if (!files || !validFileId(id) || !Number.isSafeInteger(size) || size <= 4 * chunkBytes || size > MAX_LARGE_FILE_BYTES) {
    throw new StagedFileUnavailable();
  }
  return async (offset: number) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size || offset % chunkBytes) throw new StagedFileUnavailable();
    const length = Math.min(chunkBytes, size - offset);
    const data = await files.read(id, offset, length);
    checkChunk(data, length);
    return data;
  };
}

export async function stagedChunk(id: string, size: number, offset: number) {
  return stagedReader(id, size)(offset);
}

export async function readStagedMedia(id: string, size: number, sink: DownloadSink) {
  const read = stagedReader(id, size);
  for (let offset = 0; offset < size; offset += chunkBytes) {
    if (!sink.active()) throw new Error('Media unavailable.');
    const data = await read(offset);
    if (!sink.active()) throw new Error('Media unavailable.');
    await sink.write(offset, data);
  }
}

export function readChunkedPhoto(size: number, active: () => boolean,
  read: (sink: DownloadSink) => Promise<void>) {
  return readBoundedFile(size, 8 * chunkBytes, active, read);
}

// Each chunk has independent base64 padding. Only stills and small document
// previews use this path. Saving the original always supports streaming.
export async function readBoundedFile(size: number, limit: number, active: () => boolean,
  read: (sink: DownloadSink) => Promise<void>) {
  if (!Number.isSafeInteger(size) || size <= 4 * chunkBytes || size > limit || !active()) {
    throw new Error('File unavailable.');
  }
  const bytes = new Uint8Array(size);
  let next = 0;
  await read({
    active,
    async write(offset, data) {
      if (!active() || offset !== next) throw new Error('File unavailable.');
      const chunk = toByteArray(data);
      bytes.set(chunk, offset);
      next += chunk.length;
    },
  });
  if (next !== size || !active()) throw new Error('Incomplete file.');
  return fromByteArray(bytes);
}

export async function saveFile(name: string, size: number, check: () => void,
  fetch: (offset: number, observe: ObserveTransfer, verify: () => void) => Promise<{ data: string }>, observe: ObserveTransfer,
  sink?: DownloadSink) {
  if (!Number.isSafeInteger(size) || size <= 4 * chunkBytes || size > MAX_LARGE_FILE_BYTES) {
    throw new Error('Unsupported file size.');
  }
  function verify() {
    if (sink && !sink.active()) throw new Error('Sharing cancelled.');
    check();
  }
  async function download(write: DownloadSink['write']) {
    const transfer = progress(size, observe);
    for (let offset = 0; offset < size; offset += chunkBytes) {
      verify();
      const { data } = await fetch(offset, transfer.track, verify);
      verify();
      const length = Math.min(chunkBytes, size - offset);
      checkChunk(data, length);
      await write(offset, data);
      transfer.advance(offset + length);
    }
    verify();
  }
  if (sink) return download(sink.write);
  const files = adapter;
  if (!files) throw new Error('File unavailable.');
  check();
  const id = await files.begin(name, size);
  if (id === null) return;
  if (!validFileId(id)) throw new Error('Invalid download handle.');
  try {
    await download((offset, data) => files.write(id, offset, data));
    await files.finish(id);
  } catch (error) {
    await files.abort(id).catch(() => {});
    throw error;
  }
}
