import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { contactLink } from '../contactLink.ts';
import { connectLink, nodeLink } from '../nodeLink.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('./') && !specifier.endsWith('.ts') ? specifier + '.ts' : specifier, context);
  },
});
const { receiveInvitation, noInvitation } = await import('../mobileInvitation.ts');
const { contactMessage, nodeMessage } = await import('../invitationLink.ts');
hooks.deregister();

const id = 'ac'.repeat(32);
const code = 'b_-'.repeat(14) + 'A';
const contact = contactLink({ id, name: 'Ann & Jo' }, code);
const join = nodeLink({ id, code });
const recover = connectLink(id);
const desktop = 'pepper://pair?link=' + id;
const paired = { paired: true, reviewing: false, demo: false };
const onboarding = { ...paired, paired: false };

test('pasting a shared message preserves its purpose and keeps the invite out of the download URL', () => {
  const request = contactMessage(contact);
  const invitation = nodeMessage(join);
  assert.equal(request, 'Come chat with me on Pepper!\n' + contact);
  assert.equal(invitation.split('\n')[0], 'Come join me on Pepper! I’ve set up a place for us.');
  assert.ok(invitation.split('\n').includes('Get the app at https://peppermessenger.com/download'));
  for (const separator of ['\n', '\r\n', ' ', '']) {
    assert.equal(receiveInvitation(noInvitation, request.replaceAll('\n', separator), paired).invitation.value, contact);
    assert.equal(receiveInvitation(noInvitation, invitation.replaceAll('\n', separator), onboarding).node, join);
  }
  assert.equal(receiveInvitation(noInvitation, invitation, paired).node, '');
  assert.throws(() => nodeMessage(recover));
  assert.throws(() => contactMessage(join));
  for (const message of [request.replace(contact, join), invitation.replace(join, contact), request + '\n' + join,
    invitation.replace('peppermessenger.com', 'example.org'), invitation.replace(join, recover)]) {
    const result = receiveInvitation(noInvitation, message, onboarding);
    assert.equal(result.invitation, null);
    assert.equal(result.node, '');
  }
});

test('only public HTTPS links are shared, including for a maximum-length display name', () => {
  const longContact = contactLink({ id, name: '🐋'.repeat(25) }, code);
  const request = contactMessage(longContact);
  assert.equal(receiveInvitation(noInvitation, request, onboarding).invitation.value, longContact);
  assert.throws(() => contactMessage('pepper://contact?' + new URL(contact).hash.slice(1)));
  assert.throws(() => nodeMessage('pepper://invite?' + new URL(join).hash.slice(1)));
});

test('paired phones review contact links and distinguish joining, recovery and broken invitations', () => {
  for (const url of [contact, 'pepper://contact?' + new URL(contact).hash.slice(1)]) {
    const opened = receiveInvitation(noInvitation, url, paired);
    assert.deepEqual(opened.invitation, { type: 'contact', value: url });
    assert.equal(opened.notice, '');
    assert.equal(opened.node, '');
  }
  assert.match(receiveInvitation(noInvitation, join, paired).notice, /Share my contact/);
  assert.match(receiveInvitation(noInvitation, join, { ...paired, nodeId: id }).notice, /already on this node/);
  assert.match(receiveInvitation(noInvitation, recover, paired).notice, /recovery/);
  for (const url of [join.slice(0, -2), contact + '&node=' + id, desktop + '&extra=1', contact.split('#')[0]]) {
    for (const session of [paired, onboarding]) {
      const result = receiveInvitation(noInvitation, url, session);
      assert.match(result.notice, /invalid/i);
      assert.equal(result.invitation, null);
      assert.equal(result.node, '');
    }
  }
});

test('an open sheet accepts its intended link once, without replacing a different review or typed input', () => {
  for (const [type, url, value, other] of [['desktop', desktop, id, contact], ['contact', contact, contact, desktop]]) {
    const open = { ...noInvitation, invitation: { type, value: '' } };
    const filled = receiveInvitation(open, url, paired);
    assert.deepEqual(filled.invitation, { type, value });
    assert.deepEqual(receiveInvitation(filled, url, paired), filled);
    for (const next of [other, url.replace(id, 'ba'.repeat(32))]) {
      const result = receiveInvitation(filled, next, paired);
      assert.deepEqual(result.invitation, filled.invitation);
      assert.ok(result.notice);
    }
  }
  const typing = { ...noInvitation, invitation: { type: 'contact', value: 'partial' } };
  assert.equal(receiveInvitation(typing, contact, paired).invitation.value, 'partial');
});

test('onboarding retains a contact during sign-in, protects the current node and never queues desktop approval', () => {
  const waiting = receiveInvitation(noInvitation, contact, onboarding);
  assert.equal(waiting.invitation.value, contact);
  assert.equal(waiting.node, '');
  assert.deepEqual(receiveInvitation(waiting, desktop, onboarding).invitation, waiting.invitation);
  assert.equal(receiveInvitation(noInvitation, desktop, onboarding).invitation, null);
  const joining = receiveInvitation(waiting, join, onboarding);
  assert.equal(joining.node, join);
  const duringJoin = receiveInvitation(receiveInvitation(noInvitation, join, onboarding), contact, onboarding);
  assert.match(duringJoin.notice, /after sign-in/);
  assert.equal(duringJoin.node, join);
  assert.deepEqual(duringJoin.invitation, waiting.invitation);
  assert.deepEqual(joining.invitation, waiting.invitation);
  assert.deepEqual(receiveInvitation(joining, join, onboarding), joining);
  for (const url of [contact, join]) {
    const parsed = new URL(url);
    const native = 'pepper:/' + parsed.pathname + '?' + parsed.hash.slice(1);
    assert.equal(receiveInvitation(joining, native, onboarding), joining);
  }
  assert.equal(receiveInvitation(joining, recover, onboarding).node, join);
  assert.equal(receiveInvitation(noInvitation, join, { ...onboarding, reviewing: true }).node, '');
  assert.deepEqual(receiveInvitation(waiting, 'pepper://share', onboarding), waiting);
});
