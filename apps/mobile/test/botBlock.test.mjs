import assert from 'node:assert/strict';
import test from 'node:test';
import { isBotBlock, isBotBlocks, linkHost } from '../botBlock.ts';

test('bot links disclose the HTTPS authority and reject credentials and ambiguous targets', () => {
  assert.equal(linkHost('https://pepper.example/post?p=cat'), 'pepper.example');
  for (const url of ['javascript:alert(1)', 'http://pepper.example/', 'https://name@elsewhere.example/',
    'https://host\\evil', 'https://host/\npath', 'https:///elsewhere.example']) {
    assert.equal(isBotBlock({ type: 'link', label: 'Read', url }), false, url);
  }
});

test('nested forms have one field namespace and a bounded render tree', () => {
  const field = { type: 'input', label: 'Source', id: 'url' };
  const stack = (...blocks) => ({ type: 'stack', blocks });
  const row = stack(field, { type: 'button', actionId: 'save', label: 'Save' });
  assert.ok(isBotBlock(stack(stack(row))));
  assert.equal(isBotBlock(stack(stack(stack(row)))), false);
  assert.equal(isBotBlocks([row, { type: 'toggle', id: 'url', label: 'Enable' }]), false);
  assert.equal(isBotBlocks(Array(43).fill(stack({ type: 'divider' }, { type: 'divider' }))), false);
  for (const id of ['__proto__', 'constructor', 'prototype']) assert.equal(isBotBlock({ ...field, id }), false);
  assert.equal(isBotBlock({ ...field, value: '📬'.repeat(1025) }), false);
  assert.equal(isBotBlock({ ...field, script: 'no' }), false);
});
