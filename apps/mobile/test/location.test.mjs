import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !name.endsWith('.ts') ? name + '.ts' : name, context);
  },
});
const { canShareLocation, canShareLiveLocation, encodeLocation, isLiveLocation, locationLabel,
  locationDirectionsUrl, locationMapsUrl, messageLocation, parseLocation, staticLocationBody } = await import('../location.ts');
const { messagePreview } = await import('../chatPreview.ts');
const { createShareDelivery, forwardPreview } = await import('../forwarding.ts');
const { exportSelection } = await import('../selectionExport.ts');
hooks.deregister();

const fix = { latitude: 51.5, longitude: -0.125, accuracy: 12, timestamp: 1798143800000 };
const pin = '📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000';
const live = { ...fix, expiresAt: fix.timestamp + 15 * 60_000 };
const message = { sender: 'alice', recipient: 'me', id: '1', status: 'received',
  createdAt: fix.timestamp, body: encodeLocation(live) };

test('location pins have a readable non-web fallback and map links built only from numeric coordinates', () => {
  assert.equal(encodeLocation({ ...fix, accuracy: 11.8 }), pin);
  assert.deepEqual(parseLocation(pin), fix);
  const manual = { ...fix, latitude: 0, longitude: 180, accuracy: 0 };
  assert.deepEqual(parseLocation(encodeLocation(manual)), manual);
  const apple = new URL(locationMapsUrl(fix, 'apple'));
  const google = new URL(locationMapsUrl(fix, 'google'));
  assert.equal(apple.hostname, 'maps.apple.com');
  assert.equal(google.hostname, 'www.google.com');
  assert.equal(apple.searchParams.get('ll'), '51.500000,-0.125000');
  assert.equal(google.searchParams.get('query'), apple.searchParams.get('ll'));
  assert.equal(locationMapsUrl(live, 'google-ios'), 'comgooglemaps://?q=51.500000%2C-0.125000');
  assert.throws(() => locationMapsUrl({ ...fix, longitude: Infinity }, 'google-ios'));
  assert.equal(new URL(locationDirectionsUrl(live, 'apple')).searchParams.get('daddr'), apple.searchParams.get('ll'));
  assert.equal(new URL(locationDirectionsUrl(live, 'google')).searchParams.get('destination'), apple.searchParams.get('ll'));
  assert.throws(() => locationDirectionsUrl({ ...fix, latitude: 91 }, 'apple'));
});

test('malformed, unbounded and embedded pins cannot become location cards', () => {
  for (const body of [pin + '\n', '>' + pin, pin + '\nhttps://example.org', pin.replace('51.', '91.'),
    pin.replace('-0.', '181.'), pin.replace('12\n', '-1\n'), pin + '\nStopped: 1798143900000',
    pin + '\nLive until: 1798143800000', pin + '\nLive until: ' + (fix.timestamp + 8 * 3600_000 + 1)]) {
    assert.equal(parseLocation(body), undefined);
  }
  assert.throws(() => encodeLocation({ ...fix, latitude: NaN }));
  assert.throws(() => locationMapsUrl({ ...fix, longitude: Infinity }, 'google'));
  assert.equal(messageLocation({ ...message, image: {} }), undefined);
  assert.equal(messageLocation({ ...message, attachment: {} }), undefined);
});

test('live status expires without a new message and never follows a forwarded, group or saved copy', async () => {
  assert.ok(isLiveLocation(live, live.expiresAt - 1));
  assert.equal(isLiveLocation(live, live.expiresAt), false);
  assert.equal(locationLabel(live, live.expiresAt), 'Location sharing ended');
  const stopped = { ...live, stoppedAt: fix.timestamp + 10 };
  assert.equal(isLiveLocation(parseLocation(encodeLocation(stopped)), fix.timestamp + 11), false);
  assert.deepEqual(messageLocation(message), live);
  for (const copy of [{ forwardedFrom: 'Bob' }, { recipient: 'group:x' }, { sender: 'me' }]) {
    assert.deepEqual(messageLocation({ ...message, ...copy }), fix);
  }
  assert.equal(staticLocationBody(encodeLocation(stopped)), pin);
  assert.equal(messagePreview({ ...message, body: pin }), 'Location');
  const chat = { account: { id: 'me' }, contacts: [], messages: [message] };
  assert.equal(forwardPreview(chat, [message], { hideSender: true }).preview, 'Location');
  assert.equal(await exportSelection(chat, [message], () => true, assert.fail), pin);
  assert.equal(canShareLocation({ id: 'bot', bot: {} }), false);
  assert.equal(canShareLiveLocation({ id: 'group:x' }), false);
  assert.equal(canShareLiveLocation({ id: 'me', saved: true }), false);
});

test('anonymous live forwards require a home node that can freeze a location before removing attribution', async () => {
  const sent = [];
  const forward = async items => { sent.push(items); };
  const hidden = { hideSender: true, hideCaption: false };
  const items = [message];
  const frozen = [{ ...message, body: pin }];
  const deliver = createShareDelivery();
  for (const nodeVersion of [undefined, null, '0.61.0']) {
    await assert.rejects(deliver({ nodeVersion, forward }, items, 'pat', hidden, ''), /Show the sender/);
  }
  await deliver({ nodeVersion: '0.62.0', forward }, items, 'pat', hidden, '');
  await createShareDelivery()({ forward }, frozen, 'pat', hidden, '');
  await createShareDelivery()({ forward }, items, 'pat', { ...hidden, hideSender: false }, '');
  assert.deepEqual(sent, [items, frozen, items]);
});
