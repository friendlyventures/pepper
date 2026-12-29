import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { groupRun, showGroupAuthor } from '../groups.ts';

const hooks = registerHooks({ resolve: (name, context, next) => next(name === './mediaGallery' ? './mediaGallery.ts' : name, context) });
const { albumIds, albumRows } = await import('../albums.ts');
hooks.deregister();

const group = { id: 'group:1', group: { members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] } };
const start = new Date(2026, 11, 6, 18, 57).getTime();
const text = { id: '1', sender: 'a', recipient: group.id, body: 'Hi', createdAt: start };
const photo = { ...text, id: '2', image: { width: 320, height: 240 }, body: '' };
const quote = { sender: 'b', id: '1' };

function labels(rows, peer = group) {
  return rows.map((row, index) => {
    const run = groupRun(peer, rows, index, 'me');
    return [showGroupAuthor(run, row, { map: false, emoji: false }), !!run?.last];
  });
}

test('a captioned photo four minutes after text shares the name and portrait, in either order', () => {
  const later = { ...photo, body: 'Caption', createdAt: start + 240_000 };
  assert.deepEqual(labels([text, later]), [[true, false], [false, true]]);
  assert.deepEqual(labels([photo, { ...text, createdAt: later.createdAt }]), [[false, false], [false, true]]);
  assert.deepEqual(labels([photo, { ...photo, createdAt: start + 3_600_000 }]), [[false, true], [false, true]]);
});

test('media heads keep their avatar and only add the sender alongside a reply or visible forward', () => {
  for (const image of [{}, { kind: 'gif' }, { kind: 'video' }]) {
    const media = { ...photo, image, body: 'Caption' };
    assert.deepEqual(labels([media]), [[false, true]]);
    for (const credit of [{ replyTo: quote }, { forwardedFrom: 'Original author' }]) {
      const withCredit = { ...media, ...credit };
      assert.deepEqual(labels([withCredit]), [[true, true]]);
      assert.deepEqual(labels([text, withCredit]), [[true, false], [false, true]]);
    }
  }
  const run = groupRun(group, [text], 0, 'me');
  assert.equal(showGroupAuthor(run, text, { map: true }), false);
  assert.equal(showGroupAuthor(run, { ...text, replyTo: quote }, { map: true }), true);
  assert.equal(showGroupAuthor(run, { ...text, replyTo: quote }, { emoji: true }), false);
  for (const row of [{ attachment: { kind: 'file' } }, { linkPreview: {} }, { botAuthorName: 'Bot' }]) {
    assert.deepEqual(labels([{ ...text, ...row }]), [[true, true]]);
  }
});

test('an album keeps one portrait and uses the cover reply even when the caption is on the last photo', () => {
  const ids = albumIds([photo.image, photo.image], () => '40646e25-112a-42dc-b862-6d08c259701c');
  const cover = { ...photo, id: ids[0] };
  const end = { ...photo, id: ids[1], body: 'Caption' };
  assert.deepEqual(labels(albumRows([cover, end])), [[false, true]]);
  assert.deepEqual(labels(albumRows([end, { ...cover, replyTo: quote }])), [[true, true]]);
  assert.deepEqual(labels(albumRows([end])), [[false, true]]);
});

test('a new author, day, service notice or ten-minute gap starts a new run', () => {
  assert.deepEqual(labels([photo, { ...text, createdAt: start + 599_999 }]), [[false, false], [false, true]]);
  const midnight = new Date(2026, 11, 7).getTime();
  for (const rows of [[photo, { ...text, sender: 'b' }], [photo, { ...text, createdAt: start + 600_000 }],
    [{ ...photo, createdAt: midnight - 1 }, { ...text, createdAt: midnight }]]) {
    assert.deepEqual(labels(rows), [[false, true], [true, true]]);
  }
  assert.deepEqual(labels([photo, { ...text, botNotice: true }, text]), [[false, true], [false, false], [true, true]]);
  assert.deepEqual(labels([{ ...text, sender: 'me' }]), [[false, false]]);
  assert.deepEqual(labels([text], { id: 'a' }), [[false, false]]);
});
