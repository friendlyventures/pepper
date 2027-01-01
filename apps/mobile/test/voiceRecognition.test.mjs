import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transcribeMemo } from '../voiceRecognition.ts';

test('manual and automatic recognition share only unfinished work on the same clip', async () => {
  const first = Promise.withResolvers();
  let calls = 0;
  const io = { async transcribeVoice(clip) {
    calls++;
    if (calls === 1) return first.promise;
    return '  ' + clip + '  ';
  } };
  const auto = transcribeMemo(io, 'one');
  const manual = transcribeMemo(io, 'one');
  assert.equal(await transcribeMemo(io, 'two'), 'two');
  first.resolve('  recognized  ');
  assert.deepEqual(await Promise.all([auto, manual]), ['recognized', 'recognized']);
  assert.equal(calls, 2);
  assert.equal(await transcribeMemo(io, 'one'), 'one');
  await assert.rejects(transcribeMemo({ transcribeVoice: async () => '  ' }, 'silent'));
  assert.equal(await transcribeMemo(io, 'silent'), 'silent');
});
