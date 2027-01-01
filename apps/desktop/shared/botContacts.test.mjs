import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.endsWith('/mobile/bots') ? specifier + '.ts' : specifier, context);
  },
});
const { botAudience, botMediaError, botVoiceComposer, groupChoices, newChatContacts, reviewPair, sameReview, deliveryCaption } = await import('./botContacts.ts');
const { botInviteFailure, botInviteRestriction } = await import('../../mobile/bots.ts');
const owner = { id: 'owner', name: 'Sam' };
const human = { id: 'human', name: 'Scout' };
const bot = { id: 'bot', name: 'Scout', bot: { operator: 'Trails', status: 'connected', assigned: true, accessRevision: 'first' } };
const group = { id: 'team', name: 'Team', group: { members: [owner], creator: owner.id } };
const chat = { account: owner, bots: {}, contacts: [group, human, bot] };

test('compose searches all eligible chats, while the directory lists people only', () => {
  const saved = { id: 'saved', name: 'Saved Messages', saved: true };
  const past = { ...human, id: 'past', deleted: true };
  const contacts = Object.freeze([group, human, past, bot, owner, saved]);
  assert.deepEqual(newChatContacts(contacts, ''), [saved, owner, human, bot, group]);
  assert.deepEqual(newChatContacts(contacts, ' SCOUT ', true), [human]);
  assert.deepEqual(newChatContacts(contacts, '', true), [owner, human]);
});

test('a bot namesake never enters the human invitation list, even with group creation access', () => {
  assert.deepEqual(newChatContacts(chat.contacts, 'scout'), [human, bot]);
  const selected = [human.id, bot.id];
  assert.deepEqual(groupChoices(chat, undefined, selected).choices, [human]);
  const eligible = { ...bot, bot: { ...bot.bot, groupCreation: 'allowed', groupCreationVersion: 1 } };
  const draft = groupChoices({ ...chat, contacts: [human, eligible] }, undefined, selected);
  assert.deepEqual(draft.choices, [human, eligible]);
  assert.deepEqual(draft.members, [human.id]);
  const picker = groupChoices(chat, group, selected);
  assert.deepEqual(picker.choices, [human, bot]);
  assert.deepEqual(picker.members, [human.id]);
  assert.equal(picker.count, 2);
  const history = { ...bot, bot: { ...bot.bot, assigned: false } };
  assert.deepEqual(newChatContacts([history], ''), []);
});

test('a private review fails closed on a changed operator, lost assignment, permissions or membership', () => {
  const choice = reviewPair(chat, bot.id, group.id);
  const updated = (person, target = group) => reviewPair({ ...chat, contacts: [target, person] }, bot.id, group.id);
  const change = patch => ({ ...bot, bot: { ...bot.bot, ...patch } });
  assert.ok(sameReview(choice, updated(change({ status: 'offline' }))));
  for (const changeTo of [{ operator: 'Someone else' }, { accessRevision: 'new' }, { accessRevision: undefined }, { blocked: true }, { assigned: false }]) {
    assert.equal(sameReview(choice, updated(change(changeTo))), false);
  }
  for (const changeTo of [{ creator: human.id }, { pending: [bot] }, { members: [owner, bot] }]) {
    assert.equal(sameReview(choice, updated(bot, { ...group, group: { ...group.group, ...changeTo } })), false);
  }
});

test('both existing-group entry points require current group access and the same reviewed roster', () => {
  const target = { ...group, group: { ...group.group, botAdditionRevision: 'view' } };
  const hosted = { ...bot, bot: { ...bot.bot, profileVersion: 2, groupCreationVersion: 2, groupCreation: 'approve' } };
  const assigned = { ...bot, bot: { ...bot.bot, groupCreationVersion: 2, groupCreation: 'allowed' } };
  const picker = (contact, room = target) => ({ ...chat, contacts: [room, contact] });
  const pair = (contact, room) => reviewPair(picker(contact, room), bot.id, group.id);
  const shown = contact => groupChoices(picker(contact), target, []).choices;
  assert.deepEqual(shown(hosted), [hosted]);
  assert.deepEqual(shown(assigned), [assigned]);
  for (const invalid of [bot, { ...bot, bot: { ...assigned.bot, groupCreation: 'approve' } },
    { ...bot, bot: { ...hosted.bot, groupCreationVersion: 3 } }, { ...bot, bot: { ...hosted.bot, pilot: true } }]) {
    assert.deepEqual(shown(invalid), []);
    assert.equal(pair(invalid), undefined);
  }
  assert.match(botInviteRestriction(bot, [target], owner.id), /operator/);
  assert.equal(botInviteRestriction(bot, [group], owner.id), undefined);
  assert.equal(botInviteRestriction(hosted, [target], owner.id), undefined);
  const choice = pair(hosted);
  assert.ok(sameReview(choice, pair(hosted)));
  for (const revision of ['other', undefined]) {
    assert.equal(sameReview(choice, pair(hosted, { ...target, group: { ...target.group, botAdditionRevision: revision } })), false);
  }
  assert.equal(sameReview(choice, pair({ ...hosted, bot: { ...hosted.bot, groupCreation: 'allowed' } })), false);
  assert.equal(sameReview(choice, pair(assigned)), false);
  assert.match(botInviteFailure(409, false, true), /Edit access/);
  assert.match(botInviteFailure(409, false, false), /operator/);
});

test('the privacy notice follows identity-backed mentions and replies in a group with namesakes', () => {
  const room = { ...group, group: { ...group.group, members: [owner, human, bot] } };
  assert.equal(botAudience(room, { reply: { sender: human.id }, mentions: [{ id: human.id }] }), undefined);
  assert.match(botAudience(room, { mentions: [{ id: bot.id }] }), /outside Pepper/);
  assert.match(botAudience(room, { reply: { sender: bot.id } }), /receives this text/);
});

test('only a current owner grant permits a single photo, with or without a caption', () => {
  const eligible = { ...bot, bot: { ...bot.bot, ownerPhotos: true } };
  const draft = { text: '', images: [{ jpeg: 'photo' }], botPhotoRevision: 'first' };
  assert.equal(botAudience(eligible, draft), 'Photos go to Scout.');
  assert.equal(botMediaError(eligible, draft), undefined);
  assert.equal(botMediaError(eligible, { ...draft, text: 'What is this?' }), undefined);
  for (const peer of [bot, human, group, { ...eligible, bot: { ...eligible.bot, accessRevision: 'second' } }]) {
    assert.ok(botMediaError(peer, draft));
  }
  for (const patch of [{ botPhotoRevision: undefined }, { attachment: {} }, { images: [{}, {}] },
    { images: [{ kind: 'gif' }] }, { images: [{ kind: 'video' }] }]) {
    assert.ok(botMediaError(eligible, { ...draft, ...patch }));
  }
  assert.equal(botMediaError(human, { images: [{}, {}] }), undefined);
  assert.equal(botMediaError(bot, { text: 'hello' }), undefined);
});

test('a bot voice draft stays bound to its original owner grant', () => {
  const home = { ...bot, name: 'Pepper Home', bot: { ...bot.bot, ownerVoice: true } };
  const draft = { text: '', attachment: { kind: 'voice' }, botVoiceRevision: 'first' };
  assert.equal(botMediaError(home, draft), undefined);
  assert.equal(botVoiceComposer(home, draft, false, false).invalidVoice, false);
  assert.match(botAudience(home, draft), /Pepper Home receives this recording/);
  for (const change of [{ ownerVoice: false, ownerPhotos: true }, { accessRevision: 'new' }, { blocked: true }, { assigned: false }]) {
    const updated = { ...home, bot: { ...home.bot, ...change } };
    assert.ok(botMediaError(updated, draft));
    assert.ok(botVoiceComposer(updated, draft, false, false).invalidVoice);
  }
  for (const recipient of [human, group, { ...home, saved: true }]) assert.ok(botMediaError(recipient, draft));
  assert.ok(botMediaError(home, { ...draft, text: 'Caption' }));
  assert.ok(botMediaError(home, { ...draft, attachment: { kind: 'file' } }));
  assert.ok(botMediaError(home, { ...draft, botVoiceRevision: undefined }));
  assert.equal(botMediaError(human, { attachment: { kind: 'voice' } }), undefined);
});

test('bot delivery distinguishes pending and expired sends without showing human read receipts', () => {
  assert.equal(deliveryCaption(bot, { status: 'queued' }, 'Sending'), 'Sending');
  assert.equal(deliveryCaption(bot, { status: 'saved' }, 'Sent'), 'Sent');
  assert.equal(deliveryCaption(bot, { status: 'sent' }, 'Delivered'), 'Sent');
  assert.equal(deliveryCaption(bot, { status: 'delivered' }, 'Delivered'), 'Delivered');
  assert.equal(deliveryCaption(bot, { status: 'read' }, 'Read'), 'Delivered');
  assert.equal(deliveryCaption(bot, { status: 'failed', submissionId: 'retry' }, 'Not sent'), 'Not sent');
  assert.equal(deliveryCaption(bot, { status: 'failed' }, 'Not sent'), 'Delivery expired or cancelled');
  assert.equal(deliveryCaption(human, { status: 'read' }, 'Read'), 'Read');
});
