import { useState } from 'react';

import { ChatContext } from '../../../mobile/chatContext';
import type { ChatsProps, Message } from '../../../mobile/model';
import { useDemoEcho } from '../../../mobile/useDemo';
import { Inbox } from './Sidebar';

const account = { id: 'me', name: 'Demo' };
export const contacts = [
  { id: 'river', name: 'River Park' },
  { id: 'jo', name: 'Jo Bennett' },
  { id: 'milo', name: 'Milo Rivera' },
  { id: 'sasha', name: 'Sasha Bell' },
  { id: 'dani', name: 'Dani Kim' },
];

export function history(now = Date.now()): Message[] {
  const rows: [string, number, string, boolean?][] = [
    ['dani', 1460, 'The posters came out beautifully!'],
    ['sasha', 270, 'I’ll bring the film camera.', true],
    ['milo', 132, 'Found a great spot by the water.'],
    ['jo', 52, 'Are we still meeting at the pier?'],
    ['river', 17, 'Have you seen the forecast for Saturday?'],
    ['river', 16, 'Clear skies for once ☀️'],
    ['river', 12, 'Perfect! Let’s take the ferry out to the island.', true],
    ['river', 10, 'There’s a morning sailing at 9:20.'],
    ['river', 8, 'That works for me. I can pack a picnic.', true],
    ['river', 8, 'Do you still have the blue blanket?', true],
    ['river', 2, 'Yep, I’ll bring it. See you at the pier!'],
  ];
  return rows.map(([peer, minutes, body, mine], idx) => ({
    id: 'sample-' + idx, sender: mine ? account.id : peer, recipient: mine ? peer : account.id,
    createdAt: now - minutes * 60000, body, status: mine ? 'read' : 'received',
    reactions: idx === 7 ? { mine: '👍' } : undefined,
  }));
}

// Disposable demo. Only links pasted or sent by the user can request a preview.
export function Demo({ exit, focused }: { exit: () => void; focused: boolean }) {
  const [messages, setMessages] = useState(history);
  const [unread, setUnread] = useState<Record<string, number>>({ jo: 1, milo: 1 });
  const actions = useDemoEcho(account.id, contacts, setMessages, peer => {
    setUnread(old => ({ ...old, [peer]: (old[peer] ?? 0) + 1 }));
  });

  const chat: ChatsProps = {
    account, contacts, messages, connection: 'demo', canReply: true,
    unreadByPeer: unread,
    markRead(peer) {
      setUnread(old => old[peer] ? { ...old, [peer]: 0 } : old);
    },
    ...actions,
    endSession: async () => exit(), retry: () => {}, setBusy: () => {},
  };

  return <ChatContext.Provider value={chat}>
    <Inbox focused={focused} invitation={null} dismiss={() => {}} />
  </ChatContext.Provider>;
}
