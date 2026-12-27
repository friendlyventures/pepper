import assert from 'node:assert/strict';
import test from 'node:test';
import { groupMemberProfile } from '../groups.ts';
import { groupContactState, describeRequest } from '../groupContact.ts';

test('a shared roster permits one request, and only an approved direct contact unlocks chat', () => {
  const me = { id: 'a', name: 'A' };
  const member = { id: 'b', name: 'B' };
  const group = { id: 'group:1', name: 'Team', group: { members: [me, member] } };
  const requests = { canRequestGroupContacts: true, incoming: [], outgoing: [] };
  const state = (changes = {}) => groupContactState({ group, member, self: me.id, contacts: [group], requests, ...changes });
  assert.equal(state({ requests: { incoming: [], outgoing: [] } }), 'unavailable');
  assert.equal(state(), 'request');
  requests.outgoing.push(member);
  assert.equal(state(), 'outgoing');
  requests.incoming.push(member);
  assert.equal(state(), 'incoming');
  assert.equal(state({ contacts: [group, member] }), 'contact');
  assert.equal(state({ member: me }), 'unavailable');
  const pending = { ...member, viaGroup: group.id, viaGroupName: 'spoofed' };
  assert.equal(describeRequest(pending, [group]).viaGroupName, 'Team');
  for (const members of [[me], [member], [me, { ...member, bot: {} }], [me, { ...member, deleted: true }]]) {
    group.group.members = members;
    assert.equal(state(), 'unavailable');
  }
  assert.deepEqual(describeRequest(pending, [group]), member);
});

test('member navigation distinguishes self, direct contacts and group-only identities by current membership', () => {
  const account = { id: 'me', name: 'Alex' };
  const direct = { id: 'one', name: 'Eric' };
  const other = { id: 'two', name: 'Eric' };
  const chat = { account, contacts: [{ ...account, saved: true }, direct] };
  const group = { id: 'group:g', name: 'Team', group: {
    members: [account, direct, other], pending: [{ id: 'invite', name: 'New' }],
  } };
  assert.deepEqual(groupMemberProfile(group, account.id, chat), { kind: 'self', person: account });
  assert.deepEqual(groupMemberProfile(group, direct.id, chat), { kind: 'contact', person: direct });
  assert.equal(groupMemberProfile(group, other.id, chat).kind, 'member');
  assert.equal(groupMemberProfile(group, 'invite', chat), undefined);
  group.group.members.splice(1, 1);
  assert.equal(groupMemberProfile(group, direct.id, chat), undefined);
});
