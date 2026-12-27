import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { pilot, until } from './pilot.mjs';

const image = {
  width: 1, height: 1,
  jpeg: '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVL//2Q==',
};

function device(node) {
  const token = node.fixture('groups test');
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

  async function request(body, expected = 200, path = body ? '/v1/groups' : '/v1/sync') {
    const res = await fetch(node.url + path, {
      method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    const result = await res.json();
    const label = `${node.name} ${body?.action ?? path}: ${res.status} ${result.error ?? ''}`;
    assert.equal(res.status, expected, label);
    return result;
  }

  const sync = (after = 0) => request({ action: 'sync', after });
  async function waitFor(check) {
    let page;
    await until(async () => {
      page = await sync();
      return check(page);
    });
    return page;
  }

  return {
    id: node.id, start: node.start, request, sync, waitFor,
    async respond(group, accept) {
      const page = await waitFor(p => p.invitations.some(i => i.id === group));
      assert.ok(!page.groups.some(g => g.id === group));
      assert.ok(!page.messages.some(m => m.recipient === group));
      await request({ action: 'respond', group, accept });
    },
    waitForMembers: (group, count) =>
      waitFor(p => p.groups.some(g => g.id === group && g.group.members.length === count)),
  };
}

async function start(t, { pairJo = false, ...options } = {}) {
  const demo = await pilot(Number(process.env.GROUP_TEST_PORT || 18950), { third: true, ...options });
  t.after(() => demo.stop());
  const [owner, alex, jo] = [demo.shayne, demo.alex, demo.jo].map(device);
  const second = pairJo ? device(demo.jo) : undefined;
  demo.relay();
  const children = await Promise.all([owner.start(), alex.start(), jo.start()]);
  assert.equal((await owner.request()).canGroups, true);
  return { owner, alex, jo, children, second };
}

async function stop(child) {
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

test('group members can request a connection, but only approval enables direct messages', async t => {
  const { owner, alex, jo, second } = await start(t, { pairJo: true });
  const contacts = (device, body, status = 200) => device.request(body, status, '/v1/contacts');
  const message = () => ({ peer: jo.id, submissionId: crypto.randomUUID(), body: 'Private hello' });
  const { id: group } = await owner.request({ action: 'create', title: 'Film club', members: [alex.id, jo.id] });
  await alex.respond(group, true);
  const connect = { action: 'requestGroup', group, peer: jo.id };
  await contacts(alex, connect, 400);
  await jo.respond(group, true);
  await Promise.all([alex, jo].map(client => client.waitForMembers(group, 3)));
  assert.equal((await alex.request()).canRequestGroupContacts, true);
  await contacts(alex, connect);
  await contacts(alex, connect); // response lost, same action retried
  await until(async () => (await second.request()).incoming?.some(p => p.id === alex.id));
  const pending = await jo.request();
  assert.equal(pending.incoming.length, 1);
  assert.equal(pending.incoming[0].viaGroup, group);
  assert.equal((await alex.request()).outgoing.length, 1);
  await alex.request(message(), 403, '/v1/messages');
  await contacts(second, { action: 'approve', peer: alex.id });
  await until(async () => (await alex.request()).contacts.some(p => p.id === jo.id));
  assert.ok((await jo.request()).contacts.some(p => p.id === alex.id));
  assert.equal((await jo.request()).incoming?.length ?? 0, 0);
  assert.equal((await alex.request()).outgoing?.length ?? 0, 0);
  const sent = await alex.request(message(), 200, '/v1/messages');
  await until(async () => (await jo.request()).messages.some(m => m.id === sent.message.id));
  assert.equal((await owner.request()).messages.length, 0);
});

test('only accepted members see group history and membership changes revoke access', async t => {
  const { owner, alex, jo } = await start(t);
  await owner.request({ action: 'create', members: [] }, 400);
  await alex.request({ action: 'create', members: [jo.id] }, 403);
  const { id: group, name } = await owner.request({ action: 'create', members: [], title: 'Notes' });
  assert.equal(name, 'Notes');
  const draft = { action: 'send', group, body: 'Before joining', image, submissionId: crypto.randomUUID() };
  const { message } = await owner.request(draft);
  const photo = { action: 'image', group, sender: owner.id, id: message.id };
  await owner.request({ action: 'add', group, members: [alex.id, jo.id] });
  await jo.respond(group, false);
  await jo.request(photo, 400);
  await alex.respond(group, true);
  await owner.waitFor(p => p.groups.some(g =>
    g.id === group && g.group.members.length === 2 && !g.group.pending?.length));
  const joined = await alex.waitFor(p => p.messages.some(m => m.id === message.id));
  assert.equal(joined.unreadByPeer[group] ?? 0, 0);
  assert.equal((await alex.request(photo)).jpeg, image.jpeg);
  await alex.request({ action: 'add', group, members: [jo.id] }, 400);
  await alex.request({ action: 'rename', group, title: 'Trip' });
  await owner.waitFor(p => p.groups.some(g => g.id === group && g.name === 'Trip'));

  await owner.request({ action: 'remove', group, member: alex.id });
  await alex.waitFor(p => !p.groups.some(g => g.id === group));
  await alex.request({ action: 'send', group, body: 'Removed', submissionId: crypto.randomUUID() }, 400);
  await alex.request(photo, 400);
  await owner.waitForMembers(group, 1);
  const { message: later } = await owner.request({
    action: 'send', group, body: 'After removal', submissionId: crypto.randomUUID(),
  });
  for (const guest of [alex, jo]) {
    const page = await guest.sync();
    assert.ok(!page.messages.some(m => m.recipient === group));
    assert.ok(!page.invitations.some(i => i.id === group));
  }

  // A client discards the removed group's rows but retains its sync cursor.
  // On rejoining it needs *both* prior periods of history, without alerts.
  await owner.request({ action: 'add', group, members: [alex.id] });
  await alex.respond(group, true);
  await alex.waitFor(p => p.messages.some(m => m.id === later.id));
  const replay = await alex.sync(joined.cursor);
  assert.deepEqual(replay.messages.map(m => m.id), [message.id, later.id]);
  assert.equal(replay.unreadByPeer[group] ?? 0, 0);
});

async function joinedGroup(t) {
  const demo = await start(t);
  const { owner, alex, jo } = demo;
  const { id: group, name } = await owner.request({ action: 'create', members: [alex.id, jo.id] });
  assert.ok(name.trim());
  await Promise.all([alex.respond(group, true), jo.respond(group, true)]);
  await Promise.all([owner, alex, jo].map(d => d.waitForMembers(group, 3)));
  return { ...demo, group };
}

test('a group photo can travel via Saved Messages to a contact without leaking the source chat', async t => {
  const { owner, alex, jo, group } = await joinedGroup(t);
  const { message } = await alex.request({
    action: 'send', group, body: 'Lake', image, submissionId: crypto.randomUUID(),
  });
  await owner.waitFor(p => p.messages.some(m => m.id === message.id));
  const save = {
    source: group, message: { sender: alex.id, id: message.id }, recipient: owner.id,
    id: crypto.randomUUID(), expectedEditedAt: 0, hideSender: false, hideCaption: false,
  };
  const forward = (body, expected = 200) => owner.request(body, expected, '/v1/forward');
  await forward(save);
  await forward(save);
  const saved = await owner.request();
  assert.equal(saved.canForward, true);
  assert.equal(saved.messages.length, 1);
  const [note] = saved.messages;
  assert.equal(note.forwardedFrom, 'Alex');
  assert.equal(note.recipient, owner.id);
  const share = { ...save, id: crypto.randomUUID(), source: owner.id,
    message: { sender: owner.id, id: note.id }, recipient: jo.id };
  await forward({ ...share, hideCaption: true }, 400);
  await forward(share);
  await forward({ ...share, id: crypto.randomUUID(), hideSender: true, hideCaption: true });
  let copies;
  await until(async () => {
    copies = (await jo.request()).messages;
    return copies.length >= 2;
  });
  assert.equal(copies.length, 2);
  const credited = copies.find(m => m.forwardedFrom);
  assert.equal(credited.forwardedFrom, 'Alex');
  assert.equal(credited.body, 'Lake');
  const stripped = copies.find(m => !('forwardedFrom' in m));
  assert.equal(stripped.body, '');
  for (const copy of copies) {
    assert.equal(copy.sender, owner.id);
    assert.equal(copy.recipient, jo.id);
    for (const value of [alex.id, group, message.id, note.id]) assert.ok(!JSON.stringify(copy).includes(value));
    const bytes = await jo.request({ sender: owner.id, id: copy.id }, 200, '/v1/image');
    assert.equal(bytes.jpeg, image.jpeg);
  }
  await forward({ ...share, id: crypto.randomUUID(), recipient: group });
  const page = await alex.waitFor(p => p.messages.some(m => m.sender === owner.id));
  assert.equal(page.messages.find(m => m.sender === owner.id).forwardedFrom, 'Alex');
});

test('members chat without the creator and a restarted peer supplies the offline author’s photo', async t => {
  const { owner, alex, jo, children, group } = await joinedGroup(t);
  await stop(children[0]);

  const draft = { action: 'send', group, body: 'At the lake', image, submissionId: crypto.randomUUID() };
  const { message } = await alex.request(draft);
  assert.equal((await alex.request(draft)).message.id, message.id);
  await alex.request({ ...draft, body: 'Conflicting retry' }, 409);
  const incoming = await jo.waitFor(p => p.messages.some(m => m.id === message.id));
  assert.equal(incoming.messages.length, 1);
  const [received] = incoming.messages;
  assert.equal(received.sender, alex.id);
  assert.equal(received.recipient, group);
  assert.equal(received.status, 'received');
  assert.deepEqual(received.image, { width: 1, height: 1 });
  assert.equal(incoming.unreadByPeer[group], 1);
  await jo.request({ action: 'read', group, ids: [received.id] });
  assert.equal((await jo.sync()).unreadByPeer[group] ?? 0, 0);
  const replyTo = { sender: alex.id, id: received.id };
  const { message: reply } = await jo.request({
    action: 'send', group, body: 'Beautiful!', submissionId: crypto.randomUUID(), replyTo,
  });
  await alex.waitFor(p => p.messages.some(m => m.id === reply.id));
  await Promise.all([stop(children[1]), stop(children[2])]);

  // Only Jo can supply this data. She must retain the original author and
  // attachment through a process restart without introducing a DM contact.
  await Promise.all([jo.start(), owner.start()]);
  const recovered = await owner.waitFor(p => p.messages.length >= 2);
  assert.equal(recovered.messages.length, 2);
  assert.equal(recovered.messages.find(m => m.id === message.id).sender, alex.id);
  assert.deepEqual(recovered.messages.find(m => m.id === reply.id).replyTo, replyTo);
  assert.equal((await owner.request({ action: 'image', group, ...replyTo })).jpeg, image.jpeg);
  assert.deepEqual((await owner.sync(recovered.cursor)).messages, []);
  const direct = await jo.request();
  assert.deepEqual(direct.contacts.map(p => p.id), [owner.id]);
  assert.deepEqual(direct.messages, []);
  await jo.request({ action: 'leave', group });
  await owner.waitForMembers(group, 2);
});

test('typing stays in the group and receipts require every original recipient', async t => {
  const { owner, alex, jo, group, children } = await joinedGroup(t);
  await alex.request({ action: 'typing', group, active: true });
  await jo.waitFor(p => p.typing.includes(group));
  assert.deepEqual((await jo.request()).typing, []);
  await alex.request({ action: 'typing', group, active: false });
  await jo.waitFor(p => !p.typing.includes(group));

  await stop(children[0]);
  const { message } = await alex.request({
    action: 'send', group, body: 'Who is here?', submissionId: crypto.randomUUID(),
  });
  const ids = [message.id];
  await jo.waitFor(p => p.messages.some(m => m.id === message.id));
  const sent = await alex.sync();
  assert.equal(sent.messages[0].status, 'sent');

  // The owner's node comes online, but no device syncs or sends receipts.
  await owner.start();
  await alex.waitFor(p => p.messages[0]?.status === 'delivered');
  const delivered = await alex.sync(sent.cursor);
  assert.equal(delivered.messages[0].id, message.id);
  assert.equal(delivered.messages[0].status, 'delivered');
  assert.equal((await owner.sync()).unreadByPeer[group], 1);
  await jo.request({ action: 'read', group, ids });
  await owner.request({ action: 'delivered', group, ids });
  assert.equal((await alex.sync()).messages[0].status, 'delivered');
  await owner.request({ action: 'read', group, ids });
  await alex.waitFor(p => p.messages[0]?.status === 'read');
  const read = await alex.sync(delivered.cursor);
  assert.equal(read.messages[0].id, message.id);
  assert.equal(read.messages[0].status, 'read');
});

// Two distinct 48px grayscale PNGs with alpha.
const alexPhoto = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAQAAAD9CzEMAAAALklEQVR4nO3NMQ0AAAgDsAlDJoKngoOkqYBm9lYEAoFAIBAIBAKBQCAQCASfggLrv1BqHhFw/gAAAABJRU5ErkJggg==';
const joPhoto = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAQAAAD9CzEMAAAALklEQVR4nO3NMQ0AAAgDsPm/EYDUqeAgaSqg2bkVgUAgEAgEAoFAIBAIBALBp6Dtg9SXaaRc/gAAAABJRU5ErkJggg==';
const edit = (d, fields) => d.request(fields, 200, '/v1/profile');
const photo = (d, id, status = 200) => d.request({ id }, status, '/v1/photo');

async function hidden(viewer, id) {
  const { photos, bios } = await viewer.request();
  assert.equal(photos[id], undefined);
  assert.equal(bios?.[id], undefined);
  await photo(viewer, id, 403);
}

async function visible(viewer, id, expectedPhoto, bio) {
  await until(async () => {
    const { photos, bios } = await viewer.request();
    if (!photos[id] || bios[id] !== bio) return false;
    const portrait = await photo(viewer, id);
    return portrait.version === photos[id] && portrait.photo === expectedPhoto;
  });
}

// With PEPPER_PREVIOUS_BIN pointing to 0.65.0 the entire group, its
// profiles and both device sessions predate group profile support.
const previous = process.env.PEPPER_PREVIOUS_BIN;
test('group profiles backfill on restart without a new message, reupload or contact', async t => {
  const { owner, alex, jo, children, second } = await start(t, { initialBinary: previous, pairJo: true });
  await edit(alex, { photo: alexPhoto });
  await edit(jo, { photo: joPhoto });
  await until(async () => {
    const { photos } = await owner.request();
    return photos[alex.id] && photos[jo.id];
  });
  const { id: group } = await owner.request({ action: 'create', members: [alex.id, jo.id] });
  await alex.respond(group, true);
  await alex.waitForMembers(group, 2);
  await jo.respond(group, true);
  await Promise.all([owner, alex, jo].map(d => d.waitForMembers(group, 3)));
  if (previous) {
    await hidden(alex, jo.id);
    await hidden(second, alex.id);
  }
  // Even if the creator hasn't upgraded, joined members sync directly.
  await Promise.all(children.slice(1).map(stop));
  await Promise.all([alex, jo].map(d => d.start({ upgrade: true })));
  assert.deepEqual((await second.request()).bios, {});
  await Promise.all([visible(alex, jo.id, joPhoto), visible(jo, alex.id, alexPhoto), visible(second, alex.id, alexPhoto)]);
  for (const viewer of [alex, jo, second]) {
    const page = await viewer.request();
    assert.deepEqual(page.contacts.map(p => p.id), [owner.id]);
    assert.deepEqual(page.messages, []);
    assert.deepEqual((await viewer.sync()).messages, []);
  }
  await jo.request({ action: 'create', members: [alex.id] }, 403);
});

test('group profiles follow joined membership, edits, offline catch-up and removal', async t => {
  const { owner, alex, jo, children, second } = await start(t, { irohDevices: true, pairJo: true });
  await edit(alex, { photo: alexPhoto });
  await edit(alex, { bio: 'On the road' });
  await edit(jo, { photo: joPhoto });
  await edit(jo, { bio: 'Off the grid' });
  await visible(second, jo.id, joPhoto, 'Off the grid');
  await visible(owner, alex.id, alexPhoto, 'On the road');
  const invite = async () => {
    const { id } = await owner.request({ action: 'create', members: [alex.id, jo.id] });
    await alex.respond(id, true);
    await owner.waitForMembers(id, 2);
    await jo.waitFor(p => p.invitations.some(i => i.id === id));
    return id;
  };
  const first = await invite();
  await hidden(jo, alex.id);
  await hidden(alex, jo.id);
  await jo.respond(first, true);
  await visible(second, alex.id, alexPhoto, 'On the road');
  await stop(children[2]);
  await edit(alex, { name: 'Alex North' });
  await edit(alex, { bio: 'Lakeside' });
  await edit(alex, { photo: joPhoto });
  await jo.start();
  await jo.waitFor(p => p.groups.some(g => g.group.members.some(m => m.id === alex.id && m.name === 'Alex North')));
  await visible(jo, alex.id, joPhoto, 'Lakeside');
  await visible(second, alex.id, joPhoto, 'Lakeside');
  const { wakeRevision } = await second.request();
  await edit(alex, { photo: null });
  await edit(alex, { bio: '' });
  await visible(second, alex.id, null);
  assert.ok((await second.request()).wakeRevision > wakeRevision, 'profile removal should wake paired devices');
  await edit(alex, { photo: alexPhoto });
  await edit(alex, { bio: 'Back home' });
  await visible(jo, alex.id, alexPhoto, 'Back home');

  const other = await invite();
  await jo.respond(other, true);
  await Promise.all([owner, alex, jo].map(d => d.waitForMembers(other, 3)));
  async function remove(group) {
    await owner.request({ action: 'remove', group, member: jo.id });
    await jo.waitFor(p => !p.groups.some(g => g.id === group));
    await alex.waitForMembers(group, 2);
  }
  await remove(first);
  await visible(second, alex.id, alexPhoto, 'Back home');
  await remove(other);
  await hidden(jo, alex.id);
  await hidden(second, alex.id);
  await hidden(alex, jo.id);
  await visible(owner, alex.id, alexPhoto, 'Back home');
  assert.deepEqual((await jo.request()).messages, []);
});

test('group profiles survive binary rollback with sessions, history and revoked grants intact', {
  skip: !previous && 'set PEPPER_PREVIOUS_BIN to the 0.65.0 executable',
}, async t => {
  const { owner, alex, jo, children } = await start(t, { initialBinary: previous });
  let running = children;
  async function restart(upgrade) {
    await Promise.all(running.map(stop));
    running = await Promise.all([owner, alex, jo].map(d => d.start({ upgrade })));
    await Promise.all([owner, alex, jo].map(d => d.request()));
  }
  await restart(true);
  const { id: group } = await owner.request({ action: 'create', members: [alex.id, jo.id] });
  await Promise.all([alex.respond(group, true), jo.respond(group, true)]);
  await Promise.all([owner, alex, jo].map(d => d.waitForMembers(group, 3)));
  await edit(alex, { photo: alexPhoto });
  await edit(alex, { bio: 'At home' });
  await visible(jo, alex.id, alexPhoto, 'At home');
  const send = { action: 'send', group, body: 'While upgraded', submissionId: crypto.randomUUID() };
  const { message } = await alex.request(send);
  await jo.waitFor(p => p.messages.some(m => m.id === message.id));
  await owner.request({ action: 'remove', group, member: jo.id });
  await jo.waitFor(p => !p.groups.some(g => g.id === group));
  await alex.waitForMembers(group, 2);
  await owner.waitFor(p => p.messages.some(m => m.id === message.id));
  let duringRollback;
  for (const upgrade of [false, true]) {
    await restart(upgrade);
    for (const viewer of [owner, alex]) {
      const page = await viewer.sync();
      assert.equal(page.messages.find(m => m.id === message.id)?.body, send.body);
      if (duringRollback) assert.ok(page.messages.some(m => m.id === duringRollback.id));
      assert.equal(page.groups.find(g => g.id === group).group.members.length, 2);
    }
    assert.deepEqual((await jo.sync()).groups, []);
    await jo.request({ ...send, submissionId: crypto.randomUUID() }, 400);
    await hidden(jo, alex.id);
    if (!upgrade) {
      const result = await alex.request({ ...send, body: 'During rollback', submissionId: crypto.randomUUID() });
      duringRollback = result.message;
      await owner.waitFor(p => p.messages.some(m => m.id === duringRollback.id));
    }
  }
  await visible(owner, alex.id, alexPhoto, 'At home');
});
