'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Linux has no portable system share picker. Keep the same private one-use
// staging contract and let the user drag files from the desktop file manager.
const lifetime = 15 * 60_000;
const filename = /^(?:photo|video|file|voice)-[1-9]\d{0,6}\.(?:jpg|jpeg|png|webp|gif|heic|mp4|mov|wav|flac|ogg|mp3|m4a|pdf|txt|bin)$/;
const discard = folder => fs.rm(folder, { recursive: true, force: true }).catch(() => {});

async function prune(root) {
  const cutoff = Date.now() - lifetime;
  for (const name of await fs.readdir(root)) {
    if (!/^[0-9a-f-]{36}$/.test(name)) continue;
    const folder = path.join(root, name);
    const stat = await fs.lstat(folder).catch(() => null);
    if (stat?.isDirectory() && stat.mtimeMs < cutoff) await discard(folder);
  }
}

function valid(ok) {
  if (!ok) throw new Error('Invalid or expired selection');
}

function createShare(profile, win, { dialog, clipboard, ClipboardItem, shell }) {
  const root = path.join(profile, 'Outgoing');
  let batch;
  let busy = false;
  void prune(root).catch(() => {});

  async function release() {
    const old = batch;
    batch = undefined;
    if (old) await discard(old.folder);
  }

  async function stage({ action, id, name, data, offset, size }) {
    valid(!busy);
    busy = true;
    try {
      if (action === 'begin') {
        await release();
        const ticket = randomUUID();
        batch = { id: ticket, folder: path.join(root, ticket), files: [], bytes: 0 };
        return ticket;
      }
      valid(batch && id === batch.id);
      if (action === 'abort') {
        await release();
        return '';
      }
      valid(action === 'append' && typeof name === 'string' && filename.test(name) &&
        typeof data === 'string' && data.length <= 5592408 &&
        Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(size) && size >= 0);
      const bytes = Buffer.from(data, 'base64');
      valid(bytes.length && bytes.length <= (size ? 1048576 : 4194304) &&
        bytes.toString('base64') === data && batch.bytes + bytes.length <= 4294967296);
      const file = path.join(batch.folder, name);
      if (!offset) {
        valid(!batch.pending && batch.files.length < 100);
        if (!batch.files.length) await fs.mkdir(batch.folder, { mode: 0o700, recursive: true });
        batch.pending = { file, size: size || bytes.length, offset: 0 };
      }
      const pending = batch.pending;
      valid(pending && file === pending.file && offset === pending.offset &&
        (!offset || size === pending.size) && offset + bytes.length <= pending.size);
      await fs.writeFile(file, bytes, { mode: 0o600, flag: offset ? 'a' : 'wx' });
      batch.bytes += bytes.length;
      pending.offset += bytes.length;
      if (pending.offset === pending.size) {
        batch.files.push(file);
        batch.pending = undefined;
      }
      return '';
    } finally {
      busy = false;
    }
  }

  async function present({ id, text }) {
    valid(!busy && batch && id === batch.id && !batch.pending && win.isFocused() &&
      typeof text === 'string' && text.length <= 1048576 && (text || batch.files.length));
    const { folder, files } = batch;
    batch = undefined;
    if (!files.length) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', message: 'Copy to share in another app?', detail: text.slice(0, 300),
        buttons: ['Cancel', 'Copy'], cancelId: 0, defaultId: 1,
      });
      if (response === 1 && !win.isDestroyed()) {
        await clipboard.write([new ClipboardItem({ 'text/plain': text })]);
      }
      return;
    }
    try {
      if (text) await fs.writeFile(path.join(folder, 'Messages.txt'), text, { flag: 'wx', mode: 0o600 });
      valid(win.isFocused());
      shell.showItemInFolder(files[0]);
      setTimeout(() => discard(folder), lifetime).unref();
    } catch (error) {
      await discard(folder);
      throw error;
    }
  }
  return { stage, present };
}

module.exports = { createShare };
