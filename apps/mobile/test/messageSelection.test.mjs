import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('./') ? name + '.ts' : name, context);
  },
});
const { createMessageSelection } = await import('../messageSelection.ts');
const { albumIds } = await import('../albums.ts');
hooks.deregister();

const me = { id: 'me', name: 'Me' };
const peer = { id: 'sam', name: 'Sam' };
const incoming = { sender: peer.id, recipient: me.id, id: 'note', body: 'Hello', createdAt: 1, status: 'received' };
const outgoing = { ...incoming, sender: me.id, recipient: peer.id, status: 'sent' };
const chat = { account: me, messages: [incoming, outgoing], forward: assert.fail, deleteMessage: assert.fail };

test('individual photos, whole albums and empty selection use committed items in display order', () => {
  const image = { width: 80, height: 120 };
  const photos = albumIds([image, image, image], randomUUID).map(id => ({ ...incoming, image, id }));
  const pending = { ...outgoing, status: 'queued', id: 'draft' };
  const failed = { ...incoming, status: 'failed', id: 'fail' };
  const { update, getSnapshot: view } = createMessageSelection(me.id, peer.id);
  update({ ...chat, messages: [photos[1], incoming, photos[0], photos[2], pending, failed] }, peer);
  view().start(pending);
  assert.equal(view().active, false);
  view().start({ ...photos[0], album: photos });
  assert.deepEqual(view().messages, [photos[0]]);
  view().startAlbum(photos);
  assert.deepEqual(view().messages, photos);
  view().toggle(photos[1]);
  view().toggle(failed);
  assert.deepEqual(view().messages, [photos[0], photos[2]]);
  view().toggleAlbum(photos);
  assert.deepEqual(view().messages, photos);
  view().toggleAlbum(photos);
  assert.equal(view().active, true);
  assert.equal(view().canForward || view().canDelete, false);
  view().cancel();
  assert.equal(view().active, false);
});

test('offscreen rows survive paging and receipts, but a stale confirmation cannot delete edited or missing messages', async () => {
  const source = [incoming, ...Array.from({ length: 220 }, (_, i) => ({ ...incoming, id: String(i) })), outgoing];
  const history = {
    locate(_, ref) {
      const sequence = source.findIndex(m => m.sender === ref.sender && m.id === ref.id);
      if (sequence >= 0) return { stamp: 1, sequence };
    },
    messageWindow(_, { anchor, after }) {
      const messages = source.slice(anchor.sequence, anchor.sequence + after);
      return { messages, positions: messages.map((_, i) => ({ stamp: 1, sequence: anchor.sequence + i })) };
    },
  };
  const { update, getSnapshot: view } = createMessageSelection(me.id, peer.id);
  const calls = [];
  const page = () => update({ ...chat, messages: [outgoing], history, deleteMessage: m => calls.push(m) }, peer);
  page();
  view().start(outgoing);
  view().toggle(incoming);
  const old = view();
  assert.deepEqual(old.messages, [incoming, outgoing]);
  source[source.length - 1] = { ...outgoing, status: 'read' };
  page();
  assert.equal(view().messages, old.messages);
  source[0] = { ...incoming, editedAt: 2, body: 'New' };
  await old.remove('everyone');
  assert.deepEqual(view().messages, [source.at(-1)]);
  await old.remove('everyone');
  assert.deepEqual(calls, []);
  source.pop();
  page();
  assert.equal(view().messages.length, 0);
  update({ ...chat, account: { id: 'other' } }, peer);
  assert.equal(view().active, false);
});

test('a long selection only reads new picks, and forwarding works without deletion', () => {
  const source = Array.from({ length: 120 }, (_, i) => ({ ...incoming, id: String(i) }));
  let reads = 0;
  const history = {
    locate: (_, ref) => ({ stamp: 1, sequence: Number(ref.id) }),
    messageWindow(_, { anchor, after }) {
      const messages = source.slice(anchor.sequence, anchor.sequence + after);
      reads += messages.length;
      return { messages, positions: messages.map(m => ({ sequence: Number(m.id) })) };
    },
  };
  const { update, getSnapshot: view } = createMessageSelection(me.id, peer.id);
  update({ ...chat, history, deleteMessage: undefined }, peer);
  view().start(source.at(-1));
  for (const m of source.slice(0, -1).reverse()) view().toggle(m);
  assert.deepEqual(view().messages, source);
  assert.equal(view().canDelete, false);
  assert.equal(view().canForward, true);
  for (const m of source) view().toggle(m);
  assert.equal(reads, source.length);
});

test('group scope is never escalated, including after losing creator permissions', async () => {
  const group = { id: 'group:a', group: { creator: me.id } };
  const messages = [incoming, outgoing].map(m => ({ ...m, recipient: group.id }));
  const calls = [];
  const book = { ...chat, messages, deleteMessage: (m, scope) => calls.push([m.sender, scope]) };
  const { update, getSnapshot: view } = createMessageSelection(me.id, group.id);
  update(book, group);
  view().start(messages[0]);
  view().toggle(messages[1]);
  view().toggle(incoming);
  const old = view();
  assert.deepEqual(old.deleteChoices.map(c => c.scope), ['everyone']);
  update(book, { ...group, group: { creator: peer.id } });
  assert.deepEqual(view().deleteChoices.map(c => c.scope), ['me']);
  await old.remove('everyone');
  assert.deepEqual(calls, []);
  await view().remove('me');
  assert.deepEqual(calls, [['sam', 'me'], ['me', 'me']]);
  assert.equal(view().active, false);
});

test('pending deletion blocks reentry and cancellation, retry skips successful items', async () => {
  const calls = [];
  const { update, getSnapshot: view } = createMessageSelection(me.id, peer.id);
  update({ ...chat, async deleteMessage(m) {
    calls.push(m.sender);
    if (calls.length === 2) throw new Error('Offline');
  } }, peer);
  view().start(outgoing);
  view().toggle(incoming);
  const pending = view().remove('me');
  assert.equal(view().busy, true);
  view().cancel();
  view().toggle(incoming);
  await view().remove('everyone');
  await pending;
  assert.deepEqual(view().messages, [outgoing]);
  assert.ok(view().error);
  await view().remove('me');
  assert.deepEqual(calls, ['sam', 'me', 'me']);
  assert.equal(view().active, false);
});

test('a saved note cannot be deleted for everyone or through a stale confirmation after switching chats', async () => {
  const saved = { ...me, saved: true };
  const messages = [{ ...outgoing, recipient: me.id }];
  const calls = [];
  const { update, getSnapshot: view } = createMessageSelection(me.id, me.id);
  update({ ...chat, messages, deleteMessage: (_, scope) => calls.push(scope) }, saved);
  view().start(messages[0]);
  const confirmation = view();
  assert.deepEqual(confirmation.deleteChoices.map(c => c.scope), ['me']);
  await confirmation.remove('everyone');
  update(chat, peer);
  await confirmation.remove('me');
  assert.deepEqual(calls, []);
  assert.equal(view().active, false);
});
