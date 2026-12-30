'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

// The sender only influences the format, never the path, program or arguments.
// A reader may still be starting when the Windows chooser returns.
const lifetime = 15 * 60_000;
const maxBytes = 16 * 1024 * 1024;

async function prune(folder) {
  const cutoff = Date.now() - lifetime;
  for (const name of await fs.readdir(folder)) {
    if (!/^[0-9a-f-]{36}\.(epub|docx?|xlsx?|pptx?)$/.test(name)) continue;
    const file = path.join(folder, name);
    const stat = await fs.lstat(file).catch(() => null);
    if (stat?.isFile() && stat.mtimeMs < cutoff) await fs.unlink(file).catch(() => {});
  }
}

function createReader(profile, zone, choose) {
  const folder = path.join(profile, 'Reader');
  void prune(folder).catch(() => {});
  return async ({ name, data }) => {
    const ext = typeof name === 'string' && /\.(epub|docx?|xlsx?|pptx?)$/i.exec(name)?.[1].toLowerCase();
    if (!ext || typeof data !== 'string' || data.length > Math.ceil(maxBytes / 3) * 4) throw Error('Invalid document');
    const bytes = Buffer.from(data, 'base64');
    const magic = ext === 'epub' || ext.endsWith('x') ? '504b0304' : 'd0cf11e0a1b11ae1';
    if (bytes.length > maxBytes || bytes.toString('base64') !== data ||
        bytes.toString('hex', 0, magic.length / 2) !== magic) throw Error('Invalid document');
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, randomUUID() + '.' + ext);
    const remove = () => fs.unlink(file).catch(() => {});
    try {
      await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
      if (zone) await fs.writeFile(file + ':Zone.Identifier', zone);
      choose(file);
      setTimeout(remove, lifetime).unref();
    } catch {
      await remove();
      throw Error('Could not choose an app.');
    }
  };
}

module.exports = { createReader };
