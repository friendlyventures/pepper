import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantPeople, suggestedPerson, validRequest } from '../assistant.ts';

test('a spoken name can suggest one eligible chat, never guess among matches or by ID', () => {
  const account = { id: 'self', name: 'Sender' };
  const maya = { id: 'm', name: 'Maya Chen' };
  const other = { id: 'o', name: 'Maya Clark' };
  const group = { id: 'g', name: 'Weekend', group: {} };
  const saved = { ...account, saved: true };
  const contacts = [maya, other, group, saved, account, { ...maya, deleted: true }, { id: 'b', name: 'Echo', bot: {} }];
  for (const action of ['open', 'message', 'voice', 'video']) {
    const people = assistantPeople({ account, contacts }, action);
    assert.deepEqual(people, action === 'open' || action === 'message' ? [maya, other, saved, group] : [maya, other]);
    assert.equal(suggestedPerson(people, '  MAYA   Chen '), maya);
    assert.equal(suggestedPerson(people, 'Maya'), undefined);
    assert.equal(suggestedPerson(people, 'm'), undefined);
    assert.equal(suggestedPerson(people, ''), undefined);
    assert.equal(suggestedPerson([...people, { id: 'z', name: 'maya Chen' }], maya.name), undefined);
  }
});

test('malformed assistant requests cannot change action or truncate the message at the mailbox boundary', () => {
  const request = { action: 'message', recipient: 'Maya', text: '😀'.repeat(1000) };
  assert.ok(validRequest(request));
  for (const invalid of [null, {}, { ...request, text: request.text + '!' }, { ...request, text: 123 },
    { ...request, recipient: 'x'.repeat(257) }, { ...request, action: 'voice' }, { action: 'send', recipient: '' }]) {
    assert.equal(validRequest(invalid), false);
  }
});
