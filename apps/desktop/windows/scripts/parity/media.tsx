import { useEffect, useState, type ComponentType, type CSSProperties } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import type { Message } from '../../../../mobile/model';
import { contacts, history } from '../../src/Demo';
import { desktopChatStyle } from '../../src/chatComposer';
import { PeerProfile } from '../../src/PeerProfile';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';
import river from './river.jpg?inline';
import bars from './bars.mp4?inline';

const categories = ['audio', 'files', 'gifs', 'links', 'photos', 'videos', 'voice'];

function profileChat(id: number) {
  if (id < 72) {
    const sticky = id < 40;
    const guest = id === 47 || id === 54;
    const [river, jo, milo] = contacts;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ed2014';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const author = sticky ? { ...jo, photo: canvas.toDataURL('image/jpeg').split(',')[1] } : jo;
    const group = { id: 'group:weekend', name: 'Weekend', group: {
      creator: 'me', members: [river, author, milo, { id: 'me', name: 'Demo' }],
    } };
    return makeChat({
      connection: 'demo', contacts: [group, author, river],
      typing: [group.id], typingMembers: { [group.id]: ['river'] },
      messages: Array.from({ length: sticky ? 40 : 1 }, (_, i) => ({
        id: 'row-' + i, body: 'An afternoon at the pier', sender: guest ? milo.id : jo.id,
        recipient: group.id, createdAt: Date.now() - (40 - i) * 1000, status: 'received',
      })),
    });
  }
  const image = { width: 480, height: 320 };
  const media: Partial<Message>[] = [
    { image }, { image }, { body: 'https://example.org/docs' },
    { attachment: { kind: 'file', name: 'River Map.pdf', size: 123456 } },
    { attachment: { kind: 'file', name: 'River Song.mp3', size: 2244714 } },
    { attachment: { kind: 'voice', size: 14820, durationMs: 6100 } },
    { image: { kind: 'video', width: 32, height: 24 } },
    { image: { kind: 'gif', width: 32, height: 24 } },
  ];
  const messages = history();
  if (id >= 80 && id <= 83) media.splice(3);
  if (id !== 96) media.forEach((item, i) => messages.push({
    id: 'media-' + i, sender: 'river', recipient: 'me', createdAt: Date.now() - media.length + i,
    status: 'received', body: '', ...item,
  }));
  return makeChat({
    connection: 'demo', contacts, messages, unreadByPeer: id === 96 ? { jo: 1, milo: 1 } : {},
    loadImage: async m => m.image?.kind ? bars : river,
    loadAttachment: async () => '',
  });
}

function MediaCase({ id }: { id: number }) {
  const [chat] = useState(() => profileChat(id));
  useEffect(() => {
    const category = categories[Math.floor((id - 74) / 2)];
    const steps = [
      ...(innerWidth === 375 ? ['[data-peer="' + chat.contacts[0].id + '"]'] : []),
      id < 72 ? 'button.chat-portrait' : 'button.chat-person',
      ...(category ? ['[data-category="' + category + '"]'] : []),
    ];
    let frame: number;
    function next() {
      const button = document.querySelector<HTMLButtonElement>(steps[0]);
      if (button) {
        if (steps.length === 1 && (id === 34 || id === 38)) document.querySelector('.chat-scroll')!.scrollTop = 120;
        steps.shift();
        button.click();
      }
      if (steps.length) frame = requestAnimationFrame(next);
    }
    frame = requestAnimationFrame(next);
    return () => cancelAnimationFrame(frame);
  }, [chat, id]);
  return <ChatContext.Provider value={chat}>
    <Inbox focused invitation={null} dismiss={() => {}} />
  </ChatContext.Provider>;
}

function RemoveGroupPhoto() {
  const [chat] = useState(() => makeChat({
    groups: {
      invitations: [], async create() { throw Error('Unexpected create'); },
      async setPhoto() { throw Error('Unexpected save before confirmation'); },
      async rename() {}, async respond() {}, async add() {}, async remove() {}, async leave() {},
    },
  }));
  const group = { id: 'group:weekend', name: 'Weekend', photo: river.split(',')[1],
    group: { creator: 'me', members: [chat.account, ...contacts.slice(0, 2)], photoVersion: 1 } };
  useEffect(() => {
    const remove = () => document.querySelector<HTMLButtonElement>('.win-profile-title button.danger')!;
    remove().click();
    requestAnimationFrame(() => {
      if (remove().textContent !== 'Remove photo') throw Error('Expected confirmation before removing the photo');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      requestAnimationFrame(() => {
        if (!document.querySelector('.win-profile-title [aria-label="Change photo…"]')) throw Error('Escape lost the group photo');
        remove().click();
      });
    });
  }, []);
  return <ChatContext.Provider value={chat}>
    <section className="chat-pane" style={desktopChatStyle as CSSProperties}>
      <PeerProfile peer={group} close={() => {}} open={() => {}} />
    </section>
  </ChatContext.Provider>;
}

export const cases: Record<string, ComponentType> = Object.fromEntries([
  34, 35, 38, 39, 45, 47, 52, 54, 72, 73, 74, 75, 76, 77, 78, 79,
  80, 81, 82, 83, 84, 85, 86, 87, 96,
].map(id => [id, () => <MediaCase id={id} />]));
cases['group-photo-remove-375'] = RemoveGroupPhoto;
