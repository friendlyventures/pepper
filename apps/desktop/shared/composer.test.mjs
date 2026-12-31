import assert from 'node:assert/strict';
import test from 'node:test';
import { canSaveRevision, composerDraft, createUpdateGuard, gifShortcut, hasUpdateDraft, saveDraft, sendDraft } from './composer.ts';
import { rememberSelection, restoredSelection } from './draftSelection.ts';

test('returning from the menu restores only this window’s unchanged draft selection', () => {
  const drafts = new Map();
  const phrase = 'Meet at noon';
  const range = { start: 8, end: 12 };
  const end = { start: 12, end: 12 };
  rememberSelection(drafts, 'maya', phrase, range);
  assert.deepEqual(restoredSelection(drafts, 'saved', phrase), end);
  assert.deepEqual(restoredSelection(new Map(), 'maya', phrase), end);
  assert.deepEqual(restoredSelection(drafts, 'maya', phrase), range);
  // A paired device replaced the draft with another of the same length.
  assert.deepEqual(restoredSelection(drafts, 'maya', 'Meet at five'), end);
  assert.deepEqual(restoredSelection(drafts, 'maya', phrase), end);
});

test('GIF search starts after the space, preserves reply context and leaves existing drafts alone', () => {
  const reply = { sender: 'them', id: '42' };
  const empty = { text: '', reply };
  assert.deepEqual(gifShortcut(), { text: '@gif ', caret: 5, mentions: [] });
  assert.deepEqual(gifShortcut(empty), gifShortcut());
  for (const draft of [{ text: 'private message' }, { text: ' ' }, { images: [{}] }, { attachment: {} }]) {
    assert.equal(gifShortcut({ ...empty, ...draft }), undefined);
  }
});

test('clearing a sidebar draft preserves the recording guard and new edits invalidate restart consent', () => {
  const reports = [];
  const guard = createUpdateGuard(busy => reports.push(busy));
  guard.setBusy(true, true);
  guard.setBusy(false);
  assert.deepEqual(reports, [true]);
  guard.invalidate();
  guard.setBusy(false, true);
  guard.setBusy(false, false);
  assert.deepEqual(reports, [true, true, false]);
});

test('only meaningful pending work across chats needs an update warning', () => {
  const drafts = new Map();
  saveDraft(drafts, 'active', { text: ' \n ' });
  assert.equal(hasUpdateDraft(drafts), false);
  for (const work of [{ text: 'hello' }, { reply: { id: '1' } }, { images: [{}] }, { attachment: {} }]) {
    saveDraft(drafts, 'other', { text: '', ...work });
    assert.equal(hasUpdateDraft(drafts), true);
    saveDraft(drafts, 'other', { text: '' });
    assert.equal(hasUpdateDraft(drafts), false);
  }
});

test('portable drafts preserve mention offsets and reply identity without copying private media or quoted text', () => {
  const mentions = [{ start: 3, length: 4, id: 'eric' }];
  const reply = { sender: 'them', id: '42', body: 'Private message', image: { jpeg: 'private' } };
  const expected = { body: '🌸 Eric', mentions, reply: { sender: 'them', id: '42' } };
  const draft = { text: expected.body, mentions, reply };
  assert.deepEqual(composerDraft({ ...draft, attachment: { localFileId: 'secret' } }), expected);
  assert.deepEqual(composerDraft({ ...draft, images: [reply.image], botPhotoRevision: 'v2' }), expected);
  assert.deepEqual(composerDraft({ text: '', mentions: [] }), { body: '' });
});

test('an edit must change the message, but a media caption can be cleared', () => {
  const message = { body: 'Old' };
  assert.equal(canSaveRevision(message, ' Old '), false);
  assert.equal(canSaveRevision(message, '  '), false);
  assert.equal(canSaveRevision(message, 'New'), true);
  assert.equal(canSaveRevision({ ...message, image: {} }, ''), true);
});

test('the send animation targets the album cover or the last individual media message', () => {
  const first = { jpeg: 'cover' };
  const second = { jpeg: 'second' };
  const movie = { kind: 'video' };
  const draft = { text: ' Caption ', reply: { id: '123', sender: 'them', body: 'Hello' }, images: [first, second] };
  const chat = {
    canSendImages: true, canSendVideos: true,
    sendPhotos(peer, body, reply, photos) {
      assert.equal(peer, 'them');
      assert.equal(body, 'Caption');
      assert.deepEqual(reply, { id: '123', sender: 'them' });
      return photos.map(image => ({ image }));
    },
  };
  const album = sendDraft(chat, 'them', draft);
  assert.equal(album.sent.image, first);
  assert.equal(album.image, first);
  const mixed = sendDraft(chat, 'them', { ...draft, images: [first, movie] });
  assert.equal(mixed.sent.image, movie);
  assert.equal(mixed.image, movie);
});

test('retagging identical first names and queued sends preserve identity through leading spaces', () => {
  const mentions = [{ start: 2, length: 4, id: 'eric1' }];
  const old = { body: 'Eric', mentions: [{ start: 0, length: 4, id: 'eric1' }] };
  assert.equal(canSaveRevision(old, '  Eric ', mentions), false);
  assert.equal(canSaveRevision(old, '  Eric ', [{ ...mentions[0], id: 'eric2' }]), true);
  assert.equal(canSaveRevision(old, 'Eric'), true);
  const chat = { send: (_, text, _reply, _image, tokens) => ({ text, mentions: tokens }) };
  const draft = { text: '  Eric ', mentions };
  assert.deepEqual(sendDraft(chat, 'group', draft).sent, draft);
});
