import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { contactLink } from '../contactLink.ts';
import { connectLink, nodeLink } from '../nodeLink.ts';

const resolver = registerHooks({
  resolve(name, context, next) {
    return next(name === './contactLink' || name === './nodeLink' ? name + '.ts' : name, context);
  },
});
const { classifyInvitationLink: classify, desktopLink, parseSignInInput } = await import('../invitationLink.ts');
resolver.deregister();

const id = 'ad'.repeat(32), code = 'a_-'.repeat(14) + 'A';
const name = 'Zoë + Sam & #node= 🐋';
const contact = contactLink({ id, name }, code);
const node = nodeLink({ id, code });
const recover = connectLink(id);
const desktop = desktopLink(id);

test('the same ID routes according to the full invitation, including after browser handoff', () => {
  for (const [link, action, data] of [
    [contact, 'contact', { type: 'contact', contact: { id, name, code } }],
    [node, 'invite', { type: 'node', node: { id, code } }],
    [recover, 'connect', { type: 'node', node: { id } }],
    [desktop, 'pair', { type: 'desktop', endpoint: id }],
  ]) {
    for (const url of [link, 'pepper://' + action + '?' + new URL(link).hash.slice(1)]) {
      assert.deepEqual(classify('  ' + url + '\n'), data.type === 'desktop' ? data : { ...data, url });
    }
  }
});

test('mixed, malformed and retired invitations never open a pairing or contact flow', () => {
  for (const url of [
    node.split('&')[0], desktop.replace('/pair', '/contact'), recover.replace('/connect', '/invite'),
    contact.replace('/contact', '/pair'), node.replace('/invite', '/connect'), node + '&id=' + id, contact + '&node=' + id, node.slice(0, -1), contact.slice(0, -1),
    desktop + '&invite=' + code, node.replace('node=', 'home='), recover + '&invite=',
    node.replace('#', '?'), contact.split('#')[0], contact.replace(/name=[^&]+/, 'name=' + code),
    'pepper://node?id=' + id, 'pepper://contact?node=' + id, 'pepper://link?link=',
  ]) assert.deepEqual(classify(url), { type: 'invalid' });
  for (const url of ['pepper://share', 'pepper://', node.replace('peppermessenger.com', 'example.org'), '']) {
    assert.deepEqual(classify(url), { type: 'other' });
  }
});

test('the app accepts the same contact fields as the fallback page and refuses unusable names', () => {
  const reordered = new URL(contact);
  reordered.hash = new URLSearchParams({ name, code, link: id }).toString();
  assert.deepEqual(classify(reordered.href).contact, { name, code, id });
  assert.throws(() => contactLink({ id }, code), /Invalid/);
  assert.throws(() => contactLink({ id, name: code }, code), /Invalid/);
});

test('only an explicit sign-in paste can interpret a bare public node ID', () => {
  assert.deepEqual(parseSignInInput('  ' + id + '\n'), classify(recover));
  assert.deepEqual(classify(id), { type: 'other' });
  for (const input of [id + '&invite=' + code, id.slice(0, 63), id.toUpperCase(), node, desktop, contact]) {
    assert.deepEqual(parseSignInInput(input), classify(input));
  }
});
