import assert from 'node:assert/strict';
import test from 'node:test';
import { callEventLabel, callTimeline } from '../callTimeline.ts';

test('synced outcomes appear once for their own chat within the loaded transcript window', () => {
  const item = startedAt => ({ id: String(startedAt), peer: 'a', kind: 'voice', startedAt, outcome: 'missed' });
  const [early, middle, last] = [1, 3, 5].map(item);
  const history = Object.freeze([last, { ...item(6), peer: 'b' }, middle, { ...middle }, early]);
  const rows = Object.freeze([{ createdAt: 2 }, { createdAt: 4 }]);
  const page = callTimeline('a', history, rows, { hasOlder: true, hasNewer: true });
  assert.deepEqual(page.before, new Map([[rows[1], [middle]]]));
  assert.deepEqual(page.tail, []);
  assert.deepEqual(callTimeline('a', history, rows), {
    before: new Map([[rows[0], [early]], [rows[1], [middle]]]), tail: [last],
  });
  assert.deepEqual(callTimeline('a', history, []).tail, [early, middle, last]);
  assert.equal(callEventLabel(middle), 'Missed voice call');
  assert.equal(callEventLabel({ ...last, outcome: 'completed', durationMs: 67000 }), 'Outgoing voice call · 1:07');
});
