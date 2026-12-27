import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { decode, encode } from 'fast-png';
import { avatarCrop, transparentAvatar } from '../avatarPhoto.ts';
import { avatarUri } from '../avatarUri.ts';

test('semi-transparent portraits stay PNG while opaque RGBA uses the existing JPEG path', () => {
  const data = new Uint8Array(160 * 160 * 4).fill(255);
  const png = () => encode({ width: 160, height: 160, data });
  assert.equal(transparentAvatar(png()), undefined);
  data[3] = 128;
  const portrait = transparentAvatar(png());
  assert.equal(decode(portrait).data[3], 128);
  assert.match(avatarUri(Buffer.from(portrait).toString('base64')), /^data:image\/png;base64,/);
  assert.equal(avatarUri('/9j/'), 'data:image/jpeg;base64,/9j/');
});

test('zooming and panning selects the corresponding square in original pixels', () => {
  const image = { width: 1200, height: 800 };
  assert.deepEqual(avatarCrop(image), { originX: 200, originY: 0, width: 800, height: 800 });
  assert.deepEqual(avatarCrop(image, 2, 1.5, 0.75), { originX: 600, originY: 300, width: 400, height: 400 });
  assert.deepEqual(avatarCrop(image, 2, 2.01, -0.01), { originX: 800, originY: 0, width: 400, height: 400 });
});
