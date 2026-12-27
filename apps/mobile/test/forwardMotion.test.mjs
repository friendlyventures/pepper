import assert from 'node:assert/strict';
import test from 'node:test';
import { forwardMotion } from '../forwardMotion.ts';

const live = { image: { size: 140, motionSize: 80 } };
const hdr = { image: { kind: 'video', size: 140, hdrSize: 80 } };
const still = { image: { size: 60 } };

test('forward preview distinguishes Live Photos from stills and HDR clips', () => {
  assert.equal(forwardMotion([still, hdr]), null);
  assert.equal(forwardMotion([live]).label, 'Live');
  assert.match(forwardMotion([live]).description, /motion and any recorded sound/);
});

test('a text or still preview never hides Live Photos elsewhere in the selection', () => {
  assert.equal(forwardMotion([{ body: 'Hello' }, live]).label, '1 Live');
  const batch = forwardMotion([still, live, hdr, live]);
  assert.equal(batch.label, '2 Live');
  assert.match(batch.description, /2 Live Photos/);
});
