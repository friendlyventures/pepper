const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createReader } = require('../electron/document-reader.cjs');

test('Open With only receives a generated, zone-marked copy of a supported document', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-reader-'));
  t.after(() => fs.rm(profile, { force: true, recursive: true }));
  const zone = '[ZoneTransfer]\r\nZoneId=3\r\n';
  const data = Buffer.from('PK\x03\x04book').toString('base64');
  let file;
  const choose = createReader(profile, zone, value => { file = value; });
  for (const name of ['launch.exe', 'book.epub.lnk', 'notes.docm', 'archive.zip', 'url.url', 'read.pdf']) {
    await assert.rejects(choose({ name, data }));
  }
  await assert.rejects(choose({ name: 'book.epub', data: 'TVpP' }));
  await assert.rejects(choose({ name: 'book.epub', data: data + ' ' }));
  assert.equal(file, undefined);
  await choose({ name: '../attacker.EPUB', data });
  assert.equal(path.dirname(file), path.join(profile, 'Reader'));
  assert.match(path.basename(file), /^[a-f\d-]{36}\.epub$/);
  assert.equal(await fs.readFile(file, 'base64'), data);
  assert.equal(await fs.readFile(file + ':Zone.Identifier', 'utf8'), zone);
});
