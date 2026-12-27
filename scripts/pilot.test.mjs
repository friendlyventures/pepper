import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, renameSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli, pilot, until } from './pilot.mjs';

async function request(node, path, token, data, expected = 200) {
  const result = await fetch(node.url + '/v1/' + path, {
    method: data ? 'POST' : 'GET',
    body: data && JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(result.status, expected, path);
  return result.json();
}

function device(node, label) {
  const token = node.fixture(label);
  return {
    token,
    sync: (cursor = 0, expected) => request(node, 'sync?after=' + cursor, token, null, expected),
    send: (body, expected) => request(node, 'messages', token, body, expected),
    react: (peer, target, emoji, expected) =>
      request(node, 'activity', token, { peer, reaction: { ...target, emoji } }, expected),
  };
}

async function kill(child) {
  const closed = once(child, 'exit');
  child.kill('SIGKILL');
  await closed;
}

async function history(client) {
  let page = await client.sync();
  const messages = [...page.messages];
  while (page.more) {
    page = await client.sync(page.cursor);
    messages.push(...page.messages);
  }
  return { messages, cursor: page.cursor, unread: page.unreadCount };
}

test('a live location keeps one pin and stops across a recipient outage', async t => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      return next(name.startsWith('./') ? name + '.ts' : name, context);
    },
  });
  const { encodeLocation, isLiveLocation, messageLocation } =
    await import('../apps/mobile/location.ts').finally(() => hooks.deregister());
  const demo = await pilot(Number(process.env.TEST_PORT || 18940));
  t.after(() => demo.stop());
  const { shayne, alex } = demo;
  const phone = device(shayne, 'phone');
  const laptop = device(shayne, 'laptop');
  const recipient = device(alex, 'tablet');
  demo.relay();
  await shayne.start();
  const remote = await alex.start();

  const pin = { latitude: 51.5, longitude: -0.125, accuracy: 12, timestamp: Date.now() - 10_000 };
  const { message } = await phone.send({
    peer: alex.id, submissionId: crypto.randomUUID(), body: encodeLocation(pin),
  });
  const edit = (fix, expectedEditedAt, expected) => request(shayne, 'messages/edit', phone.token, {
    id: message.id, body: encodeLocation(fix), expectedEditedAt,
  }, expected);
  async function observe(client, cursor, fix) {
    let page;
    const body = encodeLocation(fix);
    await until(async () => {
      page = await client.sync(cursor);
      return page.messages.some(m => m.id === message.id && m.body === body);
    });
    const value = messageLocation(page.messages.find(m => m.id === message.id));
    assert.deepEqual(value, fix);
    assert.equal(isLiveLocation(value), !!fix.expiresAt && !fix.stoppedAt);
    return page.cursor;
  }

  const localPin = await observe(laptop, 0, pin);
  const remotePin = await observe(recipient, 0, pin);
  const live = { ...pin, expiresAt: pin.timestamp + 15 * 60_000 };
  const { message: started } = await edit(live, 0);
  const localLive = await observe(laptop, localPin, live);
  const remoteLive = await observe(recipient, remotePin, live);

  // An anonymous forward has no attribution flag for clients to detect.
  // Its actual message body must contain only the current point.
  await request(alex, 'forward', recipient.token, {
    source: shayne.id, message: { sender: shayne.id, id: message.id },
    recipient: alex.id, id: crypto.randomUUID(), expectedEditedAt: started.editedAt,
    hideSender: true, hideCaption: false,
  });
  const saved = (await history(recipient)).messages.find(m => m.sender === alex.id);
  assert.equal(saved.recipient, alex.id);
  assert.equal(saved.body, encodeLocation(pin));

  await kill(remote);
  const moved = { ...live, latitude: 51.501, timestamp: Date.now() };
  const { message: latest } = await edit(moved, started.editedAt);
  const stopped = { ...moved, stoppedAt: Date.now() };
  await edit(stopped, latest.editedAt);
  // A delayed update must not re-enable sharing after the stop has committed.
  await edit({ ...moved, latitude: 51.502 }, latest.editedAt, 409);
  await observe(laptop, localLive, stopped);
  await alex.start();
  await observe(recipient, remoteLive, stopped);
  for (const client of [phone, laptop, recipient]) {
    const { messages } = await history(client);
    assert.equal(messages.length, client === recipient ? 2 : 1);
    assert.deepEqual(messageLocation(messages.find(m => m.id === message.id)), stopped);
    if (client === recipient) assert.equal(messages.find(m => m.id === saved.id).body, saved.body);
  }
});

test('a restored recipient recovers acknowledged DMs and a photo before the next live reply', async t => {
  const demo = await pilot(Number(process.env.TEST_PORT || 18940));
  t.after(() => demo.stop());
  const { shayne, alex } = demo;
  const sender = device(shayne, 'phone');
  const recipient = device(alex, 'tablet');
  // A cold backup includes the same identity, contact and device, but no messages.
  const backup = alex.data + '-backup';
  cpSync(alex.data, backup, { recursive: true });
  demo.relay();
  const first = await shayne.start();
  const second = await alex.start();

  // Cross a sync page boundary, including media stored separately from the event.
  const originals = [];
  for (let i = 1; i <= 104; i++) {
    const { message } = await sender.send({ peer: alex.id, submissionId: crypto.randomUUID(), body: 'DM ' + i });
    originals.push(message.id);
  }
  const image = {
    width: 1, height: 1,
    jpeg: '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVL//2Q==',
  };
  const { message: photo } = await request(shayne, 'messages/image', sender.token, {
    peer: alex.id, submissionId: crypto.randomUUID(), body: 'Photo', image,
  });
  originals.push(photo.id);
  await until(async () => (await history(sender)).messages.every(m => m.status === 'delivered'));
  await request(shayne, 'messages/edit', sender.token, {
    id: photo.id, body: 'Edited caption', expectedEditedAt: 0,
  });
  await until(async () => (await history(recipient)).messages.at(-1)?.body === 'Edited caption');
  const before = await history(recipient);
  assert.deepEqual(before.messages.map(m => m.id), originals);
  const markRead = ids => request(alex, 'activity', recipient.token, {
    peer: shayne.id, receipts: ids.map(id => ({ id, read: true })),
  });
  await markRead(originals.slice(0, 100));
  await markRead(originals.slice(100));
  await until(async () => (await history(sender)).messages.every(m => m.status === 'read'));

  await Promise.all([kill(first), kill(second)]);
  renameSync(alex.data, alex.data + '-discarded');
  renameSync(backup, alex.data);
  await shayne.start();
  const replyTo = { sender: shayne.id, id: photo.id };
  const { message: live } = await sender.send({
    peer: alex.id, submissionId: crypto.randomUUID(), body: 'One more', replyTo,
  });
  await alex.start();
  await until(async () => (await history(sender)).messages.some(m => m.id === live.id && m.status === 'delivered'));
  // A still-paired device has a cursor from the discarded timeline. Even
  // when replay has caught up to that number, the device must see the repair.
  const rewind = await recipient.sync(before.cursor);
  assert.equal(rewind.rewindFrom, before.cursor);
  assert.equal(rewind.cursor, 0);
  assert.equal(rewind.more, true);
  assert.deepEqual(rewind.messages, []);
  const restored = await history(recipient);
  assert.deepEqual(restored.messages.slice(0, -1), before.messages);
  assert.equal(restored.messages.at(-1).id, live.id);
  assert.deepEqual(restored.messages.at(-1).replyTo, replyTo);
  assert.equal((await request(alex, 'image', recipient.token, replyTo)).jpeg, image.jpeg);
  assert.equal(restored.unread, 1);
  await markRead([live.id]);
  assert.equal((await recipient.sync()).unreadCount, 0);
});

test('a queued message survives process loss and both independent archives recover', async t => {
  const demo = await pilot(Number(process.env.TEST_PORT || 18940));
  t.after(() => demo.stop());
  const { shayne, alex } = demo;
  const phone = device(shayne, 'phone');
  const laptop = device(shayne, 'laptop');
  const browser = device(alex, 'browser');
  const replacement = device(alex, 'new device');
  demo.relay();
  const first = await shayne.start();
  await request(shayne, 'sync', null, null, 401);
  await request(shayne, 'sync', browser.token, null, 401);
  const draft = { peer: alex.id, body: 'Dinner at seven? 🍽️', submissionId: crypto.randomUUID() };
  const original = (await phone.send(draft)).message;
  assert.equal(original.status, 'saved');
  const page = await phone.sync();
  assert.equal(page.account.id, shayne.id);
  assert.equal(page.messages.length, 1);
  await kill(first);
  const restarted = await shayne.start();
  assert.deepEqual((await phone.send(draft)).message, original);
  await phone.send({ ...draft, body: 'changed' }, 409);
  const other = await alex.start();
  await until(async () => (await phone.sync(page.cursor)).messages[0]?.status === 'delivered');
  const inbox = (await browser.sync()).messages;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].id, original.id);
  assert.equal(inbox[0].body, draft.body);
  assert.equal(inbox[0].status, 'received');
  for (const read of [false, true]) {
    await request(alex, 'activity', browser.token, { peer: shayne.id, receipts: [{ id: original.id, read }] });
    await until(async () => (await phone.sync()).messages[0]?.status === (read ? 'read' : 'delivered'));
  }
  await browser.send({ peer: shayne.id, body: 'See you then!', submissionId: crypto.randomUUID() });
  await until(async () => (await browser.sync()).messages.some(m => m.status === 'delivered'));
  await kill(restarted);
  assert.deepEqual((await replacement.sync()).messages.map(m => m.body), [draft.body, 'See you then!']);
  await kill(other);
  await shayne.start();
  const statuses = (await laptop.sync()).messages.map(m => m.status);
  assert.deepEqual(statuses, ['read', 'received']);
  const id = cli('devices', '--data', shayne.data).split('\n')
    .find(row => row.endsWith('\tphone')).split('\t')[0];
  cli('revoke', '--data', shayne.data, '--id', id);
  await phone.sync(0, 401);
  assert.equal((await laptop.sync()).messages.length, 2);
});

test('reactions and quoted replies converge after both nodes restart', async t => {
  const demo = await pilot(Number(process.env.TEST_PORT || 18940));
  t.after(() => demo.stop());
  const { shayne, alex } = demo;
  const phone = device(shayne, 'phone');
  const tablet = device(alex, 'tablet');
  // A trusted contact who isn't a participant in this conversation.
  const casey = cli('init', '--data', join(shayne.data, '..', 'casey'), '--name', 'Casey');
  cli('peer', '--data', shayne.data, '--name', 'Casey', '--id', casey);
  demo.relay();
  const first = await shayne.start();
  const second = await alex.start();
  const { message } = await phone.send({ peer: alex.id, body: 'Coffee?', submissionId: crypto.randomUUID() });
  const target = { sender: shayne.id, id: message.id };
  await until(async () => (await phone.sync()).messages[0]?.status === 'delivered');
  await phone.react(casey, target, '👍', 400);
  await phone.send({ peer: casey, body: 'Wrong chat', replyTo: target, submissionId: crypto.randomUUID() }, 400);

  const inbox = await tablet.sync();
  await Promise.all([phone.react(alex.id, target, '❤️'), tablet.react(shayne.id, target, '❤️')]);
  for (const client of [phone, tablet]) {
    await until(async () => (await client.sync()).messages[0]?.reactions?.theirs === '❤️');
  }
  const updated = await tablet.sync(inbox.cursor);
  assert.deepEqual(updated.messages, [{ ...inbox.messages[0], reactions: { mine: '❤️', theirs: '❤️' } }]);
  assert.equal(updated.unreadCount, 1);
  await tablet.react(shayne.id, target, '😂');
  await until(async () => (await phone.sync()).messages[0]?.reactions?.theirs === '😂');
  const before = await phone.sync();
  assert.equal(before.unreadCount, 0);

  // Queue a removal and a reaction on a reply the other node hasn't stored yet.
  await kill(first);
  await tablet.react(shayne.id, target, null);
  const { message: reply } = await tablet.send({
    peer: shayne.id, body: 'At noon!', replyTo: target, submissionId: crypto.randomUUID(),
  });
  await tablet.react(shayne.id, { sender: alex.id, id: reply.id }, '🔥');
  await kill(second);
  await shayne.start();
  await alex.start();
  await until(async () => {
    const { messages } = await phone.sync(before.cursor);
    return messages.some(m => m.id === target.id && !m.reactions?.theirs)
      && messages.some(m => m.id === reply.id && m.reactions?.theirs === '🔥');
  });
  const after = await phone.sync(before.cursor);
  assert.equal(after.unreadCount, 1);
  assert.equal(after.messages.length, 2);
  assert.deepEqual(after.messages.find(m => m.id === target.id), {
    ...before.messages[0], reactions: { mine: '❤️' },
  });
  assert.deepEqual(after.messages.find(m => m.id === reply.id).replyTo, target);
});
