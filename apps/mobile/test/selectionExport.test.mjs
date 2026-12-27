import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('./') ? name + '.ts' : name, context);
  },
});
const { exportSelection } = await import('../selectionExport.ts');
const { prepareAttachments } = await import('../draftMedia.ts');
hooks.deregister();

const message = { id: '1', sender: 'pat', recipient: 'me', body: 'First', status: 'received', createdAt: 1 };
const photo = { ...message, id: '2', body: 'Caption', image: { width: 40, height: 20 }, createdAt: 2 };
const file = { ...message, id: '3', body: '', attachment: { kind: 'file', name: 'doc.pdf.exe', size: 3 }, createdAt: 3 };
const active = () => true;
const chat = { account: { id: 'me' }, connection: 'online', messages: [message, photo, file] };

test('large photo and video shares stream under consistent filenames and preserve captions', async () => {
  const size = 5 * 1024 ** 2;
  const messages = [
    { ...photo, image: { ...photo.image, size } },
    { ...photo, id: '4', image: { ...photo.image, size, kind: 'video' }, body: 'Clip', createdAt: 4 },
  ];
  const files = [];
  const text = await exportSelection({
    ...chat, messages, loadImage: assert.fail,
    async saveLargeFile(m, sink) {
      await sink.write(0, m.image.kind ? 'YWJj' : 'iVBORw0KGgoA');
      await sink.write(1024 ** 2, 'eA==');
    },
  }, messages, active, async part => files.push([part.name, part.mime, part.offset, part.size]));
  assert.equal(text, 'Caption\n\nClip');
  assert.deepEqual(files, [
    ['photo-1.png', 'image/png', 0, size], ['photo-1.png', 'image/png', 1024 ** 2, size],
    ['video-2.mp4', 'video/mp4', 0, size], ['video-2.mp4', 'video/mp4', 1024 ** 2, size],
  ]);
});

test('transparent photos use the same PNG data in drafts and the native share sheet', async () => {
  const jpeg = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const { added } = prepareAttachments([{ ...photo.image, jpeg }], true, 0);
  assert.equal(added[0].uri, 'data:image/png;base64,' + jpeg);
  const source = { ...chat, loadImage: async () => added[0].uri };
  const files = [];
  await exportSelection(source, [photo], active, async file => files.push(file));
  assert.deepEqual(files, [{ name: 'photo-1.png', mime: 'image/png', base64: jpeg }]);
  await assert.rejects(exportSelection({ ...chat, loadImage: async () => 'data:image/jpeg;base64,' + jpeg },
    [photo], active, assert.fail), /unavailable/);
});

test('exports selected text, captions and original bytes in order without using received filenames', async () => {
  const gif = { ...photo, id: '4', image: { ...photo.image, kind: 'gif' }, body: 'Last', createdAt: 4 };
  const messages = [message, photo, file, gif];
  const steps = [];
  const text = await exportSelection({
    ...chat, messages,
    loadImage: async m => {
      steps.push(m.id);
      return m === photo ? 'data:image/jpeg;base64,/9j/' : 'data:video/mp4;base64,YWJj';
    },
    loadAttachment: async m => { steps.push(m.id); return 'ZGVm'; },
  }, messages, active, async item => { await Promise.resolve(); steps.push(item); });
  assert.equal(text, 'First\n\nCaption\n\nLast');
  assert.deepEqual(steps, [
    '2', { name: 'photo-1.jpg', mime: 'image/jpeg', base64: '/9j/' },
    '3', { name: 'file-2.bin', mime: 'application/octet-stream', base64: 'ZGVm' },
    '4', { name: 'video-3.mp4', mime: 'video/mp4', base64: 'YWJj' },
  ]);
});

test('a stale selection, a cancelled download or a deletion during staging cannot reach the share sheet', async () => {
  await assert.rejects(exportSelection(chat, [{ ...message, body: 'old' }], active, assert.fail), /selection changed/);
  let open = true;
  const loadImage = async () => 'data:image/jpeg;base64,/9j/';
  await assert.rejects(exportSelection({ ...chat, loadImage: () => { open = false; return loadImage(); } },
    [photo], () => open, assert.fail), /cancelled/);
  const source = { ...chat, loadImage };
  await assert.rejects(exportSelection(source, [message, photo], active, async () => {
    source.messages = [photo];
  }), /selection changed/);
});

test('a client without streaming support rejects the whole share before loading any bytes', async () => {
  const big = { ...file, attachment: { ...file.attachment, size: 4 * 1024 ** 3 } };
  const messages = [photo, big];
  await assert.rejects(exportSelection({ ...chat, messages, loadImage: assert.fail, loadAttachment: assert.fail },
    messages, active, assert.fail), /Update Pepper/);
});
