const test = require('node:test');
const assert = require('node:assert/strict');
const { command, storage } = require('../electron/runtime.cjs');

test('pin sync reaches only the authenticated account endpoint', () => {
  const endpoint = 'a'.repeat(64);
  const token = 't'.repeat(43);
  const body = { changes: [{ peer: 'b'.repeat(64), pinned: true }] };
  const payload = JSON.stringify({ path: '/v1/pins', token, body });
  assert.equal(command('request', endpoint, payload).payload, payload);
  assert.throws(() => command('request', endpoint, JSON.stringify({ path: '/v1/pins', body })));
  assert.throws(() => command('request', endpoint, JSON.stringify({ path: '/v1/pins/reset', token, body })));
  assert.throws(() => command('request', 'desktop-link', payload));
});

test('desktop sign-in keeps listener commands local and redeem credentials off the listener', () => {
  const local = 'desktop-link';
  const endpoint = 'a'.repeat(64);
  const grant = 'b'.repeat(43);
  const secret = 'c'.repeat(64);
  const send = (target, path, body, token) => command('request', target, JSON.stringify({ path, body, token }));
  for (const [path, body] of [
    ['/local/link/begin', { platform: 'windows' }],
    ['/local/link/poll', { endpoint }],
    ['/local/link/cancel', { endpoint }],
  ]) {
    assert.equal(send(local, path, body).endpoint, local);
    assert.throws(() => send(endpoint, path, body));
    assert.throws(() => send(local, path, body, grant));
  }
  const redeem = '/v1/link/redeem';
  assert.equal(send(endpoint, redeem, { grant, secret }).endpoint, endpoint);
  assert.throws(() => send(local, redeem, { grant, secret }));
  assert.throws(() => send(endpoint, redeem, { grant, secret }, grant));
  assert.throws(() => send(endpoint, redeem, { grant, secret: '' }));
  assert.throws(() => send(local, '/v1/logout', {}, grant));
  assert.throws(() => send(endpoint, '/v1/link/approve', { grant, accountId: endpoint }));
});

test('a pending review survives restart without making account credentials replaceable', t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pepper-review-'));
  const protector = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value).reverse(),
    decryptString: bytes => bytes.reverse().toString(),
  };
  let db = storage(directory, protector);
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const key = 'pepper-pending-contact';
  const account = 'passkey-account-' + require('node:crypto').randomUUID();
  db.execute('writeSecret', account, 'a'.repeat(43));
  assert.throws(() => db.execute('writeSecret', account, 'b'.repeat(43)));
  assert.throws(() => db.execute('writeSecret', key, '🚀'.repeat(1025)));
  assert.throws(() => db.execute('writeSecret', key + '-other', 'review'));
  db.execute('writeSecret', key, 'original');
  db.execute('writeSecret', key, 'updated contact review');
  db.close();
  assert.equal(fs.readFileSync(path.join(directory, 'credentials.db')).includes('updated contact review'), false);
  db = storage(directory, protector);
  assert.equal(db.execute('readSecret', key), 'updated contact review');
  db.execute('deleteSecret', key);
  assert.equal(db.execute('readSecret', key), null);
  assert.equal(db.execute('readSecret', account), 'a'.repeat(43));
});
