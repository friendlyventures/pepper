import assert from 'node:assert/strict';
import { test } from 'node:test';

import { changePickQuality, qualityItems, readyToSend, togglePickMotion, updatePick } from '../pickerSelection.ts';

test('a slower first photo keeps its place and blocks partial and stale sends', () => {
  const textOnly = [];
  assert.equal(readyToSend(textOnly, textOnly), true);
  const tapped = [{ id: 'first', session: 1 }, { id: 'second', session: 1 }];
  const partial = updatePick(tapped, 'second', { image: { jpeg: 'B' }, uri: 'B' });
  assert.equal(readyToSend(partial, partial), false);
  const ready = updatePick(partial, 'first', { image: { jpeg: 'A' }, uri: 'A' });
  assert.equal(readyToSend(ready, partial), false);
  assert.equal(readyToSend(ready, ready), true);
  assert.deepEqual(ready.map(item => item.image.jpeg), ['A', 'B']);
  const cleared = ready.filter(() => false);
  assert.equal(readyToSend(cleared, ready), false);
  assert.equal(readyToSend(cleared, cleared), true);
});

test('a deselected pick or late thumbnail cannot overwrite a reselected photo', () => {
  const reselected = [{ id: 'again', session: 3 }];
  const replay = updatePick(reselected, 'old', { image: { jpeg: 'old' }, uri: 'old' });
  assert.deepEqual(replay, reselected);
  const thumb = updatePick(replay, 'again', { uri: 'small' });
  assert.equal(readyToSend(thumb, thumb), false);
  const ready = updatePick(thumb, 'again', { image: { jpeg: 'new' }, uri: 'large' });
  assert.equal(updatePick(ready, 'again', { uri: 'late' })[0].uri, 'large');
});

test('quality follows pick order and stable IDs across late results, duplicates and mixed batches', () => {
  const defaults = { photoQuality: 'high', videoQuality: 'dataSaver' };
  const tapped = [{ id: 'first', session: 2, defaults }, { id: 'clip', session: 2, defaults }];
  const source = { id: 'same photo', width: 4000, height: 3000 };
  const clip = { id: 'movie', width: 1920, height: 1080 };
  const partial = updatePick(tapped, 'clip', { image: { jpeg: '', kind: 'video' }, uri: 'poster', source: clip });
  const picked = updatePick(partial, 'first', { image: { jpeg: 'A' }, uri: 'thumb', source });
  const batch = [...picked, { ...picked[0], id: 'copy' }, { id: 'gif', image: { jpeg: 'B', kind: 'gif' } }];
  assert.deepEqual(qualityItems(batch).map(({ id, quality }) => [id, quality]),
    [['first', 'high'], ['clip', 'dataSaver'], ['copy', 'high']]);
  const edited = changePickQuality(batch, ['copy'], 'standard');
  assert.equal(readyToSend(edited, batch), false);
  assert.deepEqual(edited.map(item => item.quality), ['high', 'dataSaver', 'standard', undefined]);
  const ids = qualityItems(edited).map(item => item.id);
  const newer = [...edited, { ...picked[0], id: 'paste' }];
  const applied = changePickQuality(newer, ids, 'dataSaver');
  assert.deepEqual(applied.map(item => item.quality), ['dataSaver', 'dataSaver', 'dataSaver', undefined, 'high']);
  assert.equal(applied[3], batch[3]);
  assert.equal(applied[4], newer[4]);
});

test('an original-file choice is scoped to one eligible pick and can be reversed', () => {
  const pick = { id: 'first', image: { jpeg: 'preview' }, quality: 'high', source: { id: 'private', originalAvailable: true } };
  const choose = items => changePickQuality(items, ['first'], 'original');
  for (const slots of [[{ ...pick, botPhotoRevision: 'rev' }], [{ ...pick, source: undefined }],
    [{ ...pick, source: { id: 'private' } }], [pick, { id: 'loading', session: 2 }], [{ ...pick, id: 'new' }]]) {
    assert.deepEqual(choose(slots), slots);
  }
  const original = choose([pick]);
  assert.equal(original[0].asFile, true);
  const normal = changePickQuality(original, ['first'], 'standard');
  assert.equal(normal[0].asFile, false);
  assert.equal(normal[0].quality, 'standard');
  assert.equal(normal[0].source, pick.source);
});

test('motion consent stays on one pick and cannot return after removal or a switch to original file', () => {
  const source = { id: 'live', width: 960, height: 720, motionAvailable: true, originalAvailable: true, motionBytes: 768 };
  const resolve = id => updatePick([{ id }], id, { source, image: { jpeg: 'preview' }, uri: 'preview' })[0];
  const first = resolve('a');
  const duplicate = resolve('b');
  const both = changePickQuality([first, duplicate], ['a', 'b'], 'high');
  assert.ok(both.every(pick => !pick.includeMotion));
  const enabled = togglePickMotion(both, both[1]);
  const changed = changePickQuality(enabled, ['a', 'b'], 'standard');
  assert.deepEqual(qualityItems(changed).map(item => !!item.includeMotion), [false, true]);
  assert.equal(qualityItems(changed)[1].motionBytes, 768);
  assert.equal(togglePickMotion(changed, changed[1])[1].includeMotion, false);
  const original = changePickQuality([changed[1]], ['b'], 'original');
  assert.equal(changePickQuality(original, ['b'], 'high')[0].includeMotion, false);
  const replaced = [resolve('b')];
  assert.deepEqual(togglePickMotion(replaced, duplicate), replaced);
  for (const item of [original[0], { ...first, botPhotoRevision: 'bot' }, { ...first, image: { kind: 'video' } },
    { ...first, source: undefined }]) assert.deepEqual(togglePickMotion([item], item), [item]);
});
