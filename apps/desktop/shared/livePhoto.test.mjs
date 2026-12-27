import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { clip, motionPhotoFixture, still } from '../../mobile/test/motionPhotoFixture.mjs';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'base64-js') return next(specifier, { ...context, parentURL: pathToFileURL('package.json').href });
    return next(specifier === '../../mobile/motionPhoto' ? specifier + '.ts' : specifier, context);
  },
});
const { stillPhotoURI, livePhotoVideoURI, livePhotoURIs } = await import('./livePhoto.ts');

test('desktop exports omit motion even when an older message has no motion metadata', () => {
  const { jpeg, motionSize } = motionPhotoFixture();
  const uri = 'data:image/jpeg;base64,' + jpeg;
  const photo = 'data:image/jpeg;base64,' + still.toString('base64');
  const movie = 'data:video/mp4;base64,' + clip.toString('base64');
  assert.equal(stillPhotoURI(uri), photo);
  assert.equal(stillPhotoURI(uri, motionSize), photo);
  assert.equal(livePhotoVideoURI(uri, motionSize), movie);
  assert.deepEqual(livePhotoURIs(uri, motionSize), { still: photo, motion: movie });
  assert.throws(() => stillPhotoURI(uri, motionSize + 1));
  assert.throws(() => livePhotoURIs(photo, motionSize));
  assert.equal(livePhotoVideoURI(uri, motionSize + 1), undefined);
  assert.equal(stillPhotoURI(movie), movie);
});
