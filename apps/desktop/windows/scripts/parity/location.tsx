import { useEffect, useState } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import { encodeLocation } from '../../../../mobile/location';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

// The viewer still shows the latest fix when its isolated map can't connect.
function Locations({ viewer = false }) {
  const [chat, setChat] = useState(() => {
    const now = Date.now();
    const fix = { latitude: 51.5072, longitude: -0.1276, accuracy: 15, timestamp: now };
    return makeChat({ connection: 'demo', messages: [
      { id: 'pin', sender: 'me', recipient: 'river', status: 'read', createdAt: now - 60000, body: encodeLocation(fix) },
      { id: 'live', sender: 'river', recipient: 'me', status: 'received', createdAt: now,
        body: encodeLocation({ ...fix, latitude: 51.5007, longitude: -0.1246, expiresAt: now + 900000 }) },
    ] });
  });
  useEffect(() => {
    if (!document.querySelector('.chat-person')) document.querySelector<HTMLElement>('[data-peer="river"]')!.click();
    const move = () => {
      const timestamp = Date.now();
      setChat(previous => ({ ...previous, messages: previous.messages.map(m => m.id === 'live' ? {
        ...m, body: encodeLocation({ latitude: 51.508, longitude: -0.122, accuracy: 20, timestamp,
          expiresAt: m.createdAt + 900000 }),
      } : m) }));
    };
    window.addEventListener('move-live-pin', move);
    const open = setTimeout(() => {
      const cards = document.querySelectorAll<HTMLButtonElement>('.chat-location');
      if (cards.length !== 2 || document.body.innerText.includes('geo:')) {
        throw new Error('A location card failed to render');
      }
      if (!viewer) return;
      cards[1].click();
      move();
    }, 230);
    const offline = setTimeout(() => {
      if (!viewer) return;
      const frame = document.querySelector<HTMLIFrameElement>('dialog.win-location-viewer iframe');
      if (frame?.src !== 'https://maps.peppermessenger.com/' ||
          frame.sandbox.value !== 'allow-scripts allow-same-origin allow-popups' || frame.referrerPolicy !== 'no-referrer') {
        throw new Error('Map must use an isolated frame with no coordinates in the URL');
      }
      window.dispatchEvent(new Event('offline'));
    }, 500);
    const verify = setTimeout(() => {
      if (!viewer) return;
      const dialog = document.querySelector<HTMLElement>('dialog.win-location-viewer[open]');
      if (!dialog?.innerText.includes('51.508000') || !dialog.innerText.includes('Retry') ||
          dialog.scrollWidth > dialog.clientWidth) throw new Error('Map lost an update or overflowed');
    }, 670);
    return () => {
      window.removeEventListener('move-live-pin', move);
      clearTimeout(open); clearTimeout(offline); clearTimeout(verify);
    };
  }, [viewer]);
  return <ChatContext.Provider value={chat}><Inbox focused invitation={null} dismiss={() => {}}/></ChatContext.Provider>;
}

export const cases = {
  'location-375': Locations,
  'location-dark': Locations,
  'map-375': () => <Locations viewer />,
  'map-dark': () => <Locations viewer />,
};
