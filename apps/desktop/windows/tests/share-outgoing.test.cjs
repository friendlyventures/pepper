'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');

test('Windows Share stages exact bytes and discards incomplete or stale selections', {
  skip: process.platform !== 'win32',
}, async () => {
  const { stage } = require('../outgoing/pepper-outgoing.node');
  const begin = () => stage('begin', '', '', '', 0, 0);
  const append = (id, name, offset, size) => stage('append', id, name, 'YWJj', offset, size);
  const abort = id => stage('abort', id, '', '', 0, 0);
  const folder = id => path.join(process.env.LOCALAPPDATA, 'PepperOutgoingShares', id);
  const stale = await begin();
  await append(stale, 'file-1.bin', 0, 2 ** 32);
  await assert.rejects(append(stale, 'file-1.bin', 4, 2 ** 32));
  await assert.rejects(fs.stat(folder(stale)), { code: 'ENOENT' });
  for (const name of ['../photo-1.jpg', 'file-1.exe', 'file-1.pdf:stream']) {
    const id = await begin();
    await assert.rejects(append(id, name, 0, 0));
  }

  const id = await begin();
  try {
    await assert.rejects(abort(stale));
    await append(id, 'photo-1.jpg', 0, 0);
    await append(id, 'file-2.pdf', 0, 6);
    await append(id, 'file-2.pdf', 3, 6);
    const file = path.join(folder(id), 'file-2.pdf');
    assert.equal(await fs.readFile(file, 'utf8'), 'abcabc');
    assert.match(await fs.readFile(file + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
  } finally {
    await abort(id);
  }
  await assert.rejects(fs.stat(folder(id)), { code: 'ENOENT' });
});
