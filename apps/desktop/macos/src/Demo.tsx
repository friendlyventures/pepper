import React, { useState } from 'react';

import { ChatContext } from '../../../mobile/chatContext';
import type { ChatsProps } from '../../../mobile/model';
import { useDemoEcho } from '../../../mobile/useDemo';
import { account, contacts, history, initialUnread } from '../../shared/native/demo';
import { Inbox } from './Inbox';

// Disposable demo. Only links pasted or sent by the user can request a preview.
export function Demo({ exit, focused }: { exit: () => void; focused: boolean }) {
  const [messages, setMessages] = useState(history);
  const [unread, setUnread] = useState<Record<string, number>>(initialUnread);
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
