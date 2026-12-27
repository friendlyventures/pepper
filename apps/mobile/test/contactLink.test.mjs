import assert from 'node:assert/strict';
import test from 'node:test';
import { contactLink, parseInvitation } from '../contactLink.ts';
import { parseNodeLink } from '../nodeLink.ts';

const id = 'a5'.repeat(32);
const name = 'Renée & Jo + Sam';
const code = 'a_-'.repeat(14) + 'A';
const link = contactLink({ id, name, token: 'never-share', url: 'https://private.test' }, code);

test('the single-use invitation travels in the URL fragment and survives the app handoff', () => {
  const url = new URL(link);
  assert.equal(url.origin + url.pathname + url.search, 'https://peppermessenger.com/contact');
  const payload = new URLSearchParams({ link: id, name, code }).toString();
  assert.equal(url.hash, '#' + payload);
  for (const input of [link, 'pepper://contact?' + payload]) {
    assert.deepEqual(parseInvitation(input), { id, name, code });
    assert.equal(parseNodeLink(input), null);
  }
});

test('a protected link carries only a marker through copy, handoff and restoration', () => {
  const secured = contactLink({ id, name, protected: true, pin: '047823' }, code);
  assert.equal(secured, link + '&protected=1');
  const parsed = parseInvitation('pepper://contact?' + new URL(secured).hash.slice(1));
  assert.deepEqual(parsed, { id, name, code, protected: true });
  assert.equal(contactLink(parsed, parsed.code), secured);
  for (const suffix of ['&pin=047823', '&protected=0', '&protected=1&protected=1', '&protected=1&pin=123456']) {
    assert.equal(parseInvitation(link + suffix), null);
  }
});

test('pairing credentials and ambiguous or malformed contact links are never contact invitations', () => {
  const pair = 'iroh://' + id + '#' + code;
  for (const input of [
    pair, 'pepper://pair?link=' + encodeURIComponent(pair), 'https://node.example.test/#' + code,
    link.replace('peppermessenger.com', 'example.test'), link + '&link=' + id,
    link.replace('link=', 'id='), link.replace('name=', 'name=?'), link.replace('name=', 'name=hello world'),
    link.replace(id, id.slice(1)), link.replace('name=', 'name=%0A'), link.slice(0, -1),
    link.replace('name=', 'name=%XY'), link.replace('name=', 'name=%E2%80%AE'),
  ]) assert.equal(parseInvitation(input), null);
});
