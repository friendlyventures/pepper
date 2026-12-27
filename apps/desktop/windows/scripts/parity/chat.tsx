import { useEffect, useState, type ComponentType } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import type { Message, Person } from '../../../../mobile/model';
import { contacts, history } from '../../src/Demo';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

const [river, joContact, milo] = contacts;
const group = 'group:weekend';

function fixture(id: number) {
  const inGroup = id >= 36 && id <= 69;
  const scroll = id >= 36 && id <= 43;
  const me = { id: 'me', name: 'Demo' };
  const jo: Person = { ...joContact };
  if (scroll) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ed2014';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    jo.photo = canvas.toDataURL('image/jpeg').split(',')[1];
  }
  const members = [river, jo, milo];
  const weekend = { id: group, name: 'Weekend', group: { creator: me.id, members: [...members, me] } };
  const now = Date.now();
  const phrases = ['OK', 'By the river', 'Meet here', 'After lunch at the park', 'Bring a picnic'];
  const messages: Message[] = scroll ? Array.from({ length: 48 }, (_, i) => ({
    id: 'jo' + i, recipient: group, sender: jo.id, createdAt: now - (50 - i) * 1000, status: 'received',
    body: (i + 1) + '. ' + phrases[i % phrases.length],
  })) : [];
  messages.push(
    { id: 'ask', recipient: group, sender: river.id, createdAt: now - 2000, body: 'Jo, can we meet at the pier?',
      status: 'received', mentions: [{ id: jo.id, start: 0, length: 2 }] },
    { id: 'reply', recipient: group, sender: me.id, createdAt: now - 1000, body: 'Sounds good, River',
      status: 'sent', mentions: [{ id: river.id, start: 13, length: 5 }] },
  );
  return makeChat({
    connection: 'demo', contacts: inGroup ? [weekend, jo, river] : contacts, messages: inGroup ? messages : history(),
    typing: inGroup ? [group] : [], typingMembers: { [group]: members.slice(0, scroll ? 1 : id === 69 ? 3 : 2).map(p => p.id) },
    unreadByPeer: inGroup ? {} : { jo: 1, milo: 1 },
    async deleteMessage() {}, async editMessage() {}, async forward() {}, sendPhotos: () => [],
    sendAttachment() { throw new Error('No real file sends in screenshot fixtures'); },
  });
}

// A plausible-looking capture of the underlying chat is still a failed test.
function verify(id: number) {
  const selector = id === 30 || id === 31 ? '[aria-label="Cancel edit"]' :
    id === 97 || id === 98 ? '[aria-label="Cancel reply"]' :
    id === 22 || id === 23 ? '.chat-attach-choices[open]' :
    id === 28 || id === 29 ? '.chat-confirm[open]' :
    id === 50 || id === 57 ? '.chat-member[open]' :
    id === 44 || id === 51 ? '.chat-suggestions [role=option]' :
    [46, 48, 53, 55].includes(id) ? '.chat-token-layer span' : undefined;
  if (selector && !document.querySelector(selector)?.checkVisibility()) throw new Error('Missing ' + selector);
  const count = id === 42 || id === 43 ? 1 : id === 68 ? 2 : id === 69 ? 3 : 0;
  if (count) {
    const heads = document.querySelectorAll('.chat-typing-people > div');
    if (heads.length !== count || !document.querySelector('.chat-typing')?.checkVisibility()) {
      throw new Error('Expected ' + count + ' group typing avatars');
    }
  }
}

function screen(id: number) {
  return function Chat() {
    const [chat] = useState(() => fixture(id));
    useEffect(() => {
      const get = (s: string) => document.querySelector<HTMLElement>(s)!;
      if (!get('.chat-person')) get('[data-peer="' + chat.contacts[0].id + '"]').click();
      let frame = 0;
      let position: number | undefined;
      const timer = setTimeout(() => {
        if (id === 22 || id === 23) return get('.chat-attach').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        if ([36, 37, 40, 41].includes(id)) {
          const scroll = get('.chat-scroll');
          if (id === 36 || id === 40) scroll.scrollTop -= 390;
          position = scroll.scrollTop;
          get('button.chat-portrait').click();
          const back = () => {
            const button = get('.win-peer-profile header button');
            if (!button) {
              frame = requestAnimationFrame(back);
              return;
            }
            button.click();
            frame = 0;
          };
          frame = requestAnimationFrame(back);
        } else if (id === 50 || id === 57) {
          get('.chat-mention').click();
        } else if ([44, 46, 48, 51, 53, 55].includes(id)) {
          const input = get('.chat-entry textarea');
          input.focus();
          const text = id === 46 || id === 53 ? 'Thanks @Jo' : id === 48 || id === 55 ? '@Milo' : '@';
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          if (text !== '@') requestAnimationFrame(() => {
            if (text === '@Milo') get('.chat-suggestions [role=option]').click();
            else input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
          });
        } else if ([28, 29, 30, 31, 97, 98].includes(id)) {
          const editing = id === 30 || id === 31;
          const last = Array.from(document.querySelectorAll(editing ? '.chat-row[data-mine="true"] .chat-bubble' : '.chat-bubble')).at(-1)!;
          last.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }));
          requestAnimationFrame(() => {
            if (editing || id >= 97) {
              const action = editing ? 'Edit message' : 'Reply';
              const buttons = document.querySelectorAll<HTMLButtonElement>('dialog[open] .chat-actions button');
              return Array.from(buttons).find(button => button.textContent?.trim() === action)!.click();
            }
            get('.chat-select').click();
            requestAnimationFrame(() => get('[aria-label="Delete selected messages"]').click());
          });
        }
      }, 235);
      const check = setTimeout(() => {
        verify(id);
        if (position !== undefined && (frame || get('.win-peer-profile') || Math.abs(get('.chat-scroll').scrollTop - position) > 1)) {
          throw new Error('Profile return failed to restore transcript position');
        }
      }, 675);
      return () => { clearTimeout(timer); clearTimeout(check); cancelAnimationFrame(frame); };
    }, [chat]);
    return <ChatContext.Provider value={chat}>
      <Inbox focused invitation={null} dismiss={() => {}}/>
    </ChatContext.Provider>;
  };
}

export const cases: Record<string, ComponentType> = {};
for (const id of [22, 23, 28, 29, 30, 31, 36, 37, 40, 41, 42, 43, 44, 46, 48, 50, 51, 53, 55, 57, 68, 69, 97, 98]) {
  cases[id] = screen(id);
}
