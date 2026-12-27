import { createContext, useContext, useEffect } from 'react';

import type { ChatsProps } from './model';

export const ChatContext = createContext<ChatsProps | null>(null);

export function useChat() {
  const chat = useContext(ChatContext);
  if (!chat) throw new Error('Device is not paired');
  return chat;
}

// Reactions belong to our own messages, which never generate read receipts.
// A newly synced alert window also changes the callback while the chat is open.
export function useReactionReceipts(peer: string, active: boolean) {
  const { markReactionsSeen } = useChat();
  useEffect(() => {
    if (active) markReactionsSeen?.(peer);
  }, [active, markReactionsSeen, peer]);
}
