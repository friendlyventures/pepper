import { useState, type ReactNode } from 'react';
import type { ChatsProps } from '../../mobile/model';

// Keep errors beside the affected request. When sync removes a resolved
// request, its confirmation still belongs in the panel.
export function useRequestReplies(chat: Pick<ChatsProps, 'groups' | 'requests'>, action: {
  working: boolean; feedback: ReactNode; perform: (reply: () => Promise<string>) => void;
}) {
  const [target, setTarget] = useState<string>();
  const visible = chat.requests?.incoming.some(p => p.id === target) ||
    chat.groups?.invitations.some(g => g.id === target);
  return {
    working: action.working,
    perform(id: string, reply: () => Promise<string>) {
      if (action.working) return;
      setTarget(id);
      action.perform(reply);
    },
    feedback(id?: string) {
      return id === (visible ? target : undefined) ? action.feedback : null;
    },
  };
}
