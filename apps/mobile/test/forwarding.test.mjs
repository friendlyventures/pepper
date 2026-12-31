import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('./') ? name + '.ts' : name, context);
  },
});
const { createForwarder, createShareDelivery, forwardChoices, forwardPreview, forwardTargets, forwardAuthor, initialForwardOptions,
  toggleForwardOption, ForwardRejected } = await import('../forwarding.ts');
const { albumIds, albumRows } = await import('../albums.ts');
hooks.deregister();

const original = {
  sender: 'sam', recipient: 'group:g', id: '1', body: 'private', status: 'received',
  forwardedFrom: 'Alex', editedAt: 50, image: { width: 30, height: 20 },
};
const book = {
  account: { id: 'me', name: 'Lee' },
  contacts: [{ id: 'sam', name: 'Sam' }, { id: 'old', name: 'Former', deleted: true },
    { id: 'group:g', name: 'Friends' }, { id: 'me', name: 'Saved Messages', saved: true }],
  messages: [{ ...original, createdAt: 100 }],
};

test('private notes default to anonymous, existing attribution survives and caption choices stay consistent', () => {
  const note = { ...original, sender: 'me', recipient: 'me', forwardedFrom: undefined };
  assert.equal(initialForwardOptions([note]).hideSender, true);
  assert.equal(forwardAuthor(book, original), 'Alex');
  assert.deepEqual(forwardTargets(book, '').map(t => t.id), ['me', 'group:g', 'sam']);
  assert.deepEqual(forwardTargets(book, ' SAM ').map(t => t.id), ['sam']);
  const initial = initialForwardOptions([original]);
  const hidden = toggleForwardOption(initial, 'hideCaption');
  assert.ok(hidden.hideSender && hidden.hideCaption);
  assert.deepEqual(toggleForwardOption(hidden, 'hideSender'), initial);
  const anonymous = toggleForwardOption(initial, 'hideSender');
  assert.deepEqual(toggleForwardOption(toggleForwardOption(anonymous, 'hideCaption'), 'hideCaption'), anonymous);
});

test('forwarding excludes a group only while an approved app replaces Chat', () => {
  const group = { selected: { supportsAppOnly: true } };
  const botUI = { forPeer: id => id === 'group:g' ? group : undefined };
  assert.deepEqual(forwardTargets({ ...book, botUI }, 'friend').map(p => p.id), ['group:g']);
  group.appOnly = group.selected;
  assert.deepEqual(forwardTargets({ ...book, botUI }, 'friend'), []);
  assert.deepEqual(forwardTargets({ ...book, botUI }, '').map(p => p.id), ['me', 'sam']);
});

test('hiding senders by default keeps captions and lets you restore credit for one forward', () => {
  const messages = [original, { ...original, id: '2', forwardedFrom: 'Maya' }];
  const start = () => initialForwardOptions(messages, true);
  const hidden = start();
  assert.deepEqual(hidden, { hideSender: true, hideCaption: false });
  assert.equal(forwardPreview(book, messages, hidden).attribution, 'Senders hidden');
  const visible = forwardChoices(messages, hidden).find(choice => choice.label === 'Show Senders').next;
  assert.equal(forwardPreview(book, messages, visible).attribution, 'Forwarded from 2 people');
  assert.equal(start().hideSender, true);
  assert.equal(initialForwardOptions(messages).hideSender, false);
});

test('restoring a caption only keeps the sender private, even when both started visible', () => {
  const messages = [original];
  const initial = initialForwardOptions(messages);
  const hidden = forwardChoices(messages, initial).find(c => c.label === 'Hide Sender and Caption').next;
  const restore = forwardChoices(messages, hidden);
  assert.deepEqual(restore.find(c => c.label === 'Show Caption Only').next, { hideSender: true, hideCaption: false });
  assert.deepEqual(restore.find(c => c.label === 'Show Sender and Caption').next, initial);
  assert.deepEqual(forwardChoices([{ ...original, image: undefined }], initial).map(c => c.label), ['Hide Sender']);
});

test('a comment waits for each destination, and retry never duplicates a forward or reveals a sender', async () => {
  const events = [];
  const messages = [original];
  const hidden = { hideSender: true, hideCaption: false };
  const deliver = createShareDelivery();
  let offline = true, full = true;
  const chat = {
    async forward(_, peer, options) {
      events.push([peer, 'forward', options.hideSender]);
      if (peer === 'sam' && offline) throw new Error('offline');
    },
    send(peer, text) {
      if (peer === 'me' && full) throw new Error('storage full');
      events.push([peer, text]);
    },
  };
  const share = peer => deliver(chat, messages, peer, hidden, '  take a look  ');
  await assert.rejects(share('sam'), /offline/);
  await assert.rejects(share('me'), /Message forwarded/);
  await assert.rejects(deliver(chat, messages, 'me', initialForwardOptions(messages), 'oops'), /original forwarding options/);
  offline = full = false;
  await Promise.all([share('sam'), share('sam')]);
  await share('sam');
  await deliver(chat, messages, 'me', hidden, '  revised  ');
  assert.deepEqual(events, [
    ['sam', 'forward', true], ['me', 'forward', true], ['sam', 'forward', true],
    ['sam', 'take a look'], ['me', 'revised'],
  ]);
});

test('oversized UTF-8 comments block forwarding, and blank comments produce no extra message', async () => {
  const messages = [original];
  const options = initialForwardOptions(messages);
  const events = [];
  const chat = { forward: async () => events.push('forward'), send: (_, text) => events.push(text) };
  const deliver = createShareDelivery();
  await assert.rejects(deliver(chat, messages, 'me', options, '🐬'.repeat(1001)), /4,000 bytes/);
  assert.deepEqual(events, []);
  await deliver(chat, messages, 'me', options, '   ');
  assert.deepEqual(events, ['forward']);
});

function album(count) {
  return albumIds(Array(count).fill(original.image), randomUUID)
    .map((id, i) => ({ ...original, id, body: i ? '' : original.body }));
}

test('local capabilities gate an entire forward before even the first still is sent', async () => {
  const photos = album(2);
  photos[1].image = { ...photos[1].image, size: 1200, motionSize: 500 };
  const events = [];
  const send = async request => { events.push([request.message.id, request.paired]); };
  const options = initialForwardOptions(photos);
  await assert.rejects(createForwarder('me', randomUUID, send)(photos, 'sam', options), /motion/);
  const forward = createForwarder('me', randomUUID, send, (peer, features) => {
    events.push(peer);
    return peer !== 'bot' && features.motion;
  });
  await assert.rejects(forward(photos, 'bot', options), /motion/);
  const large = [{ ...photos[0], image: { width: 2560, height: 1400, size: 450000 } }];
  await assert.rejects(forward(large, 'legacy', options), /lower quality/);
  await forward(photos, 'sam', options);
  assert.deepEqual(events, ['bot', 'legacy', 'sam', [photos[0].id, undefined], [photos[1].id, true]]);
});

test('a lost album acknowledgement retries only unconfirmed slots and sends references without source content', async () => {
  const sent = [];
  const forward = createForwarder('me', randomUUID, async req => {
    sent.push(req);
    if (sent.length === 2) throw new Error('offline');
  });
  const photos = album(2);
  const options = { hideCaption: true, hideSender: false };
  await assert.rejects(forward(photos, 'me', options), /offline/);
  await forward(photos, 'me', options);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[1], sent[2]);
  assert.deepEqual(sent[0], {
    id: sent[0].id, recipient: 'me', source: 'group:g', message: { sender: 'sam', id: photos[0].id },
    hideCaption: true, hideSender: true, expectedEditedAt: 50,
  });
  const rows = albumRows(photos.map((m, i) => ({ ...m, submissionId: sent[i].id })));
  assert.equal(rows[0].album.length, 2);
  await forward(photos, 'sam', options);
  assert.notEqual(sent[0].id, sent[3].id);
});

test('forwarding preserves separate albums, compacts selected slots and leaves unrelated stills alone', async () => {
  const first = album(6);
  const second = album(3);
  const messages = [first[1], first[4], second[0], second[1], original, { ...original, id: 'single' }];
  const sent = [];
  const forward = createForwarder('me', randomUUID, async req => { sent.push(req); });
  await forward(messages, 'me', initialForwardOptions(messages));
  assert.deepEqual(sent.map(req => req.message.id), messages.map(m => m.id));
  const rows = albumRows(messages.map((m, i) => ({ ...m, submissionId: sent[i].id })));
  assert.deepEqual(rows.map(r => (r.album ?? [r]).map(m => m.id)), [
    [first[1].id, first[4].id], [second[0].id, second[1].id], ['1'], ['single'],
  ]);
  assert.equal(rows[0].body, '');
  assert.match(sent[0].id, /-8a20-/);
  assert.match(sent[1].id, /-8a21-/);
});

test('mixed selection keeps text visible and can retry a text slot while hiding captions', async () => {
  const text = { ...original, sender: 'me', forwardedFrom: undefined, image: undefined, id: 'text', body: 'visible' };
  const messages = [original, text, ...album(2)];
  const options = { hideSender: true, hideCaption: true };
  const preview = forwardPreview(book, messages, options);
  assert.equal(preview.title, 'Forward 4 messages');
  assert.equal(preview.preview, '4 messages · visible');
  assert.equal(preview.attribution, 'Senders hidden');
  assert.equal(forwardPreview(book, messages, initialForwardOptions(messages)).attribution, 'Forwarded from 2 people');
  assert.deepEqual(forwardChoices(messages, options).map(c => c.label), ['Show Senders and Captions', 'Show Captions Only']);
  const sent = [];
  const forward = createForwarder('me', randomUUID, async req => {
    sent.push(req);
    if (sent.length === 2) throw new Error('lost ack');
  });
  await assert.rejects(forward(messages, 'sam', options), /lost ack/);
  await assert.rejects(forward(messages, 'sam', { ...options, hideCaption: false }), /different options/);
  await forward(messages, 'sam', options);
  assert.deepEqual(sent[1], sent[2]);
  assert.deepEqual(sent.map(req => req.hideCaption), [true, false, false, true, true]);
  assert.ok(sent.every(req => req.hideSender));
  assert.match(sent[3].id, /-8a20-/);
  assert.match(sent[4].id, /-8a21-/);
});

test('an incompatible destination never silently strips the sender and allows an explicit anonymous retry', async () => {
  const messages = [original];
  const attempts = [];
  const forward = createForwarder('me', randomUUID, async req => {
    attempts.push(req.hideSender);
    if (!req.hideSender) throw new ForwardRejected();
  });
  await assert.rejects(forward(messages, 'sam', initialForwardOptions(messages)), ForwardRejected);
  assert.deepEqual(attempts, [false]);
  await forward(messages, 'sam', { hideSender: true, hideCaption: false });
  assert.deepEqual(attempts, [false, true]);
});
