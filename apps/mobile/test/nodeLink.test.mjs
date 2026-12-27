import assert from 'node:assert/strict';
import test from 'node:test';
import { isContactLink, parseInvitation } from '../contactLink.ts';
import { connectLink, nodeLink, parseNodeLink } from '../nodeLink.ts';

const id = 'de'.repeat(32);
const code = 'b_-'.repeat(14) + 'A';
const web = 'https://peppermessenger.com/invite#node=' + id;
const native = 'pepper://invite?node=' + id;
const secret = '&invite=' + code;

test('node links support recovery and registration, with no name or device secret shared', () => {
  assert.equal(nodeLink({ id, code, token: 'private', name: 'Alex' }), web + secret);
  assert.equal(connectLink(id), 'https://peppermessenger.com/connect#node=' + id);
  for (const url of [web, native]) {
    const recovery = url.replace('invite', 'connect');
    assert.deepEqual(parseNodeLink(recovery), { id });
    assert.deepEqual(parseNodeLink(url + secret), { id, code });
    assert.equal(parseNodeLink(url), null);
    assert.equal(parseNodeLink(recovery + secret), null);
    for (const link of [recovery, url + secret]) {
      assert.equal(isContactLink(link), false);
      assert.equal(parseInvitation(link), null);
    }
  }
});

test('a malformed invitation cannot be downgraded to a recovery link or redirected', () => {
  for (const link of [
    'pepper://pair?link=' + encodeURIComponent('iroh://' + id + '#' + code),
    'pepper://join?join=' + id + '&name=A&key=' + code, 'iroh://' + id + '#' + code,
    (web + secret).replace('https:', 'http:'), (web + secret).replace('.com/', '.com.evil.test/'), (web + secret).replace('#', '?'),
    web.replace(id, id.toUpperCase()), web.replace(id, id.slice(1)), web + '&invite=',
    (native + secret).replace('invite?', 'join?'), native + secret.slice(0, -1), native + secret + '=',
    web + secret + secret, web + '&node=' + id, web + secret + '&token=' + code,
    native + '#extra', web + '&invite=%41' + code.slice(1), web + '&name=A' + secret,
  ]) assert.equal(parseNodeLink(link), null);
  assert.throws(() => connectLink(id + secret), /Invalid/);
  assert.throws(() => nodeLink({ id }), /Invalid/);
  assert.throws(() => nodeLink({ id: id + secret, code }), /Invalid/);
});
