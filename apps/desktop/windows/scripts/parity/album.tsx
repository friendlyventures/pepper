import { useEffect, useState, type ComponentType } from 'react';
import { flushSync } from 'react-dom';
import { albumIds } from '../../../../mobile/albums';
import { ChatContext } from '../../../../mobile/chatContext';
import type { Message } from '../../../../mobile/model';
import { setShowTimestamps } from '../../../../mobile/showTimestamps';
import { contacts, history } from '../../src/Demo';
import { Gallery } from '../../src/chatPhotos';
import { ForwardDialog } from '../../src/ForwardDialog';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';
import river from './river.jpg?inline';
import bars from './bars.mp4?inline';

const image = { width: 480, height: 320 };
function album(): Message[] {
  const now = Date.now();
  const ids = albumIds([image, image], () => 'd9035266-543c-4270-8448-c9664d186c72')!;
  return ids.map((id, i) => ({
    id, image, sender: 'river', recipient: 'me', status: 'received', createdAt: now - i,
    body: i ? 'Sunset at the river' : '', reactions: { mine: i ? '🔥' : '👍' },
    captionReactions: i ? { theirs: '😍' } : undefined,
  }));
}

function Screen({ id, action }: { id: number; action?: 'forward' | 'zoom' | 'video' | 'gif' | 'draft' }) {
  const step = id >= 13 && id <= 19 ? id - 7 : id;
  const [photos] = useState(() => {
    const photos = album();
    if (action === 'video' || action === 'gif') photos[0].image = { kind: action, width: 32, height: 24 };
    return photos;
  });
  const [chat] = useState(() => makeChat({
    connection: 'demo', contacts, sendPhotos: () => [],
    messages: [...history(), ...(step >= 32 ? [] : [...photos].reverse())],
    loadImage: async message => message.image?.kind ? bars : river, async forward() {}, async deleteMessage() {},
  }));
  const [gallery, show] = useState(step === 10);
  useEffect(() => {
    setShowTimestamps(step < 20);
    if (!document.querySelector('.chat-person')) document.querySelector<HTMLButtonElement>('[data-peer=river]')!.click();
    const timer = setTimeout(() => {
      if (step === 11) {
        const scroll = document.querySelector<HTMLElement>('.chat-scroll')!;
        const offset = scroll.scrollTop;
        const composer = document.querySelector<HTMLTextAreaElement>('.chat-compose textarea')!;
        const photo = document.querySelector<HTMLButtonElement>('.chat-slide:not([inert]) [aria-label="Open photo"]')!;
        if (action === 'draft') {
          composer.focus();
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Unsent draft');
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          composer.setSelectionRange(2, 6);
          // click() alone skips Chromium's default focus transfer on mouse down.
          if (photo.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))) photo.focus();
        }
        photo.click();
        setTimeout(() => {
          if (!document.querySelector('.chat-dialog[open]')) throw Error('Album did not open gallery');
          if (action === 'draft') {
            // The fixture denies fullscreen, matching the state after a system exit.
            const stage = document.querySelector<HTMLElement>('.chat-viewer-stage')!;
            flushSync(() => document.dispatchEvent(new Event('fullscreenchange')));
            if (!stage.isConnected) throw Error('Losing fullscreen dismissed the gallery');
            stage.click();
          } else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          setTimeout(() => {
            if (document.querySelector('.chat-dialog[open]') || !composer.isConnected || Math.abs(scroll.scrollTop - offset) > 1 ||
                (action === 'draft' && (composer.value !== 'Unsent draft' || document.activeElement !== composer ||
                  composer.selectionStart !== 2 || composer.selectionEnd !== 6))) {
              throw Error('Gallery did not restore the conversation in place');
            }
          }, 120);
        }, 120);
        return;
      }
      if (action === 'zoom') {
        const stage = document.querySelector<HTMLElement>('.chat-viewer-stage')!;
        const photo = stage.querySelector('img')!;
        const before = photo.getBoundingClientRect();
        const x = 650, y = 250;
        const u = (x - before.left) / before.width, v = (y - before.top) / before.height;
        stage.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -70, clientX: x, clientY: y }));
        setTimeout(() => {
          const after = photo.getBoundingClientRect();
          if (after.width <= before.width || Math.abs(after.left + after.width * u - x) > 1 ||
              Math.abs(after.top + after.height * v - y) > 1) throw Error('Gallery zoom did not anchor at the pointer');
        }, 200);
      }
      if (action === 'forward') {
        const search = document.querySelector<HTMLInputElement>('.win-forward input[type=search]')!;
        if (document.activeElement !== search) throw Error('Forward search missing initial focus');
        for (const key of ['ArrowDown', 'ArrowRight', 'Enter']) {
          search.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        }
        requestAnimationFrame(() => {
          if (!document.querySelector('.win-forward-grid button:nth-child(2)[aria-pressed=true]')) {
            throw Error('Keyboard navigation selected the wrong recipient');
          }
          document.querySelector<HTMLButtonElement>('.win-forward-preview')!.click();
        });
      }
      if (step === 7) return document.querySelector('.chat-stack')!.dispatchEvent(
        new WheelEvent('wheel', { deltaX: 60, cancelable: true }));
      if (![8, 9, 12].includes(step)) return;
      const caption = document.querySelector<HTMLElement>('.chat-group[data-stack] .chat-text')!;
      const { x, y, width } = caption.getBoundingClientRect();
      caption.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: x + width / 2, clientY: y + 10 }));
      requestAnimationFrame(() => {
        if (step === 12) document.querySelector<HTMLButtonElement>('.chat-select-album')!.click();
        if (step !== 9) return;
        document.querySelector<HTMLButtonElement>('[aria-label="More emoji"]')!.click();
        requestAnimationFrame(() => {
          const input = document.querySelector<HTMLInputElement>('.chat-picker input')!;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'pizza');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
      });
    }, 260);
    return () => clearTimeout(timer);
  }, [step, action]);

  return <ChatContext.Provider value={chat}>
    <Inbox focused invitation={null} dismiss={() => {}} />
    {gallery && <Gallery items={photos} start={{ message: photos[0], uri: photos[0].image?.kind ? bars : river }} dismiss={() => show(false)} />}
    {step >= 20 && <ForwardDialog messages={step >= 32 ? chat.messages.slice(-2) : photos} dismiss={() => {}} />}
  </ChatContext.Provider>;
}

function GroupAlbum() {
  const [chat] = useState(() => {
    const [sender, other] = contacts;
    const recipient = 'group:weekend';
    const me = { id: 'me', name: 'Demo' };
    const group = { id: recipient, name: 'Weekend', group: { creator: me.id, members: [sender, other, me] } };
    // Use a local noon to avoid midnight splitting the sender run.
    const time = new Date(2026, 11, 12, 12).getTime();
    const photos = album().map((photo, i) => ({ ...photo, recipient, createdAt: time + i }));
    return makeChat({ contacts: [group, sender, other], connection: 'demo', loadImage: async () => river,
      messages: [
        { sender: other.id, recipient, id: 'ask', createdAt: time - 1000, body: 'How was the view?', status: 'received' },
        ...photos,
        { sender: sender.id, recipient, id: 'later', createdAt: time + 240000, body: 'Worth the wait.', status: 'received' },
      ],
    });
  });
  useEffect(() => {
    if (!document.querySelector('.chat-person')) document.querySelector<HTMLButtonElement>('[data-peer="group:weekend"]')!.click();
    const timer = setTimeout(() => {
      const rows = document.querySelectorAll('.chat-row[role=group]');
      if (rows.length !== 3 || !rows[0].querySelector('.chat-author') ||
          !rows[1].querySelector('.chat-bubble > .chat-stack:first-child') ||
          !rows[1].textContent?.includes('Sunset at the river') || rows[2].querySelector('.chat-author') ||
          rows[1].getAttribute('aria-label') !== contacts[0].name || document.querySelectorAll('button.chat-portrait').length !== 2) {
        throw Error('Expected a captioned album and follow-up to share one portrait without an author header');
      }
    }, 260);
    return () => clearTimeout(timer);
  }, []);
  return <ChatContext.Provider value={chat}><Inbox focused invitation={null} dismiss={() => {}} /></ChatContext.Provider>;
}

export const cases: Record<string, ComponentType> = {
  'group-album-375': GroupAlbum,
  'group-album-930': GroupAlbum,
  ...Object.fromEntries([...Array.from({ length: 16 }, (_, i) => i + 6), 32, 33].map(id => [id, () => <Screen id={id} />])),
  'album-forward-options-375': () => <Screen id={20} action="forward" />,
  'album-draft-375': () => <Screen id={11} action="draft" />,
  'album-zoom-930': () => <Screen id={17} action="zoom" />,
  'album-video-375': () => <Screen id={10} action="video" />,
  'album-gif-930': () => <Screen id={17} action="gif" />,
};
