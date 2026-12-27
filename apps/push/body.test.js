import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readJsonWithinLimit } from './body.js';

test('reads a valid bounded JSON body', async () => {
  const request = new Request('https://push.peppermessenger.com/v1/ticket', {
    method: 'POST', body: JSON.stringify({ claim: 'test' }),
  });
  assert.deepEqual(await readJsonWithinLimit(request, 100), { claim: 'test' });
});

test('rejects actual bytes beyond the limit even with a small Content-Length', async () => {
  let canceled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"claim":"' + 'x'.repeat(3000) + '"}')); },
    cancel() { canceled = true; },
  });
  const request = new Request('https://push.peppermessenger.com/v1/ticket', {
    method: 'POST', headers: { 'content-length': '1' }, body: stream, duplex: 'half',
  });
  assert.equal(await readJsonWithinLimit(request, 2048), null);
  assert.equal(canceled, true);
});
