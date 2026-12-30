import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { stillVisible, widgetDestination, widgetDirectory, widgetTarget } from '../widgetDirectory.ts';

const hash = async input => createHash('sha256').update(input).digest('hex');
const account = { id: 'owner' };
const device = { account, token: 'paired-device' };
const contacts = [
  { id: 'ab-one', name: 'Leah West', photo: 'jpeg', bio: 'private' },
  { id: 'cd-two', name: 'Park plans', group: { members: ['private'] } },
  { id: 'ef-three', name: 'No longer here', deleted: true },
  { id: 'owner', name: 'Saved Messages', saved: true },
];
const book = { account, contacts, pinned: ['ef-three', 'cd-two', 'cd-two', 'ab-one'], connection: 'offline' };

test('an offline tap follows the pinned chat through a reorder, never another account or pairing', async () => {
  const writes = [];
  const directory = widgetDirectory(hash, async json => writes.push(json));
  await directory.sync(device, book);
  await directory.sync(device, { ...book, messages: [{ text: 'private' }] });
  assert.equal(writes.length, 1);
  assert.doesNotMatch(writes[0], /owner|paired-device|ab-one|cd-two|West|private/);
  const { pins } = JSON.parse(writes[0]);
  assert.deepEqual(pins.map(pin => pin.name), ['Park plans', 'Leah']);
  const key = widgetTarget('pepper://widget/' + pins[1].key);
  assert.match(key, /^[a-f0-9]{64}$/);
  const reordered = { ...book, pinned: ['ab-one', 'cd-two'] };
  assert.deepEqual(await widgetDestination(key, device, reordered, hash), { peer: 'ab-one' });
  assert.equal(await widgetDestination(key, { ...device, token: 'relinked' }, book, hash), undefined);
  assert.equal(await widgetDestination(key, device, { ...book, account: { id: 'other' } }, hash), undefined);
  assert.equal(await widgetDestination(key, device, { ...book, connection: 'revoked' }, hash), undefined);
  assert.equal(stillVisible(key, 'ab-one', { ...book, pinned: ['cd-two'] }), false);
});

test('only defined actions and the actual Saved Messages entry can open', async () => {
  for (const target of ['contacts', 'compose', 'chats']) {
    assert.equal(await widgetDestination(widgetTarget('pepper://widget/' + target), device, book, hash), target);
  }
  assert.deepEqual(await widgetDestination('saved', device, book, hash), { peer: 'owner' });
  assert.equal(await widgetDestination('saved', device, { ...book, contacts: [] }, hash), undefined);
  for (const path of ['compose?text=anything', '../saved', 'ab-one', 'contacts/new', 'chats#id', 'send']) {
    assert.equal(widgetTarget('pepper://widget/' + path), undefined);
  }
});

test('logout clears after an in-flight write and blocks further refreshes from that session', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const writes = [];
  const directory = widgetDirectory(hash, async json => {
    started.resolve();
    await release.promise;
    writes.push(json);
  });
  const pending = directory.sync(device, book);
  await started.promise;
  const clear = directory.clear(device);
  release.resolve();
  await Promise.all([pending, clear]);
  await directory.sync(device, book);
  assert.equal(writes.length, 2);
  assert.equal(writes.at(-1), '');
  await directory.sync({ ...device, token: 'new' }, book);
  assert.equal(writes.length, 3);
  assert.notEqual(writes[0], writes[2]);
});

test('an unpin during a slow digest supersedes the pending snapshot', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const writes = [];
  const directory = widgetDirectory(async input => {
    started.resolve();
    await release.promise;
    return hash(input);
  }, async json => writes.push(json));
  const first = directory.sync(device, book);
  await started.promise;
  const unpin = directory.sync(device, { ...book, pinned: [] });
  release.resolve();
  await Promise.all([first, unpin]);
  assert.deepEqual(writes, ['{"pins":[]}']);
});
