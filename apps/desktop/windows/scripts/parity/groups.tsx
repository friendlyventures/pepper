import { useEffect, type ComponentType } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import type { Group, GroupActions, Person } from '../../../../mobile/model';
import { contacts as people, history } from '../../src/Demo';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

const me = { id: 'me', name: 'Demo' };
const [river, joContact, miloMember, sasha, dani] = people;
const jo = { ...joContact, bio: 'Morning runner. Always up for a good book.' };
const milo = { ...miloMember, bio: 'Weekend hikes, film photography and coffee by the river.' };
const sky = { name: 'Sky', id: 'abcd'.repeat(16), code: 'disposable' };
const group: Group = {
  id: 'group:weekend', name: 'Weekend',
  group: { creator: me.id, members: [river, jo, milo, me] },
};
const bot: Person = { id: 'station', name: 'Weather station', bot: {
  operator: 'River Park', description: 'Local forecasts for the weekend.',
  assigned: true, accessRevision: '1', status: 'connected',
} };
const groups: GroupActions = {
  invitations: [], canCreateGroupPhoto: true, create: async () => group,
  async add() {}, async remove() {}, async rename() {}, async leave() {}, async setPhoto() {}, async respond() {},
};

function screen(destination: 'review' | 'message' | 'new' | 'requests' | 'members' | 'contact' | 'guest' | 'connect' | 'incoming' | 'add' | 'create' | 'bot' | 'grant' | 'block' | 'remove' | 'group-bot' | 'pending' | 'posting' | 'revoke') {
  const posting = destination === 'posting' || destination === 'revoke';
  const isGroup = posting || ['members', 'add', 'contact', 'guest', 'connect', 'incoming', 'remove', 'group-bot', 'pending'].includes(destination);
  const isBot = ['bot', 'grant', 'block'].includes(destination);
  const seat: Person = { ...bot, bot: { ...bot.bot!, assigned: false, status: 'new',
    posting: { grant: 'demo', destinationId: destination === 'revoke' ? 'cng_' + '1'.repeat(32) : null } } };
  const current = posting ? { ...group, group: { ...group.group, members: [me, seat] } }
    : destination === 'pending' ? { ...group, group: { ...group.group, pending: [sasha] } } : group;
  const chat = makeChat({
    account: me, groups, connection: destination === 'message' ? 'online' : 'demo',
    contacts: isGroup ? [current, river, jo, ...(destination === 'add' ? [sasha, dani] : destination === 'group-bot' ? [bot] : [])]
      : isBot ? [bot, group] : destination === 'new' || destination === 'requests' ? [] :
        destination === 'message' ? [{ ...me, name: 'Saved Messages', saved: true }, ...people, group, bot, sky] : people,
    requests: { canRequestGroupContacts: true, incoming: destination === 'requests' ? [sky] :
      destination === 'incoming' ? [{ ...milo, viaGroupName: group.name }] : [], outgoing: [],
      async invite() { return ''; }, async change() {}, add() {}, setSharing() {} },
    bots: { async block() {}, async addToGroup() {}, async setPosting() {} },
    unreadByPeer: destination === 'create' || destination === 'review' ? { jo: 1, milo: 1 } : undefined,
    messages: destination === 'connect' ? [{ id: 'sample', sender: milo.id, recipient: group.id, body: 'I can bring a camera.',
      createdAt: Date.UTC(2026, 11, 17, 15, 10), status: 'received' }] :
      isGroup || isBot ? [{ id: 'sample', sender: me.id, recipient: isBot ? bot.id : group.id,
      body: 'Are we still meeting at the pier?', createdAt: Date.UTC(2026, 11, 17, 15, 10), status: 'sent' }]
      : destination === 'create' || destination === 'review' ? history() : [],
    typingMembers: isGroup ? { [group.id]: [river.id] } : undefined,
  });
  return function GroupCase() {
    useEffect(() => {
      const clicks: string[] = [];
      if (isGroup || isBot) {
        if (window.innerWidth === 375) clicks.push('[data-peer="' + (isBot ? bot.id : group.id) + '"]');
        if (destination === 'connect') clicks.push('button.chat-portrait', '.win-peer-profile .win-action.primary');
        else clicks.push('button.chat-person');
        if (destination === 'add') clicks.push('[aria-label="Add members"]');
        if (destination === 'group-bot') clicks.push('[aria-label="Add members"]', '.win-group-picker .win-member');
        if (destination === 'pending') clicks.push('[aria-label="Cancel invite Sasha Bell"]');
        if (destination === 'contact') clicks.push('[data-member="jo"]');
        if (destination === 'guest' || destination === 'incoming') clicks.push('[data-member="milo"]');
        if (posting) clicks.push('[data-member="station"]');
        if (destination === 'revoke') clicks.push('.win-bot-profile button');
        if (destination === 'remove') clicks.push('[aria-label="Remove River Park"]');
        if (destination === 'block') clicks.push('.win-bot-profile .danger');
        if (destination === 'grant') clicks.push('.win-bot-profile button', '.win-bot-groups button');
      } else if (destination === 'message') clicks.push('.win-compose');
      else if (destination !== 'review') {
        clicks.push('.win-menu-trigger', destination === 'create' ? 'New group' : 'Contacts');
        if (destination === 'requests') clicks.push('.win-recipient-action:last-child');
      }
      let frame: number;
      function next() {
        const step = clicks[0];
        const el = step.startsWith('.') || step.startsWith('[') || step.startsWith('button.')
          ? document.querySelector<HTMLButtonElement>(step)
          : Array.from(document.querySelectorAll<HTMLButtonElement>('.win-menu button')).find(b => b.textContent?.trim() === step);
        if (el) {
          clicks.shift();
          el.click();
        }
        if (clicks.length) frame = requestAnimationFrame(next);
      }
      if (clicks.length) frame = requestAnimationFrame(next);
      return () => cancelAnimationFrame(frame);
    }, []);
    return <ChatContext.Provider value={chat}>
      <Inbox focused invitation={destination === 'review' ? sky : null} dismiss={() => {}} />
    </ChatContext.Provider>;
  };
}

export const cases: Record<string, ComponentType> = {
  'new-message-375': screen('message'), 'new-message-930': screen('message'),
  24: screen('review'), 25: screen('review'), 26: screen('new'), 27: screen('new'),
  49: screen('members'), 'group-rail-540': screen('members'), 56: screen('members'), 58: screen('add'), 59: screen('add'),
  60: screen('contact'), 61: screen('contact'), 62: screen('guest'), 63: screen('guest'),
  'group-connect-375': screen('connect'), 'group-connect-930': screen('connect'),
  'group-incoming-375': screen('incoming'), 'group-incoming-930': screen('incoming'),
  64: screen('members'), 65: screen('members'), 66: screen('members'), 67: screen('members'),
  89: screen('create'), 90: screen('create'), 99: screen('requests'), 100: screen('requests'),
  'group-bot-375': screen('group-bot'), 'group-invite-375': screen('pending'),
  'group-remove-375': screen('remove'), 'group-remove-930': screen('remove'),
  'bot-profile-375': screen('bot'), 'bot-profile-930': screen('bot'),
  'bot-block-375': screen('block'), 'bot-block-930': screen('block'),
  'bot-review-375': screen('grant'), 'bot-review-930': screen('grant'),
  'bot-posting-375': screen('posting'), 'bot-posting-930': screen('posting'),
  'bot-revoke-375': screen('revoke'), 'bot-revoke-930': screen('revoke'),
};
