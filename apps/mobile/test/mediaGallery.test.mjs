import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canPreloadPhoto, galleryItems, galleryKey, galleryWindow } from '../mediaGallery.ts';

test('the gallery stays within one chat, preserving both directions and transcript order', () => {
  const first = { id: '1', sender: 'me', recipient: 'a', image: { width: 20, height: 30 }, createdAt: 1 };
  const reply = { ...first, sender: 'a', recipient: 'me', body: 'Caption' };
  const gif = { ...first, id: 'gif', image: { ...first.image, kind: 'gif' } };
  const video = { ...reply, id: 'video', image: { ...reply.image, kind: 'video' } };
  const items = galleryItems([
    first, { ...first, recipient: 'b' }, { ...reply, sender: 'b' },
    gif, video,
    { ...reply, id: '2', image: undefined }, { ...reply, recipient: 'group:test' }, reply,
  ], 'a', 'me');
  assert.deepEqual(items, [first, gif, video, reply]);
  const key = galleryKey(gif);
  assert.deepEqual(galleryWindow(items, key), { index: 1, current: gif, previous: first, next: video });
  const sent = { ...gif, id: 'server', submissionId: gif.id };
  assert.equal(galleryWindow([sent, video], key).current, sent);
  assert.equal(galleryWindow(items, galleryKey(video)).previous, gif);
  assert.equal(galleryWindow(items, galleryKey(reply)).next, undefined);
  assert.equal(galleryWindow(items, 'missing').next, undefined);
  assert.notEqual(galleryKey(first), galleryKey(reply));
  assert.equal(galleryKey(first), galleryKey({ ...first, status: 'read' }));
  assert.equal(galleryKey(first), galleryKey({ ...first, id: 'server', submissionId: first.id }));
});

test('neighbor downloads are restricted to small stills including any embedded motion', () => {
  const fits = image => canPreloadPhoto({ image });
  assert.ok(fits({ width: 120, height: 80 }));
  assert.ok(fits({ size: 1024 ** 2 }));
  assert.equal(fits({ size: 1024 ** 2 + 1, motionSize: 800000 }), false);
  assert.equal(fits({ kind: 'video' }), false);
  assert.equal(fits({ kind: 'gif' }), false);
  assert.equal(canPreloadPhoto({ image: {}, notificationPreview: true }), false);
});
