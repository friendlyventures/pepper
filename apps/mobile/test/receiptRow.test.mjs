import assert from 'node:assert/strict';
import { test } from 'node:test';
import { receiptPrefix, receiptRow } from '../receiptRow.ts';

test('the latest outgoing receipt survives replies but never attaches to partial history', () => {
  const sent = { sender: 'me' };
  const rows = [{ sender: 'me' }, sent, { sender: 'alex' }, { sender: 'eric' }];
  assert.equal(receiptRow(rows, 'me', false), sent);
  assert.equal(receiptRow([...rows, { sender: 'me', botNotice: true }], 'me', false), sent);
  assert.equal(receiptRow(rows, 'me', true), undefined);
  assert.equal(receiptRow(rows, 'other', false), undefined);
  const next = { sender: 'me' };
  assert.equal(receiptRow([...rows, next], 'me', false), next);
});

test('the compact media footer keeps distinct sent and read times and the edited note', () => {
  const footer = sent => receiptPrefix(true, 'Read', '11:59', sent) + 'Read 11:59';
  assert.equal(footer('11:58'), '11:58 · Edited · Read 11:59');
  assert.equal(footer('11:59'), 'Edited · Read 11:59');
  assert.equal(receiptPrefix(true, '', '', '11:59'), '11:59 · Edited');
});
