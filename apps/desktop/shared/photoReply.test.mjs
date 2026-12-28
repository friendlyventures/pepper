import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { composerDraft } from './composer.ts';

registerHooks({
  resolve(specifier, context, next) {
    return next(/\/(albums|mediaGallery|photoGeometry)$/.test(specifier) ? specifier + '.ts' : specifier, context);
  },
});
const { albumIds } = await import('../../mobile/albums.ts');
const { canShowInChat, galleryKey, hasChatMessage } = await import('../../mobile/mediaGallery.ts');
const { photoQuote, photoReplyTarget } = await import('./photoReply.ts');
const { photoFlightFrames } = await import('./sendMotion.ts');

const image = { width: 1200, height: 900 };
const [cover, second, third] = albumIds([image, image, image], () => '12345678-9abc-4def-8123-456789abcdef')
  .map((id, i) => ({ id, body: i === 0 ? 'Which one?' : '', recipient: 'group', sender: 'maya', status: 'received', image }));

test('replying to an album item survives a missing cover and keeps the exact message ID in the draft', () => {
  const { key, label } = photoQuote(second);
  assert.equal(label, 'Photo 2 of 3');
  const selected = photoReplyTarget([third, second], key);
  assert.deepEqual(composerDraft({ text: 'This one.', reply: selected }).reply, { sender: 'maya', id: second.id });
  assert.equal(photoReplyTarget([cover, third, { ...second, recipient: 'me' }], key), undefined);
});

test('Show in Chat resolves the selected slide in its own archive, even outside the loaded window', () => {
  const chat = { account: { id: 'me' }, messages: [cover, third, { ...second, recipient: 'me' }] };
  assert.equal(hasChatMessage(chat, 'group', second), false);
  chat.history = { locate: (peer, ref) => peer === 'group' && ref.id === second.id && ref.sender === second.sender };
  assert.ok(hasChatMessage(chat, 'group', second));
  assert.equal(hasChatMessage(chat, 'maya', second), false);
  chat.history.locate = () => null;
  assert.equal(hasChatMessage(chat, 'group', third), false); // deleted while the menu was open
  for (const change of [{ notificationPreview: true }, { status: 'failed' }, { status: 'queued' }]) {
    assert.equal(canShowInChat({ ...second, ...change }), false);
  }
});

test('after acknowledgment the viewer resolves the submission key to the durable message', () => {
  const pending = { ...second, status: 'queued', submissionId: second.id };
  const saved = { ...pending, id: 'node-id', status: 'sent' };
  const current = photoReplyTarget([saved], galleryKey(pending));
  assert.equal(current.id, saved.id);
  assert.equal(photoQuote(current).label, 'Photo 2 of 3');
  assert.equal(photoQuote({ ...saved, submissionId: undefined }).label, 'Photo');
});

test('a missing original, transient preview or non-still falls back to the ordinary quote', () => {
  assert.equal(photoQuote(undefined), undefined);
  for (const change of [{ notificationPreview: true }, { status: 'failed' }, { status: 'queued' },
    { image: undefined }, { image: { ...image, kind: 'video' } }, { image: { ...image, kind: 'gif' } }]) {
    const item = { ...second, ...change };
    assert.equal(photoQuote(item), undefined);
    assert.equal(photoReplyTarget([item], galleryKey(second)), undefined);
  }
});

test('the growing image meets its caption at every frame, including a shrinking panorama', () => {
  const thumb = 92;
  for (const [width, height] of [[320, 480], [192, 192], [320, 44], [44, 300]]) {
    const travel = -600;
    const frames = photoFlightFrames(width - thumb, height - thumb);
    assert.equal(frames[0].p, 0);
    assert.equal(frames.at(-1).p, 1);
    for (const { p, grow, arc, lift, inset } of frames) {
      const bottom = travel * p - arc + thumb + (height - thumb) * grow;
      const caption = thumb + (travel + height - thumb) * p - lift;
      assert.ok(Math.abs(bottom - caption) < 1e-6);
      if (p === 0 || p === 1) {
        assert.equal(grow, p);
        assert.equal(Math.abs(inset), 0);
        assert.equal(arc, 0);
      } else {
        assert.ok(grow >= 0 && grow < p);
      }
    }
  }
});
