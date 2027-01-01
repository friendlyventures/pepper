import { ChatContext } from '../../../../mobile/chatContext';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

const contacts = Array.from({ length: 36 }, (_, i) => ({ id: 'chat-' + i, name: 'Chat ' + String(i).padStart(2, '0') }));
const chat = makeChat({ contacts, pinned: contacts.slice(0, 3).map(c => c.id), connection: 'demo' });
const list = () => document.querySelector<HTMLElement>('.win-list')!;
const key = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

async function exercise() {
  async function settle() {
    await new Promise(requestAnimationFrame);
    await document.activeViewTransition?.finished;
  }
  if (document.querySelector('.chat-person')) {
    key('Escape');
    await settle();
  }
  // A partly visible row at the bottom is a valid click target. Revisit
  // it at a nonzero offset too, with a draft, to catch cumulative drift.
  for (const [index, offset] of [0, 143, 143].entries()) {
    list().scrollTop = offset;
    await settle();
    const bottom = list().getBoundingClientRect().bottom;
    const row = [...list().querySelectorAll<HTMLButtonElement>('button[data-peer]')].find(button => {
      const rect = button.getBoundingClientRect();
      return rect.top < bottom && rect.bottom > bottom;
    });
    if (!row) throw Error('Expected a partially visible chat');
    row.click();
    await settle();
    if (!document.querySelector('.chat-person')) throw Error('Chat did not open');
    const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    if (index === 1) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Unsent draft');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
      input.setSelectionRange(2, 6);
    }
    if (index === 2) {
      if (input.value !== 'Unsent draft' || input.selectionStart !== 2 || input.selectionEnd !== 6) {
        throw Error('Draft or its selection lost on return');
      }
      // The selected row may be offscreen when / expands a rail into search.
      const sidebar = list();
      if (sidebar) sidebar.scrollTop = 261;
      await settle();
      input.blur();
      key('/');
      await settle();
      if (!document.activeElement?.matches('.win-search input')) throw Error('Search did not focus');
      key('Escape');
      await settle();
      if (sidebar && list().scrollTop !== 261) throw Error('Search moved the sidebar');
      const draft = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
      if (draft?.value !== 'Unsent draft') throw Error('Search lost the draft');
      if (sidebar) list().scrollTop = offset;
      await settle();
    }
    key('Escape');
    await settle();
    if (list().scrollTop !== offset) throw Error(`Back changed Chats offset from ${offset} to ${list().scrollTop}`);
  }

  document.querySelector<HTMLInputElement>('.win-search input')!.focus();
  await settle();
  list().scrollTop = 0;
  await settle();
  key('Escape');
  await settle();
  if (list().scrollTop !== 143) throw Error('Search replaced the Chats scroll position');

  document.querySelector<HTMLInputElement>('.win-search input')!.blur();
  key('ArrowDown');
  await settle();
  const next = document.activeElement;
  if (!(next instanceof HTMLButtonElement && next.dataset.peer) ||
      next.getBoundingClientRect().bottom > list().getBoundingClientRect().bottom + 1) {
    throw Error('ArrowDown did not reveal the next chat');
  }

  // Cancelling at the end must not clamp the offset to the temporarily taller viewport.
  const field = document.querySelector<HTMLInputElement>('.win-search input')!;
  const settleSearch = async () => {
    await settle();
    const sidebar = list().closest('.win-sidebar')!;
    await Promise.all(sidebar.getAnimations().map(animation => animation.finished));
  };
  await settleSearch();
  list().scrollTop = list().scrollHeight;
  await settle();
  const end = list().scrollTop;
  field.focus();
  await settleSearch();
  if (document.activeElement !== field || document.querySelector('.win-filters')) {
    throw Error('Empty search must retain focus and leave space for Chats');
  }
  key('Escape');
  await settleSearch();
  if (list().scrollTop !== end) throw Error('Closing search moved the end of the list');
}

Object.assign(window, { verifySidebar: exercise });

function Sidebar() {
  return <ChatContext.Provider value={chat}>
    <Inbox focused invitation={null} dismiss={() => {}} />
  </ChatContext.Provider>;
}

export const cases = { 'sidebar-375': Sidebar, 'sidebar-540': Sidebar, 'sidebar-930': Sidebar };
