import { useEffect, useState, type ComponentType } from 'react';
import { useAppearance } from '../../../../mobile/appearance';
import { ChatContext } from '../../../../mobile/chatContext';
import { contacts, history } from '../../src/Demo';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

const now = new Date().setHours(10, 8, 0, 0);
const saved = { id: 'me', name: 'Saved Messages', saved: true };

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function Shell({ id }: { id: string }) {
  const { setMode } = useAppearance();
  const pins = id === '93' || id === '94' || id.startsWith('pin-');
  const notes = id === '101' || id === '102';
  const [chat] = useState(() => makeChat({
    connection: 'demo', contacts: notes ? [...contacts, saved] : contacts,
    messages: notes ? [...history(now), {
      id: 'note', sender: 'me', recipient: 'me', createdAt: now - 17 * 60_000,
      body: 'Record a quick note.', status: 'read',
    }] : history(now),
    pinned: pins ? ['river', 'jo'] : [],
    pinsAsRows: id.startsWith('pin-rows-'),
    typing: id.startsWith('pin-') ? ['river'] : [],
    unreadByPeer: { jo: 1, milo: 1 },
  }));
  useEffect(() => {
    setMode(id === '5' ? 'dark' : 'light');
    const get = (selector: string) => document.querySelector<HTMLElement>(selector);
    const shortcut = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true }));
    const frame = requestAnimationFrame(() => {
      if (pins || id === '71') {
        if (get('.chat-person')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      } else if (id === '88') get('.win-menu-trigger')!.click();
      else if (id === '106') type(document.querySelector('.win-search input')!, 'Jo');
      else if (notes) get('[data-peer="me"]')!.click();
      else if (id !== '70' && !get('.chat-person')) get('[data-peer="river"]')!.click();
    });
    // Let the narrow pane enter before interacting with the transcript.
    const next = setTimeout(() => {
      if (id === '4') type(document.querySelector('textarea[aria-label="Message"]')!, 'I’ll bring a drink.\nSee you there.');
      if (id === '95') get('.chat-person')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      if (id.startsWith('quick-')) shortcut('k');
      if (['103', '104', '105'].includes(id) || id.startsWith('list-')) {
        shortcut('f');
        requestAnimationFrame(() => type(document.querySelector('.win-chat-search input')!, 'the'));
      }
    }, 250);
    const expand = setTimeout(() => {
      if (id.startsWith('list-')) get('.win-chat-nav [aria-expanded=false]')!.click();
    }, 520);
    return () => { cancelAnimationFrame(frame); clearTimeout(next); clearTimeout(expand); };
  }, [id, pins, notes, setMode]);
  return <ChatContext.Provider value={chat}>
    <Inbox focused invitation={null} dismiss={() => {}} />
  </ChatContext.Provider>;
}

export const cases: Record<string, ComponentType> = Object.fromEntries([
  '1', '2', '3', '4', '5', '70', '71', '88', '93', '94', '95', '101', '102', '103', '104', '105', '106',
  'quick-375', 'quick-930', 'list-375', 'pin-typing-375', 'pin-rows-375', 'pin-rows-930',
].map(id => [id, () => <Shell id={id} />]));
