'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const chunk = 1024 * 1024;
const maxSize = 4 * 1024 * 1024 * 1024;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const partialPrefix = '.pepper-';
const validSize = size => Number.isSafeInteger(size) && size > 4 * chunk && size <= maxSize;

function check(condition) {
  if (!condition) throw new Error('Invalid file operation');
}

function lengthAt(size, offset) {
  check(validSize(size) && Number.isSafeInteger(offset) && offset >= 0 && offset < size && offset % chunk === 0);
  return Math.min(chunk, size - offset);
}

// A crash may leave a partial copy or a completed but unsent draft.
// Reconcile only at startup, before the first new draft. A mailbox that
// cannot be read must never be interpreted as an empty outbox.
async function prune(profile, directory) {
  check((await fs.lstat(directory)).isDirectory());
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const db = new DatabaseSync(path.join(profile, 'passkey-mailbox.db'), { readOnly: true, allowExtension: false });
  let queued;
  try {
    const rows = db.prepare('SELECT localFileId FROM queue WHERE localFileId IS NOT NULL').all();
    check(rows.every(row => typeof row.localFileId === 'string' && idPattern.test(row.localFileId)));
    queued = new Set(rows.map(row => row.localFileId));
  } finally {
    db.close();
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    const id = name.endsWith('.upload') ? name.slice(0, -7) :
      name.startsWith(partialPrefix) && name.endsWith('.tmp') ? name.slice(partialPrefix.length, -4) : '';
    if (idPattern.test(id) && !queued.has(id)) await fs.unlink(path.join(directory, name)).catch(() => {});
  }
}

// No source or destination paths are accepted from the renderer. The picker
// or drag event grants a Chromium File. Copy its slices to a durable snapshot
// before the composer can queue it. Downloads require a native Save As.
function install(win, handle, profile, choose, publish) {
  const directory = path.join(profile, 'Uploads');
  const ready = prune(profile, directory).catch(() => {});
  const active = new Map();
  let closed = false;
  function source(id) {
    check(typeof id === 'string' && idPattern.test(id));
    return path.join(directory, id + '.upload');
  }

  async function abort(id) {
    const item = active.get(id);
    if (!item) return;
    active.delete(id);
    await item.file.close().catch(() => {});
    await fs.unlink(item.temp).catch(() => {});
  }

  function cancelAll() {
    for (const id of active.keys()) void abort(id);
  }
  win.webContents.on?.('render-process-gone', cancelAll);
  win.webContents.once?.('destroyed', () => { closed = true; cancelAll(); });

  async function begin({ size, name, stage }) {
    check(validSize(size) && active.size < 8 && !closed);
    const id = randomUUID();
    let target;
    if (stage === true) {
      await ready;
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      check((await fs.lstat(directory)).isDirectory());
      target = source(id);
    } else {
      target = await choose(name);
      if (!target) return null;
    }
    const temp = path.join(path.dirname(target), partialPrefix + id + '.tmp');
    const file = await fs.open(temp, 'wx', 0o600);
    active.set(id, { file, temp, target, size, offset: 0, stage: stage === true, busy: false });
    if (closed || active.size > 8) {
      await abort(id);
      throw new Error('Unavailable');
    }
    return id;
  }

  async function write({ id, offset, data }) {
    const item = active.get(id);
    check(item && !item.busy && item.offset === offset);
    const length = lengthAt(item.size, offset);
    check(typeof data === 'string' && data.length === Math.ceil(length / 3) * 4);
    const bytes = Buffer.from(data, 'base64');
    check(bytes.length === length && bytes.toString('base64') === data);
    item.busy = true;
    try {
      await item.file.writeFile(bytes);
      item.offset += length;
    } catch (error) {
      await abort(id);
      throw error;
    } finally {
      item.busy = false;
    }
  }

  async function finish(id) {
    const item = active.get(id);
    check(item && !item.busy && item.offset === item.size);
    item.busy = true;
    try {
      await item.file.sync();
      await item.file.close();
      check(active.has(id));
      if (item.stage) await fs.rename(item.temp, item.target);
      else await publish(item.temp, item.target);
      active.delete(id);
    } catch (error) {
      await abort(id);
      throw error;
    }
  }

  async function read({ id, offset, length }) {
    const filename = source(id);
    check((await fs.lstat(directory)).isDirectory() && (await fs.lstat(filename)).isFile());
    const file = await fs.open(filename, 'r');
    try {
      check(length === lengthAt((await file.stat()).size, offset));
      const bytes = Buffer.alloc(length);
      let count = 0;
      while (count < length) {
        const { bytesRead } = await file.read(bytes, count, length - count, offset + count);
        check(bytesRead > 0);
        count += bytesRead;
      }
      return bytes.toString('base64');
    } finally {
      await file.close();
    }
  }

  async function release(id) {
    const filename = source(id);
    const dir = await fs.lstat(directory).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!dir) return;
    check(dir.isDirectory());
    await fs.rm(filename, { force: true });
  }

  for (const [op, call] of Object.entries({ begin, write, finish, abort, read, release })) {
    handle('files:' + op, async value => {
      try { return await call(value); }
      catch { throw new Error('Could not complete file operation.'); }
    });
  }
}

module.exports = { install, chunk };
