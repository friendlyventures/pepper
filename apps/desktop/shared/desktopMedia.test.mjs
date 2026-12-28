import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { composerDraft, sendDraft } from './composer.ts';

registerHooks({
  resolve(specifier, context, next) {
    // Each desktop CI job installs dependencies only in its own workspace.
    if (specifier === 'base64-js') {
      return next(specifier, { ...context, parentURL: pathToFileURL('package.json').href });
    }
    return next(specifier.startsWith('.') && !specifier.endsWith('.ts')
      ? specifier + '.ts' : specifier, context);
  },
});
const { registerLargeFiles } = await import('../../mobile/largeFiles.ts');
const { isDocumentDrop } = await import('./documentDrop.ts');

const { galleryPages } = await import('./galleryPages.ts');
const { galleryKey, galleryWindow } = await import('../../mobile/mediaGallery.ts');

test('the active desktop lightbox retains only its immediate neighbors and never warms a large download', () => {
  const MB = 1024 ** 2;
  const items = [{}, { size: 900000 }, { size: 8 * MB, motionSize: MB },
    { kind: 'video', size: 64 * MB }, { kind: 'video', size: 65 * MB },
    { kind: 'gif' }, { kind: 'video', size: 3 * MB }]
    .map((image, id) => ({ id: String(id), sender: 'a', recipient: 'b', image }));
  const window = (id, list = items) => galleryPages(galleryWindow(list, galleryKey(items[id])))
    .map(({ item, mode }) => [Number(item.id), mode]);
  assert.deepEqual(window(1), [[1, 'selected'], [0, 'preload'], [2, 'cached']]);
  assert.deepEqual(window(2), [[2, 'selected'], [1, 'preload'], [3, 'retain']]);
  assert.deepEqual(window(3), [[3, 'selected'], [2, 'cached']]);
  assert.deepEqual(window(4), [[4, 'selected'], [3, 'retain'], [5, 'cached']]);
  assert.deepEqual(window(5), [[5, 'selected'], [6, 'cached']]);
  assert.deepEqual(window(2, items.filter(item => item !== items[2])), []);
});

test('Finder and Explorer book drops attach the original without treating visual media as files', () => {
  assert.equal(isDocumentDrop('.epub'), true);
  assert.equal(isDocumentDrop('Low Tide.EPUB', 'application/epub+zip'), true);
  assert.equal(isDocumentDrop('Low Tide.epub', 'application/zip'), true);
  assert.equal(isDocumentDrop('Notes.markdown'), true);
  assert.equal(isDocumentDrop('Map.pdf'), true);
  assert.equal(isDocumentDrop('Notes.txt', 'text/plain'), true);
  assert.equal(isDocumentDrop('Archive.zip', 'application/zip'), true);
  assert.equal(isDocumentDrop('Song.mp3', 'audio/mpeg'), true);
  assert.equal(isDocumentDrop('Photo.epub', 'image/heic'), false);
  assert.equal(isDocumentDrop('Clip.zip', 'video/mp4'), false);
  assert.equal(isDocumentDrop('Photo.cr3'), false);
  assert.equal(isDocumentDrop('Unknown'), true);
  assert.equal(isDocumentDrop('Archive.fvblob', 'application/octet-stream'), true);
  assert.equal(isDocumentDrop('Screenshot.JPG', 'application/octet-stream'), false);
  assert.equal(isDocumentDrop('clip.mov'), false);
});

test('an ambiguous file cannot silently attach the original bytes of a photo or movie', async () => {
  const { checkDocumentHeader } = await import('./documentDrop.ts');
  for (const header of ['\xff\xd8\xff', 'GIF89a', '\x89PNG\r\n\x1a\n', 'RIFF....WEBP', '....ftypheic', '....ftypisom']) {
    assert.throws(() => checkDocumentHeader(Buffer.from(header, 'latin1')), /Choose File/);
  }
  for (const header of ['%PDF-', 'PK\x03\x04', '\0\xfe\xff', '....ftypM4A ', 'RIFF....WAVE']) {
    assert.doesNotThrow(() => checkDocumentHeader(Buffer.from(header, 'latin1')));
  }
});

const { stageDesktopMedia, desktopQualitySummary, desktopQualityEditor, selectDesktopQuality,
  prepareDesktopMedia, discardDesktopMedia, originalDesktopMedia } = await import('./desktopMedia.ts');
const thumb = { width: 200, height: 150, jpeg: 'AAAA' };
const firstId = '10000000-0000-4000-8000-000000000001';
const secondId = '10000000-0000-4000-8000-000000000002';
const source = { width: 4000, height: 3000, prepare: async quality => ({ ...thumb, jpeg: quality }) };
const chat = { canSendImages: true, canSendVideos: true, sendPhotos: (_peer, _text, _reply, images) => images };
const current = () => true;
const prepare = (draft, controller = new AbortController(), valid = current) =>
  prepareDesktopMedia(draft, { canSendExtendedMedia: true }, controller.signal, valid);

test('duplicate picks keep distinct choices through draft edits and removal, GIFs bypass export', async () => {
  const releases = [];
  const defaults = { photoQuality: 'high' };
  const a = stageDesktopMedia(thumb, { ...source, release: () => releases.push('a') }, defaults);
  defaults.photoQuality = 'standard';
  const b = stageDesktopMedia(thumb, { ...source, release: () => releases.push('b') }, defaults);
  const gif = { kind: 'gif', ...thumb, jpeg: 'AA==', size: 1048576 };
  const images = [a, gif, b];
  const batch = desktopQualitySummary(images, true);
  assert.deepEqual(batch.items.map(i => i.quality), ['high', 'standard']);
  assert.deepEqual(batch.items.map(i => i.index), [0, 2]);
  assert.equal(batch.items[0].originalAvailable, false);
  const editor = desktopQualityEditor(batch.items, images, batch.items[1].id, true, 'high');
  assert.equal(editor.count, 2);
  assert.equal(editor.canConfirm, true);
  const pair = desktopQualitySummary([a, b], true);
  assert.deepEqual(editor.rows, desktopQualityEditor(pair.items, [a, b], batch.items[1].id, true, 'high').rows);
  assert.equal(desktopQualityEditor(batch.items, [b, a], batch.items[1].id, true, 'high').canConfirm, false);
  const draft = { text: 'Caption', images };
  assert.ok(sendDraft(chat, 'peer', draft).error);
  const changed = selectDesktopQuality(draft, 'dataSaver', batch.items[1].id);
  assert.deepEqual(composerDraft(changed), { body: 'Caption' });
  assert.deepEqual((await prepare(changed)).images.map(i => i.jpeg), ['high', 'AA==', 'dataSaver']);
  const reordered = { ...changed, images: [b, a] };
  const all = selectDesktopQuality(reordered, 'standard');
  assert.deepEqual(desktopQualitySummary(all.images, true).items.map(i => i.quality), ['standard', 'standard']);
  discardDesktopMedia(images, [b]);
  discardDesktopMedia(images);
  assert.deepEqual(releases, ['a', 'b']);
  await assert.rejects(prepare(changed), /Attach this item/);
});

test('a restricted encoder requires an explicit choice and only common batch options are shown', async () => {
  const images = [
    stageDesktopMedia(thumb, { ...source, qualities: ['standard', 'high'] }),
    stageDesktopMedia(thumb, { ...source, qualities: ['dataSaver', 'standard'] }, { photoQuality: 'high' }),
  ];
  const summary = desktopQualitySummary(images, false);
  assert.equal(summary.available, false);
  const editor = desktopQualityEditor(summary.items, images, summary.items[0].id, true, 'high');
  assert.deepEqual(editor.rows.map(row => row.quality), ['standard']);
  assert.equal(editor.canConfirm, false);
  await assert.rejects(prepare({ text: '', images }), /Choose another/);
  const draft = selectDesktopQuality({ text: '', images }, 'standard');
  assert.deepEqual((await prepare(draft)).images.map(i => i.jpeg), ['standard', 'standard']);
});

test('aborted exports, stale drafts and enqueue refusals clean up only prepared copies', async () => {
  const released = [];
  registerLargeFiles({ release: async id => { released.push(id); } });
  const noSourceRelease = () => assert.fail('draft source was discarded');
  const controller = new AbortController();
  let interrupt = true;
  let stale = false;
  const images = [firstId, secondId].map(localFileId => stageDesktopMedia(thumb, { ...source,
    release: noSourceRelease,
    prepare: async () => {
      if (interrupt) controller.abort();
      if (localFileId === secondId) stale = true;
      return { ...thumb, localFileId };
    },
  }));
  const draft = { text: 'Caption', images };
  assert.equal(await prepare(draft, controller), undefined);
  assert.deepEqual(released.splice(0), [firstId]);
  interrupt = false;
  const both = [firstId, secondId];
  assert.equal(await prepare(draft, undefined, () => !stale), undefined);
  assert.deepEqual(released.splice(0), both);
  const prepared = await prepare(draft);
  assert.throws(() => sendDraft({ ...chat, sendPhotos() { throw new Error('Full'); } }, 'peer', prepared), /Full/);
  assert.deepEqual(released.splice(0), both);
  assert.ok(sendDraft({ ...chat, canSendImages: false }, 'peer', await prepare(draft)).error);
  assert.deepEqual(released.splice(0), both);
  assert.equal(sendDraft(chat, 'peer', await prepare(draft)).sent.localFileId, firstId);
  assert.deepEqual(released, []);
});

test('High HDR export uses the local node capability and only paired exports reach the queue with HDR metadata', async () => {
  const requests = [];
  const signal = new AbortController().signal;
  const video = { ...thumb, kind: 'video' };
  const pick = (hdr, videoQuality, fallback = false) => stageDesktopMedia(video, {
    ...video, hdr,
    async prepare(quality, _signal, _extended, includeHDR) {
      requests.push([quality, includeHDR]);
      return includeHDR && !fallback ? { ...video, jpeg: '', localFileId: firstId, size: 5100000, hdrSize: 2000000 } : video;
    },
  }, { videoQuality });
  const draft = { text: '', images: [
    pick(true, 'standard'), pick(true, 'high'), pick(false, 'high'), pick(true, 'dataSaver'), pick(true, 'high', true),
  ] };
  const prepared = await prepareDesktopMedia(draft,
    { canSendExtendedMedia: true, canSendHdrVideo: true }, signal, current);
  assert.deepEqual(requests, [['standard', false], ['high', true], ['high', false], ['dataSaver', false], ['high', true]]);
  let queued;
  sendDraft({ ...chat, sendPhotos(_peer, _text, _reply, images) { queued = images; return images; } }, 'group', prepared);
  assert.equal(prepared.images, queued);
  assert.deepEqual(queued.map(image => image.hdrSize), [undefined, 2000000, undefined, undefined, undefined]);
  assert.equal(queued[1].size, 5100000);
});

test('legacy nodes use SDR and a stale or aborted HDR draft cannot start an export', async () => {
  const video = { ...thumb, kind: 'video' };
  const pick = (hdr, videoQuality) => stageDesktopMedia(video, { ...video, hdr,
    async prepare(_quality, _signal, _extended, includeHDR) {
      assert.equal(includeHDR, false);
      return video;
    },
  }, { videoQuality });
  const controller = new AbortController();
  const images = [pick(true, 'high'), pick(true, 'high')];
  const run = (node, picks = images, valid = current) =>
    prepareDesktopMedia({ text: '', images: picks }, node, controller.signal, valid);
  const capable = { canSendExtendedMedia: true, canSendHdrVideo: true };
  const expected = [video, video];
  assert.deepEqual((await run(capable, [pick(true, 'standard'), pick(false, 'high')])).images, expected);
  assert.deepEqual((await run({ canSendHdrVideo: true })).images, expected);
  assert.deepEqual((await run({ canSendExtendedMedia: true })).images, expected);
  const stale = [stageDesktopMedia(video, { ...video, hdr: true, prepare: () => assert.fail('stale export') },
    { videoQuality: 'high' })];
  assert.equal(await run(capable, stale, () => false), undefined);
  controller.abort();
  assert.equal(await run(capable, stale), undefined);
});

test('an unrequested rendition is rejected and its staged copy released before enqueue', async () => {
  const released = [];
  registerLargeFiles({ release: async id => { released.push(id); } });
  const item = stageDesktopMedia(thumb, { ...source, kind: 'video', hdr: true,
    prepare: async () => ({ ...thumb, jpeg: '', localFileId: secondId, kind: 'video', size: 5100000, hdrSize: 2000000 }),
  }, { videoQuality: 'high' });
  await assert.rejects(prepare({ text: '', images: [item] }), /prepare this attachment/);
  assert.deepEqual(released, [secondId]);
});

test('original conversion requires a matching single source and drops late file results', async () => {
  const file = { kind: 'file', name: 'still.heic', size: 300, jpeg: '' };
  const dropped = [];
  const original = stageDesktopMedia(thumb, { ...source, original: async () => file, discardOriginal: f => dropped.push(f) });
  const draft = { text: 'Caption', images: [original] };
  const id = desktopQualitySummary(draft.images, true).items[0].id;
  const signal = new AbortController().signal;
  assert.equal(await originalDesktopMedia(draft, 'other', signal, current), undefined);
  assert.equal(await originalDesktopMedia({ ...draft, images: [original, thumb] }, id, signal, current), undefined);
  assert.equal(await originalDesktopMedia(draft, id, signal, () => false), undefined);
  assert.deepEqual(dropped, [file]);
  assert.deepEqual(await originalDesktopMedia(draft, id, signal, current), { text: 'Caption', images: undefined, attachment: file });
});
