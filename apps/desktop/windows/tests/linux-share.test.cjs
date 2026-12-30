const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createShare } = require('../electron/linux-share.cjs');

test('Linux reveals only complete, current exports with safe names and private permissions', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-export-'));
  t.after(() => fs.rm(profile, { recursive: true, force: true }));
  let file;
  const { stage, present } = createShare(profile, { isFocused: () => true }, {
    shell: { showItemInFolder(value) { file = value; } },
  });
  const stale = await stage({ action: 'begin' });
  const id = await stage({ action: 'begin' });
  const chunk = { id, action: 'append', name: 'file-1.txt', data: 'YWJj', offset: 0, size: 6 };
  await assert.rejects(stage({ ...chunk, id: stale }));
  await assert.rejects(stage({ ...chunk, name: '../file-1.txt' }));
  await assert.rejects(stage({ ...chunk, name: 'file-1.desktop' }));
  await stage(chunk);
  await assert.rejects(present({ id, text: '' }));
  await assert.rejects(stage({ ...chunk, offset: 2 }));
  assert.equal(file, undefined);
  await stage({ ...chunk, offset: 3, data: 'ZGVm' });
  await present({ id, text: 'Example' });
  await assert.rejects(present({ id, text: 'Again' }));
  assert.equal(path.dirname(file), path.join(profile, 'Outgoing', id));
  assert.equal(await fs.readFile(file, 'utf8'), 'abcdef');
  assert.equal(await fs.readFile(path.join(path.dirname(file), 'Messages.txt'), 'utf8'), 'Example');
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
});
