import assert from 'node:assert/strict';
import test from 'node:test';
import { displayCode, takeSignIn } from '../adminSignIn.ts';

test('the owner code is transient even on a no-history sync or a rejected page', () => {
  const now = 1_800_000_000_000;
  const request = { id: 'challenge', issuedAt: now, expiresAt: now + 300000,
    origin: 'https://node.example.org:8443', code: '00004159' };
  const sync = (adminSignIn, account = 'owner', time = now, nodeRole) => {
    const page = { account: { id: 'owner' }, messages: [], adminSignIn, nodeRole };
    const result = takeSignIn(page, account, time);
    assert.ok(!('adminSignIn' in page));
    return result;
  };
  assert.equal(displayCode(sync(request)), '0000 4159');
  assert.equal(sync(request, 'owner', now, 'admin'), request);
  assert.equal(sync(request, 'owner', now, 'member'), undefined);
  assert.equal(sync(request, 'owner', now, 'unknown'), undefined);
  assert.equal(sync(undefined), undefined);
  assert.equal(sync(request, 'guest'), undefined);
  assert.equal(sync(request, 'owner', request.expiresAt), undefined);
  assert.equal(sync({ ...request, origin: 'https://admin.example.org@other.example.org' }), undefined);
  assert.equal(sync({ ...request, code: '１２３４５６７８' }), undefined);
});
