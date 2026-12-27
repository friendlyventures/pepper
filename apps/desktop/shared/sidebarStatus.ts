import { useEffect, useState } from 'react';
import { busyTitle, relayTitle, useConnectionTitle } from '../../mobile/useConnectionTitle';
import type { ChatsProps } from '../../mobile/model';

export const statusMotion = { turn: 500, label: 135, fade: 200, size: 13, railSize: 28 };

// Keep search mounted. Only the trailing ring lingers when the prompt returns.
export function useSidebarStatus(chat: ChatsProps) {
  const title = useConnectionTitle(chat);
  const busy = busyTitle(title);
  const [linger, setLinger] = useState(false);
  useEffect(() => {
    if (busy) { setLinger(true); return; }
    if (!linger) return;
    const timer = setTimeout(() => setLinger(false), statusMotion.fade);
    return () => clearTimeout(timer);
  }, [busy, linger]);
  return title || linger ? { title, busy, relayed: title === relayTitle } : undefined;
}
