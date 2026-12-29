import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { canPreloadMedia, createGalleryPrefetch, canPreloadPhoto, canShowInChat, galleryItems, galleryKey, galleryWindow, hasChatMessage, isReplyablePhoto } from '../mediaGallery.ts';
import { mediaReturn } from '../mediaReturn.ts';

const hooks = registerHooks({ resolve: (name, context, next) => next(name === './mediaGallery' ? './mediaGallery.ts' : name, context) });
const { albumGallery, albumIds, photoReplyLabel } = await import('../albums.ts');
hooks.deregister();

test('Show in Chat requires a confirmed message still present in the same chat when the menu closes', () => {
  const video = { id: '1', sender: 'alex', recipient: 'me', status: 'received', image: { kind: 'video' } };
  const chat = { account: { id: 'me' }, messages: [video] };
  assert.equal(hasChatMessage(chat, 'alex', video), true);
  assert.equal(hasChatMessage(chat, 'group:one', video), false);
  assert.equal(canShowInChat({ ...video, image: undefined, body: 'https://example.org' }), true);
  for (const change of [{ status: 'queued' }, { status: 'failed' }, { notificationPreview: true }]) {
    assert.equal(canShowInChat({ ...video, ...change }), false);
  }
  chat.messages = [{ ...video, recipient: 'group:one' }];
  assert.equal(hasChatMessage(chat, 'alex', video), false);
});

test('Show in Chat reuses the exact chat and unwinds profiles without popping the source group', () => {
  const stack = (...routes) => ({ index: routes.length - 1, routes });
  const list = { name: 'index' };
  const chat = { name: 'conversation', params: { peer: 'alex' } };
  const profile = { name: 'chat-info' };
  const gallery = { name: 'shared-media' };
  const wrapped = stack({ name: 'root', state: stack(list, chat, profile, gallery) });
  assert.deepEqual(mediaReturn(wrapped, 'alex'), { dismiss: 2, mounted: true });
  assert.deepEqual(mediaReturn(stack(list, chat), 'alex'), { dismiss: 0, mounted: true });
  assert.deepEqual(mediaReturn(stack(list, profile, gallery), 'alex'), { dismiss: 2, mounted: false });
  const group = { name: 'conversation', params: { peer: 'group:family' } };
  assert.deepEqual(mediaReturn(stack(list, group, profile, profile, gallery), 'alex'), { dismiss: 3, mounted: false });
});

test('a photo reply keeps its album slot across acknowledgements, missing siblings and deletion', () => {
  const image = { width: 96, height: 80 };
  const photos = albumIds([image, image, image], () => '40646e25-112a-42dc-b862-6d08c259701c')
    .map(id => ({ id, sender: 'me', recipient: 'group:friends', image, status: 'queued' }));
  const key = galleryKey(photos[1]);
  const sent = photos.map((photo, n) => ({ ...photo, id: 'node-' + n, submissionId: photo.id, status: 'sent' }));
  const selected = galleryWindow(albumGallery([sent[2], sent[1]]), key).current;
  assert.equal(selected.id, 'node-1');
  assert.equal(photoReplyLabel(selected), 'Photo 2 of 3');
  assert.equal(isReplyablePhoto(selected), true);
  assert.equal(isReplyablePhoto(galleryWindow([sent[2]], key).current), false);
  assert.equal(photoReplyLabel({ ...selected, submissionId: undefined }), 'Photo');
});

test('the viewer excludes drafts, failures, push previews, GIFs and videos from still photo replies', () => {
  const photo = { image: { width: 20, height: 20 }, status: 'received' };
  assert.equal(isReplyablePhoto(photo), true);
  for (const override of [{ status: 'failed' }, { status: 'queued' }, { notificationPreview: true },
    { image: undefined }, { image: { kind: 'gif' } }, { image: { kind: 'video' } }]) {
    assert.equal(isReplyablePhoto({ ...photo, ...override }), false);
  }
});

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

test('direct neighbors include size-less inline clips and extended photos, never large videos or unconfirmed data', () => {
  for (const image of [{ kind: 'gif' }, { kind: 'video' }, { size: 4 * 1024 ** 2 }]) {
    assert.equal(canPreloadMedia({ image }, 'direct'), true);
    assert.equal(canPreloadMedia({ image }, 'relay'), false);
    assert.equal(canPreloadMedia({ image }), false);
  }
  for (const extra of [{ notificationPreview: true }, { status: 'failed' }, { status: 'queued' }]) {
    assert.equal(canPreloadMedia({ image: {}, ...extra }, 'direct'), false);
  }
  assert.equal(canPreloadMedia({ image: { kind: 'video', size: 4 * 1024 ** 2 + 1 } }, 'direct'), false);
});

test('rapid gallery navigation warms only in the current direction and hands off a promoted read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const items = Array.from({ length: 10 }, (_, id) => ({ id: String(id), sender: 'a', recipient: 'b', image: {} }));
  const key = i => galleryKey(items[i]);
  const viewer = createGalleryPrefetch();
  const calls = [];
  const gate = Promise.withResolvers();
  const load = (item, active) => {
    calls.push({ id: item.id, active });
    return gate.promise;
  };
  const select = (i, path = 'direct', spare = true) => viewer.select(key(i), items, path, load, () => spare, () => true);
  const close = select(1);
  t.mock.timers.tick(200);
  close();
  select(2)();
  select(3);
  assert.deepEqual(viewer.priority(), [key(3), key(4), key(2)]);
  t.mock.timers.tick(200);
  assert.deepEqual(calls.map(c => c.id), ['5']);
  select(4);
  assert.ok(calls[0].active());
  select(4, 'relay');
  assert.equal(calls[0].active(), false); // End speculative ownership when direct prefetch is disabled.
  select(3);
  assert.equal(calls[0].active(), false);
  t.mock.timers.tick(200);
  gate.resolve();
  await Promise.resolve();
  assert.deepEqual(calls.map(c => c.id), ['5', '1', '0']);
  select(2, 'relay');
  t.mock.timers.tick(200);
  select(3, 'direct', false);
  t.mock.timers.tick(200);
  select(4)();
  t.mock.timers.tick(200);
  assert.deepEqual(calls.map(c => c.id), ['5', '1', '0']);
  assert.deepEqual(viewer.priority(), []);
});
