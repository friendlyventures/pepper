import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { outgoingMediaInfo } from '../model.ts';
import {
  applyMediaQuality, batchMediaQuality, batchMediaQualityChoices, mediaBatchSize, mediaQualities, mediaQualityChoices,
  mediaQualityFor, mediaQualityScope, mediaResolutionLabel, inlineMediaLimits, mediaExportLimits, mediaRouteFor, planMediaExport,
} from '../mediaQuality.ts';

const photo = { width: 4032, height: 3024 };
const video = { kind: 'video', width: 2160, height: 3840, durationMs: 10_000 };

test('changing the preview scope keeps explicit choices and never silently changes the target', () => {
  const image = { ...photo, id: 'image', quality: 'high', qualities: ['standard', 'high'] };
  const clip = { ...video, id: 'clip', quality: 'standard', qualities: ['standard'] };
  const items = [image, clip];
  const single = mediaQualityScope(items, image.id, false, 'high');
  assert.deepEqual(single.items, [image]);
  assert.ok(single.canConfirm && single.canApplyAll);
  const all = mediaQualityScope(items, image.id, true, 'high');
  assert.deepEqual(all.choices, ['standard']);
  assert.equal(all.canConfirm, false);
  assert.ok(mediaQualityScope(items, image.id, true, 'standard').canConfirm);
  assert.equal(mediaQualityScope([image], image.id, true, 'standard').canConfirm, false);
  assert.equal(mediaQualityScope(items, 'removed', true, 'standard').canConfirm, false);
  assert.equal(mediaQualityScope([image, { ...clip, qualities: ['dataSaver'] }], image.id, false).canApplyAll, false);
});

test('new picks use independent defaults, edits stay on the intended duplicate and never opt into motion', () => {
  const defaults = { photoQuality: 'high', videoQuality: 'dataSaver' };
  const draft = [
    { ...photo, id: 'first', motionAvailable: true, quality: mediaQualityFor(photo, defaults) },
    { ...video, id: 'clip', quality: mediaQualityFor(video, defaults) },
    { ...photo, id: 'second', quality: 'high', bytes: 4096, hdrBytes: 2048 },
  ];
  defaults.photoQuality = 'standard';
  assert.equal(mediaQualityFor(photo, defaults), 'standard');
  assert.equal(mediaQualityFor(video, { videoQuality: 'unsupported' }), 'standard');
  assert.equal(batchMediaQuality(draft), 'mixed');

  const preview = applyMediaQuality(draft.toReversed(), 'standard', 'second');
  assert.deepEqual(preview.map(item => item.quality), ['standard', 'dataSaver', 'high']);
  assert.equal(preview[0].bytes, undefined);
  assert.equal(preview[0].hdrBytes, undefined);
  assert.equal(draft[2].bytes, 4096);
  const batch = applyMediaQuality(preview, 'high');
  assert.equal(batchMediaQuality(batch), 'high');
  assert.ok(batch.every(item => !item.includeMotion));
});

test('fit oriented sources without upscaling or stretching portrait and panoramic content', () => {
  assert.deepEqual(mediaQualities.map(q => mediaResolutionLabel(photo, q)), ['960 × 720', '1600 × 1200', '2560 × 1920']);
  assert.deepEqual(mediaQualities.map(q => mediaResolutionLabel(video, q)), ['480 × 854', '720 × 1280', '1080 × 1920']);
  assert.equal(mediaResolutionLabel({ ...video, width: 3000, height: 500 }, 'high'), '1920 × 320');
  assert.equal(mediaResolutionLabel({ ...video, width: 4096, height: 4096 }, 'standard'), '720 × 720');
  assert.equal(mediaResolutionLabel({ width: 91, height: 73 }, 'high'), '91 × 73');
  assert.equal(mediaResolutionLabel({ ...video, width: 321, height: 241 }, 'high'), '320 × 240');
});

test('collapse identical exports and retain the current checkmark', () => {
  const small = { width: 200, height: 100 };
  assert.deepEqual(mediaQualityChoices({ ...small, hasAlpha: true }, 'high'), ['high']);
  assert.deepEqual(mediaQualityChoices({ ...small, hasAlpha: true, qualities: ['standard'] }, 'high'), ['standard']);
  assert.deepEqual(mediaQualityChoices({ ...small, kind: 'video', sourceVideoBitrate: 2_000_000 }, 'high'), ['dataSaver', 'high']);
  assert.deepEqual(mediaQualityChoices(small), mediaQualities);
});

test('restricted sources block unsupported defaults and never partially change a batch', () => {
  const small = { width: 200, height: 100, hasAlpha: true };
  const first = { ...small, id: 'a', quality: 'high', qualities: ['dataSaver', 'standard'], includeMotion: true };
  const second = { ...small, id: 'b', quality: 'high', qualities: ['standard', 'high'] };
  const draft = [first, second];
  assert.equal(mediaBatchSize(draft), '');
  assert.deepEqual(batchMediaQualityChoices(draft), ['standard']);
  assert.deepEqual(applyMediaQuality(draft, 'dataSaver'), draft);
  const corrected = applyMediaQuality(draft, 'standard');
  assert.deepEqual(corrected.map(item => item.id), ['a', 'b']);
  assert.deepEqual(corrected.map(item => item.includeMotion), [true, undefined]);
  assert.equal(batchMediaQuality(corrected), 'standard');
  assert.deepEqual(batchMediaQualityChoices([first, { ...second, qualities: ['high'] }]), []);
});

test('a batch switches from approximate to measured, counts selected resources, never shows a partial total', () => {
  const base = { ...photo, id: 'photo', quality: 'high', bytes: 1024, hdrBytes: 1024, motionBytes: 1024 };
  const clip = { ...video, id: 'video', quality: 'standard' };
  assert.equal(mediaBatchSize([base]), '2 KB');
  assert.equal(mediaBatchSize([{ ...base, includeMotion: true }]), '3 KB');
  assert.equal(mediaBatchSize([base, clip]), '≈3.7 MB');
  assert.equal(mediaBatchSize([base, { ...clip, bytes: 1024 }]), '3 KB');
  assert.equal(mediaBatchSize([base, { ...clip, durationMs: undefined }]), '');
  assert.equal(mediaBatchSize([{ ...base, includeMotion: true, motionBytes: undefined }]), '');
  assert.equal(mediaBatchSize([{ ...base, bytes: undefined, width: 0 }]), '');
  assert.ok(planMediaExport(clip, 'high').estimatedBytes > planMediaExport(clip, 'standard').estimatedBytes);
});

test('the exporter limits agree with what the mailbox accepts, without silently downgrading old routes', () => {
  for (const kind of ['photo', 'video']) {
    const { maxLongEdge, maxBytes } = mediaExportLimits[kind];
    const source = kind === 'video' ? video : photo;
    const { width, height } = planMediaExport(source, 'high');
    const exported = { width, height, kind: source.kind, jpeg: '', size: maxBytes,
      localFileId: 'f575650f-9da1-4e57-9665-3e4d40a75e9a' };
    const ready = { canSendExtendedMedia: true, canSendLargeVideo: true };
    const measured = { kind, width, height, bytes: maxBytes };
    assert.equal(mediaRouteFor(measured, ready), 'chunked');
    if (kind === 'video') {
      const legacy = { canSendExtendedMedia: true };
      assert.equal(mediaRouteFor(measured, legacy), 'unavailable');
      assert.equal(mediaRouteFor({ ...measured, bytes: 64 * 1024 ** 2 }, legacy), 'chunked');
    }
    assert.equal(mediaRouteFor(measured, { ...ready, bot: true }), 'unavailable');
    assert.equal(mediaRouteFor(measured), 'unavailable');
    assert.equal(mediaRouteFor({ ...measured, bytes: maxBytes + 1 }, ready), 'unavailable');
    assert.equal(mediaRouteFor({ ...measured, bytes: 4 * 1024 ** 2 }, ready), kind === 'photo' ? 'extended' : 'inline');
    assert.equal(Math.max(width, height), maxLongEdge);
    assert.equal(outgoingMediaInfo(exported, true).size, maxBytes);
    assert.throws(() => outgoingMediaInfo(exported, false));
    assert.throws(() => outgoingMediaInfo({ ...exported, size: maxBytes + 1 }, true));
    assert.throws(() => outgoingMediaInfo({ ...exported, width: maxLongEdge + 1 }, true));

    const inline = inlineMediaLimits[kind];
    const bytes = Buffer.alloc(inline.maxBytes, 0xff);
    if (kind === 'photo') bytes[1] = 0xd8;
    const image = { width: inline.maxLongEdge, height: 720, kind: source.kind, jpeg: bytes.toString('base64') };
    assert.equal(outgoingMediaInfo(image, false).size, undefined);
    assert.throws(() => outgoingMediaInfo({ ...image, width: inline.maxLongEdge + 1 }, false));
  }
});
