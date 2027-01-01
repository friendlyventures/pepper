const test = require('node:test');
const assert = require('node:assert/strict');
const { command } = require('../electron/runtime.cjs');

test('Windows accepts authenticated mailbox sync, pin and bot requests only on client routes', () => {
  const endpoint = 'a'.repeat(64);
  const request = (path, token, body) => command('request', endpoint, JSON.stringify({ path, token, body }));
  const token = 'b'.repeat(43);
  for (const [path, body] of [
    ['/v1/bots/group', { id: 'c'.repeat(64), group: 'd'.repeat(64), requestId: '123', accessRevision: '456' }],
    ['/v1/bots/group-posting', { id: 'c'.repeat(64), group: 'group:owner:test', grant: '123', enabled: true, previousDestinationId: null }],
    ['/v1/bots/ui', { action: 'sync', peer: 'c'.repeat(64) }],
    ['/v1/bots/block', { id: 'c'.repeat(64), blocked: true }],
    ['/v1/bots/profile', { id: 'c'.repeat(64), profileVersion: 1, name: 'Scout', description: 'Trails', photo: 'a'.repeat(24576) }],
    ['/v1/sync?after=0'],
    ['/v1/sync?after=7&unreadRevision=0'],
    ['/v1/sync?after=7&unreadRevision=9007199254740991'],
    ['/v1/node/updates', { action: 'check' }],
    ['/v1/mutes', { changes: [{ peer: 'c'.repeat(64), until: -1, seq: 1 }] }],
    ['/v1/pins', { changes: [{ peer: 'c'.repeat(64), pinned: true, seq: 1 }] }],
    ['/v1/pin-layout', { rows: true, seq: 1 }],
    ['/v1/calls', { action: 'sync' }],
    ['/v1/news', { subscription: { subscribed: false, seq: 2 }, readThrough: 4 }],
    ['/v1/forwarding', { hideSender: true, seq: 1 }],
    ['/v1/media-quality', { photoQuality: { value: 'high', seq: 1 } }],
    ['/v1/drafts', { after: 0, changes: [{ peer: 'c'.repeat(64), body: 'Draft', seq: 1 }] }],
  ]) {
    assert.deepEqual(JSON.parse(request(path, token, body).payload), { path, token, ...(body && { body }) });
    assert.throws(() => request(path, undefined, body));
  }
  for (const path of ['/v1/node', '/v1/node/updates/anything', '/v1/news/publish', '/v1/bots', '/v1/bots/admin', '/v1/bots/group/delete', '/v1/bots/block?extra=1', '/v1/bots/ui/extra', '/v1/bots/profile/delete']) {
    assert.throws(() => request(path, token, {}));
  }
  for (const suffix of ['-1', '', 'x', '12345678901234567', '8&extra=1', '1&unreadRevision=2']) {
    assert.throws(() => request('/v1/sync?after=7&unreadRevision=' + suffix, token));
  }
});
