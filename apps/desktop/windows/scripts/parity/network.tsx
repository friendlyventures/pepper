import { useState } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import { history } from '../../src/Demo';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

const now = Date.now();
const river = { id: 'river', name: 'River Park' };
const sample = history(now).filter(m => m.sender === river.id || m.recipient === river.id);
const messages = Array.from({ length: 6 }, (_, page) => sample.map(m => ({
  ...m, id: page + m.id, createdAt: m.createdAt - (5 - page) * 3_600_000,
}))).flat();
const pending = { id: 'queued', body: 'I’ll be there at nine.', sender: 'me', recipient: 'river', createdAt: now, status: 'queued' as const };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, error: string) {
  const deadline = performance.now() + 5000;
  while (!condition()) {
    if (performance.now() > deadline) throw Error(error);
    await delay(25);
  }
}

function Network({ empty = false }) {
  const [chat, update] = useState(() => makeChat({
    connection: empty ? 'offline' : 'online', contacts: empty ? [] : [river],
    messages: empty ? [] : [...messages, pending],
  }));
  Object.assign(window, { verifyNetwork: async () => {
    let wakes = 0;
    const reconnect = () => { wakes++; };
    const step = (connection: typeof chat.connection) => update(previous => ({ ...previous, reconnect, connection }));
    const find = (s: string) => document.querySelector<HTMLElement>(s)!;
    if (empty) {
      step('offline');
      await waitFor(() => !!find('.win-list button.win-more'), 'Missing reconnect on cold inbox');
      if (find('.win-list').textContent?.includes('No chats yet')) throw Error('Cold cache looked empty');
      if (find('.win-chat-heading h2').textContent !== 'Offline') throw Error('Missing offline status above Chats');
      find('.win-list button.win-more').click();
      if (wakes !== 1) throw Error('Missing list reconnect');
      return;
    }
    find('[data-peer=river]').click();
    await waitFor(() => !!find('textarea[aria-label=Message]'), 'Missing draft field');
    await document.activeViewTransition?.finished;
    const draft = find('textarea[aria-label=Message]') as HTMLTextAreaElement;
    draft.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'Save this draft');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    await delay(100);
    const scroll = find('.chat-scroll');
    scroll.scrollTop -= 102;
    const y = scroll.scrollTop;
    const height = find('.chat-head').getBoundingClientRect().height;
    const check = () => {
      if (draft !== document.activeElement || draft.value !== 'Save this draft' || y !== scroll.scrollTop ||
        find('.chat-head').getBoundingClientRect().height !== height) throw Error('Reconnect moved the conversation');
    };
    const reconnecting = () => find('.chat-identity small')?.textContent === 'Reconnecting…';
    step('offline');
    await waitFor(reconnecting, 'Missing connection status');
    check();
    find('.chat-status.win-pending').click();
    if (wakes !== 1) throw Error('Missing message reconnect');
    step('online');
    await waitFor(() => !find('.chat-identity small'), 'Stale connection status');
    check();
    step('offline');
    await waitFor(reconnecting, 'Missing status on second disconnect');
    check();
    if (!y) throw Error('Expected a nonzero scroll offset');
    scroll.scrollTop = scroll.scrollHeight;
    await delay(180);
    if (!find('.win-pending strong')?.checkVisibility()) throw Error('Reconnect action missing');
  } });
  return <ChatContext.Provider value={chat}><Inbox focused invitation={null} dismiss={() => {}} /></ChatContext.Provider>;
}

export const cases = {
  'network-375': Network, 'network-930': Network, 'network-cold-375': () => <Network empty/>,
};
