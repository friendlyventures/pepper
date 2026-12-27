import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { contactLink } from '../../mobile/contactLink.ts';
import { connectLink, nodeLink } from '../../mobile/nodeLink.ts';

registerHooks({
  resolve(specifier, context, next) {
    return next(/\/(contactLink|nodeLink|invitationLink)$/.test(specifier) ? specifier + '.ts' : specifier, context);
  },
});
const { restoreContact, saveContact, reviewLifetime } = await import('./pendingContact.ts');
const { contactInput, emptyLinks, receiveInvitation, reviewSignIn, reviewContact } = await import('./invitations.ts');
const { contactMessage, nodeMessage } = await import('../../mobile/invitationLink.ts');
const person = { id: 'a'.repeat(64), name: 'Fran + 李' };
const code = 'X'.repeat(43);
const contact = contactLink(person, code);
const node = nodeLink({ id: 'b'.repeat(64), code });
const native = (url, kind) => 'pepper://' + kind + '?' + url.split('#')[1];

test('desktop review never submits a protected contact link as an ordinary request after sign-in', () => {
  const account = { id: 'b'.repeat(64), name: 'Kit' };
  const requests = { incoming: [], outgoing: [] };
  const link = contactLink({ ...person, protected: true }, code);
  for (const value of [link, native(link, 'contact'), contactMessage(link)]) {
    const initial = receiveInvitation(emptyLinks, value, 'signIn').invitation;
    const saved = saveContact(initial, Date.now() + 60000, account.id);
    const { invitation } = restoreContact(saved, account.id);
    for (const pin of ['', '12345', '1234567', '12345x']) {
      const review = reviewContact(invitation, account, [], requests, pin);
      assert.equal(review.action, 'code');
      assert.equal(review.change, undefined);
    }
    assert.deepEqual(reviewContact(invitation, account, [], requests, '004321').change,
      { action: 'requestProtected', peer: person.id, name: person.name, code, pin: '004321' });
    assert.equal(receiveInvitation({ ...emptyLinks, invitation }, contact, 'signedIn').invitation.protected, true);
  }
});

test('a desktop can sign in and review a contact from separate links in either order', () => {
  for (const links of [[contact, node], [native(node, 'invite'), native(contact, 'contact')], [contactMessage(contact), nodeMessage(node)]]) {
    const state = links.reduce((current, value) => receiveInvitation(current, value, 'signIn'), emptyLinks);
    assert.deepEqual(state.invitation, { ...person, code });
    assert.deepEqual(state.node, { id: 'b'.repeat(64), code });
    assert.equal(state.notice, '');
    assert.strictEqual(receiveInvitation(state, contact, 'signIn'), state);
    const other = contactLink({ ...person, id: 'c'.repeat(64) }, code);
    for (const later of [other, nodeLink({ id: 'c'.repeat(64), code })]) {
      const kept = receiveInvitation(state, later, 'signIn');
      assert.strictEqual(kept.invitation, state.invitation);
      assert.strictEqual(kept.node, state.node);
      assert.match(kept.notice, /reviewing/);
    }
  }
});

test('signed-in links never change nodes and malformed links never offer onboarding', () => {
  for (const link of [contact, native(contact, 'contact')]) {
    assert.deepEqual(contactInput(link).contact, { ...person, code });
    assert.equal(receiveInvitation(emptyLinks, link, 'demo').invitation, null);
  }
  for (const [link, message] of [
    [node, /Share my contact/],
    [native(connectLink(person.id), 'connect'), /already signed in/],
    [contact + '&invite=' + code, /Invalid/],
    [native(node, 'invite') + '&name=Fran', /Invalid/],
    ['pepper://pair?link=' + person.id, /phone/],
  ]) {
    const result = receiveInvitation(emptyLinks, link, 'signedIn');
    assert.equal(result.node, null);
    assert.equal(result.invitation, null);
    assert.match(result.notice, message);
    assert.equal(contactInput(link).error, result.notice);
  }
});

test('public ID is accepted only in manual sign-in and never becomes an invitation', () => {
  const pending = receiveInvitation(emptyLinks, contact, 'signIn');
  const id = 'b'.repeat(64);
  for (const input of [id, connectLink(id), native(connectLink(id), 'connect')]) {
    const next = reviewSignIn(pending, input);
    assert.deepEqual(next.node, { id });
    assert.equal(next.invitation, pending.invitation);
    assert.equal(receiveInvitation(next, node, 'signIn').node, next.node);
  }
  assert.equal(receiveInvitation(emptyLinks, id, 'signIn').node, null);
  assert.match(contactInput(node, id).error, /already on this node/);
  for (const input of [node.split('&')[0], connectLink(id) + '&invite=' + code,
    'https://peppermessenger.com/pair#link=' + id, 'pepper://node?node=' + id]) {
    assert.equal(reviewSignIn(pending, input).node, null);
  }
});

test('interrupted contact review restores only for the same account and original deadline', () => {
  const now = Date.now();
  const expiresAt = now + reviewLifetime;
  const account = 'iroh://' + 'b'.repeat(64);
  const invitation = { ...person, code };
  const saved = saveContact(invitation, expiresAt, account);
  assert.deepEqual(restoreContact(saved, account, now + 1000), { invitation, expiresAt });
  assert.equal(restoreContact(saved, undefined, now), undefined);
  assert.equal(restoreContact(saved, 'iroh://' + person.id, now), undefined);
  assert.equal(restoreContact(saved, account, expiresAt), undefined);
  assert.equal(restoreContact(JSON.stringify({ url: node, account, expiresAt }), account, now), undefined);
  const firstRun = saveContact(invitation, expiresAt);
  assert.deepEqual(restoreContact(firstRun, undefined, now)?.invitation, invitation);
  assert.equal(restoreContact(firstRun, account, now), undefined);
});

test('review uses known identities and does not duplicate a pending request', () => {
  const account = { id: 'b'.repeat(64), name: 'Kit' };
  const invite = { ...person, name: 'Different name', code };
  const requests = { incoming: [], outgoing: [] };
  const review = reviewContact(invite, account, [], requests);
  assert.equal(review.person.code, undefined);
  assert.deepEqual(review.change, { action: 'request', peer: invite.id, name: invite.name, code });
  const incoming = reviewContact(invite, account, [], { ...requests, incoming: [person] });
  assert.deepEqual(incoming.change, { action: 'approve', peer: person.id });
  assert.equal(incoming.person, person);
  assert.equal(reviewContact(invite, account, [], { ...requests, outgoing: [person] }).action, 'done');
  assert.equal(reviewContact(invite, person, [], requests).action, 'done');
  assert.equal(reviewContact(invite, account, [person], requests).action, 'chat');
});
