import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import sharp from 'sharp';
import { clip, motionPhotoFixture, still } from '../apps/mobile/test/motionPhotoFixture.mjs';
import { pilot, until } from './pilot.mjs';

const chunk = 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function device(home) {
  const token = home.fixture('media test');
  async function request(path, body, expected = 200) {
    const response = await fetch(home.url + '/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    assert.equal(response.status, expected,
      `${home.name} ${body?.largeFile?.action ?? body?.action ?? path}: ${response.status} ${result.error ?? ''}`);
    return result;
  }
  return {
    id: home.id, request,
    images: (body, status) => request('messages/image', body, status),
    transfer: (largeFile, status) => request('messages/image', { largeFile }, status),
    groups: (body, status) => request('groups', body, status),
    sync: group => group ? request('groups', { action: 'sync', after: 0 }) : request('sync'),
  };
}

async function start(t, initialBinary, third = false) {
  const demo = await pilot(Number(process.env.MEDIA_TEST_PORT || 18960), { initialBinary, third });
  t.after(() => demo.stop());
  const sender = device(demo.shayne);
  const second = device(demo.shayne);
  const recipient = device(demo.alex);
  const late = third ? device(demo.jo) : undefined;
  demo.relay();
  if (third) await demo.jo.start();
  const [home, receiver] = await Promise.all([demo.shayne.start({ upgrade: true }), demo.alex.start()]);
  assert.equal((await sender.sync()).canSendExtendedMedia, true);
  async function restartRecipient() {
    const exited = once(receiver, 'exit');
    receiver.kill('SIGKILL');
    await exited;
    await demo.alex.start();
  }
  async function restartSender() {
    const exited = once(home, 'exit');
    home.kill('SIGKILL');
    await exited;
    await demo.shayne.start({ upgrade: true });
  }
  return { sender, second, recipient, restartSender, restartRecipient, late };
}

async function join(owner, member) {
  const { id: group } = await owner.groups({ action: 'create', members: [member.id] });
  await until(async () => (await member.sync(group)).invitations.some(i => i.id === group));
  await member.groups({ action: 'respond', group, accept: true });
  for (const participant of [owner, member]) {
    await until(async () => (await participant.sync(group)).groups.some(g =>
      g.id === group && g.group.members.length === 2));
  }
  return group;
}

async function jpeg() {
  const raw = { width: 2560, height: 512, channels: 3 };
  const bytes = await sharp(randomBytes(raw.width * raw.height * raw.channels), { raw })
    .jpeg({ quality: 92 }).toBuffer();
  assert.ok(bytes.length > 384 * 1024 && bytes.length <= 4 * chunk);
  return { width: raw.width, height: raw.height, size: bytes.length, jpeg: bytes.toString('base64') };
}

async function receive(recipient, target, image, caption) {
  let messages;
  await until(async () => {
    messages = (await recipient.sync(target.group)).messages.filter(m =>
      m.sender === target.sender && m.id === target.id);
    return messages.length > 0;
  }, image.size > 64 * chunk ? 180_000 : undefined);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].body, caption);
  assert.deepEqual(messages[0].image, image);
  assert.equal(messages[0].attachment, undefined);
}

test('a high quality JPEG crosses homes once with its caption and exact bytes', async t => {
  const { sender, second, recipient } = await start(t);
  const peer = recipient.id;
  assert.equal((await sender.transfer({ action: 'probe', peer })).supported, true);
  const { jpeg: data, ...metadata } = await jpeg();
  const draft = { peer, submissionId: randomUUID(), body: 'Detailed panorama' };
  const image = { ...metadata, jpeg: data };
  await sender.images({ ...draft, image: { ...image, size: image.size - 1 } }, 400);
  const { message } = await sender.images({ ...draft, image });
  assert.equal((await second.images({ ...draft, image })).message.id, message.id);
  const target = { sender: sender.id, id: message.id };
  await receive(recipient, target, metadata, draft.body);
  assert.equal(digest(Buffer.from((await recipient.request('image', target)).jpeg, 'base64')),
    digest(Buffer.from(data, 'base64')));
  await sender.request('messages/delete', { ...target, scope: 'everyone' });
  await until(async () => !(await recipient.sync()).messages.some(m => m.id === message.id));
  await recipient.request('image', target, 404);
});

async function pause(child) {
  const stopped = once(child, 'exit');
  child.kill('SIGKILL');
  await stopped;
}

test('cold offline home queues media, survives sender restart and receives only once', async t => {
  const demo = await pilot(Number(process.env.MEDIA_TEST_PORT || 18960));
  t.after(() => demo.stop());
  const sender = device(demo.shayne);
  const recipient = device(demo.alex);
  const peer = recipient.id;
  demo.relay();
  const writer = await demo.shayne.start();
  // The other node has never been online. No version or format is known.
  const { jpeg: data, ...metadata } = await jpeg();
  const draft = { peer, submissionId: randomUUID(), body: 'Panorama', image: { ...metadata, jpeg: data } };
  await probe(sender, { peer }, metadata);
  const { message } = await sender.images(draft);
  assert.equal(message.status, 'saved');
  const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#ff000080' } })
    .png().toBuffer();
  const small = { peer, submissionId: randomUUID(), body: '', image: {
    width: 32, height: 32, jpeg: png.toString('base64') } };
  const { message: converted } = await sender.images(small);
  assert.equal(converted.status, 'saved');
  await pause(writer);
  await demo.shayne.start();
  assert.equal((await sender.images(draft)).message.id, message.id);
  await demo.alex.start();
  const target = { sender: sender.id, id: message.id };
  await receive(recipient, target, metadata, draft.body);
  assert.equal((await recipient.request('image', target)).jpeg, data);
  const photo = { sender: sender.id, id: converted.id };
  await receive(recipient, photo, { width: 32, height: 32 }, '');
  assert.ok((await recipient.request('image', photo)).jpeg.startsWith('/9j/'));
  assert.equal((await sender.images(small)).message.id, converted.id);
  assert.equal((await recipient.sync()).messages.length, 2);
});

test('one offline group member never holds up the others, even across a sender restart', async t => {
  const demo = await pilot(Number(process.env.MEDIA_TEST_PORT || 18960), { third: true });
  t.after(() => demo.stop());
  const [sender, online, offline] = [demo.shayne, demo.alex, demo.jo].map(device);
  demo.relay();
  const [writer, , reader] = await Promise.all([demo.shayne.start(), demo.alex.start(), demo.jo.start()]);
  const { id: group } = await sender.groups({ action: 'create', members: [online.id, offline.id] });
  for (const member of [online, offline]) {
    await until(async () => (await member.sync(group)).invitations.some(i => i.id === group));
    await member.groups({ action: 'respond', group, accept: true });
  }
  for (const member of [sender, online, offline]) {
    await until(async () => (await member.sync(group)).groups.some(g =>
      g.id === group && g.group.members.length === 3));
  }
  await pause(reader);
  const { jpeg: data, ...metadata } = await jpeg();
  const draft = { action: 'send', group, submissionId: randomUUID(), body: 'Travel', image: { ...metadata, jpeg: data } };
  const { message } = await sender.groups(draft);
  assert.equal(message.status, 'sent');
  const target = { group, sender: sender.id, id: message.id };
  await receive(online, target, metadata, draft.body);
  assert.equal((await sender.sync(group)).messages[0].status, 'sent');
  await pause(writer);
  await demo.shayne.start();
  assert.equal((await sender.groups(draft)).message.id, message.id);
  await demo.jo.start();
  await receive(offline, target, metadata, draft.body);
  await until(async () => (await sender.sync(group)).messages[0].status === 'delivered');
  for (const member of [online, offline]) {
    assert.equal((await member.sync(group)).messages.length, 1);
    assert.equal((await member.groups({ action: 'image', ...target })).jpeg, data);
  }
});

async function probe(sender, target, image, status = 200) {
  const feature = image.motionSize ? { motion: true } : image.hdrSize ? { hdr: true } :
    image.kind === 'video' && image.size > 64 * chunk ? { largeVideo: true } : {};
  const result = await sender.transfer({ action: 'probe', ...target, ...feature }, status);
  if (status === 200) assert.deepEqual(result, { supported: true, ...feature });
}

function projected(image) {
  if (image.motionSize) return { ...image, size: still.length, pairedSize: image.size };
  if (image.hdrSize) return { ...image, size: image.size - image.hdrSize - 24, pairedSize: image.size };
  return image;
}

async function verifyDownload(device, target, image, bytes) {
  async function read(expected, paired) {
    const reference = { ...target, paired };
    if (expected.length <= 4 * chunk) {
      const response = target.group
        ? await device.groups({ action: 'image', ...reference })
        : await device.request('image', reference);
      assert.equal(digest(Buffer.from(response.jpeg, 'base64')), digest(expected));
      return;
    }
    // Seek backwards from the last (often partial) page before reading sequentially.
    if (expected.length > 64 * chunk) {
      for (const offset of [Math.floor((expected.length - 1) / chunk), Math.floor(expected.length / (2 * chunk))]) {
        const pos = offset * chunk;
        const { data } = await device.transfer({ action: 'get', ...reference, offset: pos });
        assert.equal(digest(Buffer.from(data, 'base64')), digest(expected.subarray(pos, pos + chunk)));
      }
    }
    const source = createHash('sha256');
    const hash = createHash('sha256');
    for (let offset = 0; offset < expected.length; offset += chunk) {
      const { data } = await device.transfer({ action: 'get', ...reference, offset });
      const part = Buffer.from(data, 'base64');
      assert.equal(part.length, Math.min(chunk, expected.length - offset));
      source.update(expected.subarray(offset, offset + chunk));
      hash.update(part);
    }
    assert.equal(hash.digest('hex'), source.digest('hex'));
    if (!paired && image.hdrSize) {
      await device.transfer({ action: 'get', ...target, offset: expected.length }, 400);
    }
  }
  const legacy = projected(image);
  if (legacy.pairedSize) {
    // A legacy reader must never receive motion or sound with a still,
    // even if the original uses chunks and the projection fits inline.
    await read(image.motionSize ? still : bytes.subarray(0, legacy.size));
    if (legacy.size <= 4 * chunk && image.size > 4 * chunk) {
      await device.transfer({ action: 'get', ...target, offset: 0 }, 404);
    }
  }
  await read(bytes, legacy.pairedSize ? true : undefined);
}

async function deliverChunks(sender, second, recipient, bytes, media, group, late, restart) {
  const seed = randomUUID();
  // Exercise both ordinary submissions and a chunked first member of a photo set.
  const id = group && !media.kind ? seed.slice(0, 14) + '8a20' + seed.slice(18) : seed;
  const size = bytes.length;
  const target = group ? { group } : { peer: recipient.id };
  const image = { ...media, size };
  await probe(sender, target, image);
  const body = 'Keep this caption';
  const send = (client, dimensions, status) => {
    const draft = { ...target, body, submissionId: id, image: { ...dimensions, uploadId: id } };
    return group ? client.groups({ action: 'send', ...draft }, status) : client.images(draft, status);
  };
  const status = { action: 'status', id, size };
  assert.equal((await sender.transfer(status)).offset, 0);
  for (let offset = 0; offset < size; offset += chunk) {
    const data = bytes.subarray(offset, offset + chunk).toString('base64');
    const part = { action: 'put', id, size, offset, data };
    const client = offset ? second : sender;
    assert.equal((await client.transfer(part)).offset, Math.min(size, offset + chunk));
    if (!offset) {
      // Simulate losing the acknowledgement, then resume from a paired device.
      await restart?.restartSender();
      assert.equal((await sender.transfer(part)).offset, chunk);
      assert.equal((await second.transfer(status)).offset, chunk);
      await send(sender, image, 428);
    }
  }
  await send(sender, { ...image, width: image.width - 1 }, 400);
  if (media.kind === 'video') await send(sender, { ...image, kind: undefined }, 400);
  const { message } = await send(second, image);
  const synced = projected(image);
  assert.deepEqual(message.image, synced);
  assert.equal((await send(sender, image)).message.id, message.id);
  const reference = { sender: sender.id, id: message.id, ...(group && { group }) };
  const paired = synced.pairedSize ? true : undefined;
  await receive(recipient, reference, synced, body);
  await restart?.restartRecipient();
  const read = (offset, expected) => recipient.transfer({ action: 'get', ...reference, paired, offset }, expected);
  await read(1, 400);
  await read(Math.ceil(size / chunk) * chunk, 400);
  await verifyDownload(recipient, reference, image, bytes);
  if (late) {
    // The new member joins after the original upload and must replay history.
    await sender.groups({ action: 'add', group, members: [late.id] });
    await until(async () => (await late.sync(group)).invitations.some(i => i.id === group));
    await late.groups({ action: 'respond', group, accept: true });
    await receive(late, reference, synced, body);
    await verifyDownload(late, reference, image, bytes);
  }
  if (group && !media.kind) {
    assert.equal(message.id.slice(14, 18), '8a20');
    const photo = await jpeg();
    const { message: sibling } = await sender.groups({
      action: 'send', group, body: '', submissionId: id.replace('-8a20-', '-8a21-'), image: photo,
    });
    assert.equal(sibling.id, message.id.replace('-8a20-', '-8a21-'));
    await receive(recipient, { ...reference, id: sibling.id },
      { width: photo.width, height: photo.height, size: photo.size }, '');
  }
  if (group) {
    await recipient.transfer({ action: 'get', sender: sender.id, id: message.id, offset: 0 }, 404);
    await recipient.request('forward', {
      source: group, message: { sender: sender.id, id: message.id }, recipient: sender.id,
      id: randomUUID(), expectedEditedAt: 0, hideSender: true, hideCaption: false, paired,
    });
    await until(async () => (await sender.sync()).messages.some(m => m.sender === recipient.id),
      size > 64 * chunk ? 180_000 : undefined);
    await sender.groups({ action: 'delete', ...reference, scope: 'everyone' });
  } else {
    await recipient.request('image', { ...reference, paired }, 404);
    await sender.request('messages/delete', { ...reference, scope: 'everyone' });
  }
  await until(async () => !(await recipient.sync(group)).messages.some(m => m.id === message.id));
  await read(0, 404);
  if (group) {
    // The forward must own its bytes independently of the deleted source.
    const copy = (await sender.sync()).messages.find(m => m.sender === recipient.id);
    assert.deepEqual(copy.image, synced);
    assert.equal(copy.body, body);
    await verifyDownload(sender, { sender: copy.sender, id: copy.id }, image, bytes);
  }
}

test('large video support waits for launcher commitment on both sides of a conversation', async t => {
  const demo = await pilot(Number(process.env.MEDIA_TEST_PORT || 18960));
  t.after(() => demo.stop());
  const [sender, recipient] = [demo.shayne, demo.alex].map(device);
  const status = demo.alex.data + '/status.json';
  const commit = current => writeFileSync(demo.alex.data + '/journal.json', JSON.stringify({ status: { current } }));
  writeFileSync(status, JSON.stringify({ current: '1.1.1', phase: 'checking', automatic: false, hour: 0 }));
  commit('1.1.0');
  demo.relay();
  await Promise.all([demo.shayne.start(), demo.alex.start({ updateStatus: status })]);
  const small = { kind: 'video', size: 64 * chunk };
  const large = { ...small, size: small.size + 1 };
  assert.equal((await recipient.sync()).canSendLargeVideo, false);
  await probe(sender, { peer: recipient.id }, small);
  await probe(sender, { peer: recipient.id }, large, 422);
  await probe(recipient, { peer: sender.id }, large, 503);

  commit('1.1.1');
  await until(async () => (await recipient.sync()).canSendLargeVideo);
  await probe(sender, { peer: recipient.id }, large);
  await probe(recipient, { peer: sender.id }, large);
});

test('an older node accepts ordinary videos but blocks large direct and group sends', {
  skip: !process.env.PEPPER_VIDEO_PREVIOUS_BIN,
}, async t => {
  const { sender, second, recipient } = await start(t, process.env.PEPPER_VIDEO_PREVIOUS_BIN);
  assert.equal((await sender.sync()).canSendLargeVideo, true);
  assert.notEqual((await recipient.sync()).canSendLargeVideo, true);
  const group = await join(sender, recipient);
  for (const target of [{ peer: recipient.id }, { group }]) {
    await probe(sender, target, { kind: 'video', size: 64 * chunk + 1 }, 422);
    await probe(sender, target, { kind: 'video', size: 64 * chunk });
  }
  await deliverChunks(sender, second, recipient, paddedClip(clip, 5 * chunk),
    { kind: 'video', width: 32, height: 24 }, group);
});

// Opt in with a generated progressive 1920x1080 H.264 MP4. Keep the fixture
// on disk, including when checking a second copy after the original is deleted.
test('large playable video crosses homes in a group and forwards independently', {
  skip: !process.env.PEPPER_TEST_VIDEO,
}, async t => {
  const fd = openSync(process.env.PEPPER_TEST_VIDEO, 'r');
  t.after(() => closeSync(fd));
  const length = fstatSync(fd).size;
  assert.ok(length > 150 * chunk && length <= 4096 * chunk);
  const bytes = {
    length,
    subarray(start, end) {
      const part = Buffer.alloc(Math.min(end, length) - start);
      assert.equal(readSync(fd, part, 0, part.length, start), part.length);
      return part;
    },
  };
  const homes = await start(t, undefined, true);
  const { sender, second, recipient, late } = homes;
  assert.equal((await sender.sync()).canSendLargeVideo, true);
  await deliverChunks(sender, second, recipient, bytes,
    { kind: 'video', width: 1920, height: 1080 }, await join(sender, recipient), late, homes);
});

// A trailing ISO BMFF free box exercises the chunk boundary without changing
// sample offsets or needing a video encoder on the test host.
function paddedClip(source, size) {
  const free = Buffer.alloc(size - source.length);
  free.writeUInt32BE(free.length);
  free.write('free', 4);
  return Buffer.concat([source, free]);
}

test('resumable video and transparent group photo remain bound to their messages', async t => {
  const { sender, second, recipient } = await start(t);
  await deliverChunks(sender, second, recipient, paddedClip(clip, 4 * chunk + clip.length),
    { kind: 'video', width: 32, height: 24 });

  const group = await join(sender, recipient);
  const raw = { width: 2560, height: 512, channels: 4 };
  const png = await sharp(randomBytes(raw.width * raw.height * raw.channels), { raw }).png().toBuffer();
  assert.ok(png.length > 4 * chunk && png.length <= 8 * chunk);
  await deliverChunks(sender, second, recipient, png, { width: raw.width, height: raw.height }, group);
});

async function deliverInline(t, image, invalidImages) {
  const { sender, second, recipient, restartRecipient } = await start(t);
  const peer = recipient.id;
  const capabilities = await sender.sync();
  assert.equal(image.motionSize ? capabilities.canSendMotionPhotos : capabilities.canSendHdrVideo, true);
  await probe(sender, { peer }, image);
  const { jpeg, ...metadata } = image;
  const draft = { peer, submissionId: randomUUID(), body: 'A moment' };
  for (const invalid of invalidImages) {
    await sender.images({ ...draft, image: invalid }, 400);
  }
  assert.equal((await second.sync()).messages.length, 0);
  const { message } = await sender.images({ ...draft, image });
  const target = { sender: sender.id, id: message.id };
  const synced = projected(metadata);
  assert.deepEqual(message.image, synced);
  await receive(recipient, target, synced, draft.body);
  await restartRecipient();
  assert.equal((await second.images({ ...draft, image })).message.id, message.id);
  await receive(recipient, target, synced, draft.body);
  const bytes = Buffer.from(jpeg, 'base64');
  await verifyDownload(recipient, target, metadata, bytes);

  const group = await join(sender, recipient);
  const forward = { source: sender.id, message: target, recipient: group, id: randomUUID(),
    expectedEditedAt: 0, hideSender: true, hideCaption: true, paired: true };
  await recipient.request('forward', { ...forward, paired: undefined }, 422);
  await recipient.request('forward', forward);
  await recipient.request('forward', forward);
  const copies = (await recipient.sync(group)).messages.filter(m => m.submissionId === forward.id);
  assert.equal(copies.length, 1);
  const copy = { group, sender: peer, id: copies[0].id };
  await receive(sender, copy, synced, '');
  await verifyDownload(second, copy, metadata, bytes);
}

test('a Live Photo survives direct retries, a recipient restart and group forwarding', async t => {
  const image = motionPhotoFixture();
  const bytes = Buffer.from(image.jpeg, 'base64');
  const hiddenTrailer = Buffer.concat([bytes, Buffer.from([0xff, 0xd9])]);
  const wrongLength = Buffer.from(bytes);
  const length = wrongLength.indexOf('Item:Length="');
  assert.ok(length > 0);
  wrongLength[length + 'Item:Length="'.length] ^= 1;
  await deliverInline(t, image, [
    { ...image, motionSize: undefined },
    { width: image.width, height: image.height, jpeg: hiddenTrailer.toString('base64') },
    { ...image, size: undefined },
    { ...image, motionSize: image.motionSize - 1 },
    { ...image, jpeg: wrongLength.toString('base64') },
    motionPhotoFixture(Buffer.alloc(clip.length)),
    motionPhotoFixture(clip, 4_000_001),
  ]);
});

test('a chunked Live Photo survives a group retry and forward after source deletion', async t => {
  const { sender, second, recipient } = await start(t);
  const group = await join(sender, recipient);
  // A maximum-size MP4 plus even this tiny JPEG requires the chunked route.
  const { jpeg, size, ...media } = motionPhotoFixture(paddedClip(clip, 4 * chunk));
  assert.ok(size > 4 * chunk);
  await deliverChunks(sender, second, recipient, Buffer.from(jpeg, 'base64'), media, group);
});

const hdr = readFileSync(new URL('../apps/node/tests/fixtures/hdr.mp4', import.meta.url));
const hdrMetadata = { kind: 'video', width: 160, height: 96, hdrSize: 1764 };
const hdrImage = { ...hdrMetadata, size: hdr.length, jpeg: hdr.toString('base64') };

test('paired HDR video survives direct retries, a recipient restart and group forwarding', async t => {
  const corrupt = Buffer.from(hdr);
  corrupt.fill(0, hdr.length - hdrImage.hdrSize);
  await deliverInline(t, hdrImage, [
    { ...hdrImage, size: undefined },
    { ...hdrImage, hdrSize: undefined },
    { ...hdrImage, hdrSize: hdrImage.hdrSize - 1 },
    { ...hdrImage, motionSize: clip.length },
    { ...hdrImage, jpeg: corrupt.toString('base64') },
  ]);
});

test('chunked HDR video retains both renditions across homes', async t => {
  const { sender, second, recipient } = await start(t);
  // Split the HDR box across a chunk boundary, then put it exactly on the
  // next boundary. Unaware readers must stop before it in both cases.
  const box = hdr.subarray(-24 - hdrMetadata.hdrSize);
  for (const size of [4 * chunk - 1024, 5 * chunk]) {
    const base = paddedClip(hdr.subarray(0, hdr.length - box.length), size);
    await deliverChunks(sender, second, recipient, Buffer.concat([base, box]), hdrMetadata);
  }
});

const previousNode = process.env.PEPPER_PAIRED_PREVIOUS_BIN || process.env.PEPPER_MEDIA_PREVIOUS_BIN;
test('older homes refuse Live Photos and paired HDR via send, forward and group history', {
  skip: !previousNode && 'set PEPPER_PAIRED_PREVIOUS_BIN to a Pepper node without paired media',
}, async t => {
  const { sender, recipient } = await start(t, previousNode);
  const peer = recipient.id;
  const capabilities = await recipient.sync();
  assert.ok(!(capabilities.canSendMotionPhotos && capabilities.canSendHdrVideo));
  if (capabilities.canSendExtendedMedia) {
    assert.equal((await sender.transfer({ action: 'probe', peer })).supported, true);
  }
  const image = motionPhotoFixture();
  const group = await join(sender, recipient);
  const draft = { submissionId: randomUUID(), body: '' };
  for (const media of [image, hdrImage]) {
    await probe(sender, { peer }, media, 422);
    await sender.images({ peer, ...draft, image: media }, 422);
    await probe(sender, { group }, media, 422);
    await sender.groups({ action: 'send', group, ...draft, image: media }, 422);
    const { id } = await sender.groups({ action: 'create', members: [], title: 'Private' });
    const { message } = await sender.groups({ action: 'send', group: id, body: '',
      submissionId: randomUUID(), image: media });
    await sender.groups({ action: 'add', group: id, members: [peer] }, 422);
    await sender.request('forward', {
      source: id, message: { sender: sender.id, id: message.id }, recipient: peer,
      id: randomUUID(), expectedEditedAt: 0, hideSender: true, hideCaption: false, paired: true,
    }, 422);
  }
  assert.equal((await sender.sync()).messages.length, 0);
  assert.equal((await recipient.sync(group)).messages.length, 0);
  // An explicit still remains deliverable with the original submission ID.
  const photo = { width: image.width, height: image.height, jpeg: still.toString('base64') };
  const sent = await sender.images({ peer, ...draft, image: photo });
  const target = { sender: sender.id, id: sent.message.id };
  await receive(recipient, target, { width: photo.width, height: photo.height }, '');
  assert.equal((await recipient.request('image', target)).jpeg, photo.jpeg);
});

test('a mixed-version route refuses extended sends without losing ordinary messaging', {
  skip: !process.env.PEPPER_MEDIA_PREVIOUS_BIN && 'set PEPPER_MEDIA_PREVIOUS_BIN to a pre-quality Pepper node',
}, async t => {
  const { sender, recipient } = await start(t, process.env.PEPPER_MEDIA_PREVIOUS_BIN);
  const peer = recipient.id;
  assert.ok(!(await recipient.sync()).canSendExtendedMedia);
  const draft = { peer, body: 'Try again', submissionId: randomUUID() };
  await sender.transfer({ action: 'probe', peer }, 422);
  const image = await jpeg();
  await sender.images({ ...draft, image }, 422);
  assert.equal((await sender.sync()).messages.length, 0);
  await sender.request('messages', draft);
  await until(async () => (await recipient.sync()).messages.some(m => m.body === draft.body));
  const group = await join(sender, recipient);
  await sender.transfer({ action: 'probe', group }, 422);
  await sender.groups({ action: 'send', group, body: '', submissionId: randomUUID(), image }, 422);
  assert.equal((await sender.sync(group)).messages.length, 0);
});
