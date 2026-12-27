import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { before } from 'node:test';
import { motionPhotoFixture, still as fixtureStill } from './motionPhotoFixture.mjs';

const actions = { async exportDraftMedia() { throw new Error('Unexpected export'); } };
export const requireNativeModule = () => actions;
export const Paths = { availableDiskSpace: 2 ** 30 };
let prepareAttachments, registerLargeFiles, prepareDraftSend, prepareOriginalFile, releaseDraftSource;
before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'expo' || name === 'expo-file-system') return { url: import.meta.url, shortCircuit: true };
      return next(name.startsWith('./') ? name + '.ts' : name, context);
    },
  });
  try {
    ({ prepareAttachments } = await import('../draftMedia.ts'));
    ({ registerLargeFiles } = await import('../largeFiles.ts'));
    ({ prepareDraftSend, prepareOriginalFile, releaseDraftSource } = await import('../mobileMediaExport.ts'));
  } finally {
    hooks.deregister();
  }
});

const jpeg = '/9j/AA==';
const photo = { width: 80, height: 40, jpeg, source: { id: 'private', width: 3200, height: 1600 } };
const video = {
  kind: 'video', width: 2160, height: 3840, jpeg: '', poster: jpeg,
  source: { id: 'clip', width: 2160, height: 3840, previewUri: 'file:///private/clip.mov' },
};
const staged = { kind: 'video', width: 1080, height: 1920, jpeg: '', size: 5 * 1024 ** 2,
  localFileId: '00000000-0000-4000-b000-000000000001' };
const extended = { canSendExtendedMedia: true };

test('export from the selected source in order, with only approved bytes and metadata entering the queue', async t => {
  const gif = { kind: 'gif', width: 160, height: 90, jpeg: 'AAAAIGZ0eXBpc29t', poster: jpeg };
  const { added, warning } = prepareAttachments([photo, gif, video], true, 0);
  assert.equal(warning, '');
  assert.equal(added[2].uri, 'data:image/jpeg;base64,' + jpeg);
  const calls = [];
  t.mock.method(actions, 'exportDraftMedia', async (id, spec) => {
    calls.push([id, spec.width, spec.height, spec.includeMotion]);
    return id === 'clip' ? { ...staged, poster: jpeg, source: video.source } :
      { width: spec.width, height: spec.height, jpeg, source: photo.source };
  });
  const output = await prepareDraftSend([
    { ...added[0], quality: 'dataSaver' }, added[1], { ...added[2], quality: 'high' },
  ], extended);
  assert.deepEqual(calls, [['private', 960, 480, false], ['clip', 1080, 1920, false]]);
  assert.deepEqual(output, [{ width: 960, height: 480, jpeg },
    { kind: 'gif', width: 160, height: 90, jpeg: gif.jpeg }, staged]);
});

test('a cancelled batch reclaims every staged output, including a late native result, without dropping sources', async t => {
  const released = [];
  registerLargeFiles({ async release(id) { released.push(id); } });
  const abort = new AbortController();
  const ids = [staged.localFileId, '00000000-0000-4000-b000-000000000002'];
  const cancelled = [];
  actions.cancelDraftExport = async id => { cancelled.push(id); };
  actions.releaseDraftMedia = async id => { released.push(id); };
  t.mock.method(actions, 'exportDraftMedia', async id => {
    if (id === 'second') abort.abort();
    return { ...staged, localFileId: ids[id === 'second' ? 1 : 0] };
  });
  const [pick] = prepareAttachments([video], true, 0).added;
  const items = ['first', 'second', 'third'].map(id => ({ ...pick, source: { ...pick.source, id }, quality: 'high' }));
  await assert.rejects(prepareDraftSend(items, { ...extended, signal: abort.signal }), { name: 'AbortError' });
  assert.deepEqual(cancelled, ['second']);
  assert.deepEqual(released.sort(), ids);
  const { rejected } = prepareAttachments([video, photo], true, 6);
  rejected.forEach(releaseDraftSource);
  assert.deepEqual(released.slice(2), ['clip', 'private']);
});

test('never send a thumbnail, flattened PNG, unapproved original, or motion as fallback', async t => {
  const { added: [pick] } = prepareAttachments([photo], true, 0);
  const encode = t.mock.method(actions, 'exportDraftMedia', async () => ({ width: 1600, height: 800, jpeg }));
  await assert.rejects(prepareDraftSend([{ ...pick, quality: 'high' }]), /Standard/);
  await assert.rejects(prepareDraftSend([{ ...pick, quality: 'high' }], { ...extended, bot: true }), /Standard/);
  await assert.rejects(prepareDraftSend([{ ...pick, quality: 'high',
    source: { ...pick.source, qualities: ['standard'] } }], extended), /available quality/);
  await assert.rejects(prepareDraftSend([{ ...pick, quality: 'standard', includeMotion: true }]), /Motion/);
  const original = actions.prepareOriginalFile = t.mock.fn();
  await assert.rejects(prepareOriginalFile(pick.source), /original/);
  assert.equal(original.mock.callCount(), 0);
  assert.equal(encode.mock.callCount(), 0);
  await assert.rejects(prepareDraftSend([{ ...pick, quality: 'standard',
    source: { ...pick.source, hasAlpha: true } }]), /prepare/);
  assert.deepEqual(await prepareDraftSend([{ ...pick, quality: 'standard' }]), [{ width: 1600, height: 800, jpeg }]);
});

test('muted edits keep preview audio off and cannot expose the unedited file', async () => {
  const source = { ...video.source, originalAvailable: true };
  const { added } = prepareAttachments([{ ...video, source: { ...source, previewMuted: true } }, { ...video, source }], true, 0);
  assert.equal(added[0].source.previewMuted, true);
  assert.equal(added[0].source.originalAvailable, false);
  assert.equal(added[1].source.previewMuted, undefined);
  assert.equal(added[1].source.originalAvailable, true);
});

test('only an approved photo can export motion and its byte counts survive staging', async t => {
  const source = { ...photo.source, motionAvailable: true, motionBytes: 1234 };
  const { added: [pick, muted, clip] } = prepareAttachments([
    { ...photo, source }, { ...photo, source: { ...source, previewMuted: true } },
    { ...video, source: { ...video.source, motionAvailable: true } },
  ], true, 0);
  assert.equal(pick.source.motionAvailable, true);
  assert.equal(pick.source.motionBytes, 1234);
  const capable = { ...extended, canSendMotionPhotos: true };
  const live = { ...pick, quality: 'standard', includeMotion: true };
  const still = { width: 1600, height: 800, jpeg };
  const movie = { ...still, jpeg: '', size: staged.size, localFileId: staged.localFileId, motionSize: 3 * 1024 ** 2 };
  const released = [];
  registerLargeFiles({ async release(id) { released.push(id); } });
  const encode = t.mock.method(actions, 'exportDraftMedia', async (_id, spec) =>
    spec.includeMotion ? { ...movie, source } : still);
  for (const opts of [extended, { ...capable, bot: true }]) {
    await assert.rejects(prepareDraftSend([live], opts), /Motion/);
  }
  for (const item of [muted, clip]) {
    assert.equal(item.source.motionAvailable, false);
    await assert.rejects(prepareDraftSend([{ ...item, includeMotion: true, quality: 'standard' }], capable), /Motion/);
  }
  assert.equal(encode.mock.callCount(), 0);
  assert.deepEqual(await prepareDraftSend([live, { ...pick, quality: 'standard' }], capable), [movie, still]);
  encode.mock.mockImplementationOnce(async () => still);
  await assert.rejects(prepareDraftSend([live], capable), /motion/);
  encode.mock.mockImplementationOnce(async () => movie);
  await assert.rejects(prepareDraftSend([{ ...pick, quality: 'standard' }], capable), /prepare/);
  assert.deepEqual(released, [movie.localFileId]);
});

test('inline motion requires consent and matching MP4 length, and pasting a copy yields only the still', async t => {
  const live = motionPhotoFixture();
  const still = { width: live.width, height: live.height, jpeg: fixtureStill.toString('base64') };
  const { added: [copy] } = prepareAttachments([live], true, 0);
  assert.deepEqual(copy.image, still);
  assert.deepEqual(await prepareDraftSend([copy]), [still]);
  const source = { id: 'live', width: live.width, height: live.height, motionAvailable: true };
  const pick = { image: still, source, quality: 'high', includeMotion: true };
  const capable = { ...extended, canSendMotionPhotos: true };
  const encode = t.mock.method(actions, 'exportDraftMedia', async () => live);
  assert.deepEqual(await prepareDraftSend([pick], capable), [live]);
  encode.mock.mockImplementationOnce(async () => ({ ...live, motionSize: live.motionSize - 1 }));
  await assert.rejects(prepareDraftSend([pick], capable), /motion/);
  encode.mock.mockImplementationOnce(async () => ({ ...live, motionSize: undefined }));
  await assert.rejects(prepareDraftSend([{ ...pick, includeMotion: false }], capable), /prepare/);
});

test('only High HDR videos on a capable home node request the extra rendition', async t => {
  const { added: [hdr, sdr] } = prepareAttachments([{ ...video, source: { ...video.source, hdr: true } }, video], true, 0);
  const high = { ...hdr, quality: 'high' };
  const options = { ...extended, canSendHdrVideo: true };
  const enhanced = { ...staged, hdrSize: 1024 ** 2 };
  const encode = t.mock.method(actions, 'exportDraftMedia', async (_id, spec) =>
    spec.includeHDR ? enhanced : { ...staged, width: spec.width, height: spec.height });
  await prepareDraftSend([{ ...sdr, quality: 'high' }, { ...hdr, quality: 'standard' }], options);
  const output = await prepareDraftSend([high, { ...sdr, quality: 'high' }, high], options);
  assert.deepEqual(output, [enhanced, staged, enhanced]);
  assert.deepEqual(encode.mock.calls.map(call => call.arguments[1].includeHDR), [false, false, true, false, true]);
  assert.deepEqual(await prepareDraftSend([high], extended), [staged]);
  encode.mock.mockImplementationOnce(async () => staged);
  assert.deepEqual(await prepareDraftSend([high], options), [staged]);
  encode.mock.mockImplementationOnce(async () => enhanced);
  await assert.rejects(prepareDraftSend([high], extended), /prepare/);
  const abort = new AbortController();
  const count = encode.mock.callCount();
  abort.abort();
  await assert.rejects(prepareDraftSend([high], { ...options, signal: abort.signal }), { name: 'AbortError' });
  assert.equal(encode.mock.callCount(), count);
});

test('originals require separate approval and a late large file cannot escape cancellation', async t => {
  const source = { ...video.source, originalAvailable: true };
  const released = [];
  registerLargeFiles({ async release(id) { released.push(id); } });
  const controller = new AbortController();
  const nativeFile = { ...staged, kind: 'file', name: 'Video.mp4', source };
  actions.prepareOriginalFile = t.mock.fn(async () => {
    controller.abort();
    return nativeFile;
  });
  await assert.rejects(prepareOriginalFile(source, controller.signal), { name: 'AbortError' });
  assert.deepEqual(released, [staged.localFileId]);
  const attachment = await prepareOriginalFile(source);
  assert.deepEqual(attachment, { kind: 'file', jpeg: '', name: 'Video.mp4',
    size: staged.size, localFileId: staged.localFileId });
  assert.deepEqual(released, [staged.localFileId]);
});
