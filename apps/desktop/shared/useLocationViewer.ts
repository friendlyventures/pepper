import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useChat } from '../../mobile/chatContext';
import { isLiveLocation, locationCoordinates, locationLabel, messageLocation, type SharedLocation } from '../../mobile/location';
import { inConversation } from '../../mobile/mediaGallery';
import type { ChatsProps, MessageRef } from '../../mobile/model';

export const OpenLocation = createContext<(message: MessageRef) => void>(() => {});
export const locationCardSize = { width: 300, height: 150 };

export function locationMapSize(width: number, height: number) {
  return {
    width: Math.max(1, Math.min(620, Math.floor(width) - 32)),
    // Keep the controls, live update and any external map error above the bottom edge.
    height: Math.max(104, Math.min(460, Math.floor(height) - 176)),
  };
}

export const locationWindowSize = { width: 640, height: 560, minWidth: 320, minHeight: 340 };

type Target = MessageRef & { account: string; peer: string; token: number };
export type LocationSession = Target & { point: SharedLocation };
let nextToken = 0;

// Store only the message reference. A detached map outlives chat navigation,
// but never the signed-in account, contact, or original pin.
function useSession({ account, contacts, connection, history, messages }: ChatsProps, target?: Target) {
  return useMemo(() => {
    if (!target || account.id !== target.account || connection === 'revoked') return;
    const { peer, sender, id } = target;
    if (!contacts.some(contact => contact.id === peer && !contact.deleted)) return;
    const anchor = history?.locate(peer, target);
    const source = history && anchor ? history.messageWindow(peer, { anchor, before: 0, after: 1 }).messages : messages;
    const message = source.find(m => m.id === id && m.sender === sender && inConversation(m, peer, account.id));
    const point = message && messageLocation(message);
    return point ? { ...target, point } : undefined;
  }, [account.id, contacts, connection, history, messages, target]);
}

export function useLocationWindow(chat: ChatsProps) {
  const [target, setTarget] = useState<Target>();
  const [focus, refocus] = useReducer(n => n + 1, 0);
  const detached = useSession(chat, target);
  const close = useCallback((token: number) => {
    // Closing a replaced native window can deliver its event after the new one opens.
    setTarget(current => current?.token === token ? undefined : current);
  }, []);
  useLayoutEffect(() => {
    if (target && !detached) close(target.token);
  }, [target, detached, close]);
  const detach = useCallback(({ token, account, peer, sender, id }: LocationSession) => {
    setTarget({ token, account, peer, sender, id });
  }, []);
  return useMemo(() => ({ detached, detach, close, focus, refocus }), [detached, detach, close, focus]);
}

export const LocationWindowContext = createContext<ReturnType<typeof useLocationWindow> | undefined>(undefined);

export function useLocationViewer(chat: ChatsProps, peer?: string, owner?: ReturnType<typeof useLocationWindow>) {
  const inherited = useContext(LocationWindowContext);
  const maps = owner ?? inherited;
  const [target, setTarget] = useState<Target>();
  const session = useSession(chat, target?.peer === peer ? target : undefined);
  const current = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (target && !session) setTarget(undefined);
    current.current = session?.token;
    return () => { current.current = undefined; };
  }, [target, session]);

  const account = chat.account.id;
  const open = useCallback(({ sender, id }: MessageRef) => {
    if (!peer) return;
    const existing = maps?.detached;
    if (existing && existing.account === account && existing.peer === peer &&
        existing.sender === sender && existing.id === id) {
      maps.refocus();
      return;
    }
    setTarget({ account, peer, sender, id, token: ++nextToken });
  }, [account, peer, maps]);
  const close = useCallback(() => {
    if (target && current.current === target.token) {
      current.current = undefined;
      setTarget(undefined);
    }
  }, [target]);
  // Commit only after the host has actually opened the window. A delayed
  // completion cannot reopen a dismissed sheet or claim a different pin.
  const detach = useCallback(() => {
    if (!maps || !session || current.current !== session.token) return;
    maps.detach(session);
    close();
  }, [maps, session, close]);
  return { session, point: session?.point, sender: session?.sender, open, close, detach };
}

// The countdown is local. No polling, and no timer at all for a static pin.
export function useLocationDetails(point: SharedLocation, sender?: string) {
  const { account, contacts } = useChat();
  const person = !point.expiresAt || !sender ? undefined :
    sender === account.id ? account : contacts.find(contact => contact.id === sender);
  const [, tick] = useState(0);
  const now = Date.now();
  const remaining = (point.expiresAt ?? 0) - now;
  const live = isLiveLocation(point, now);
  const wait = point.stoppedAt || !point.expiresAt || remaining <= 0 ? 0 :
    remaining <= 60_000 ? 1000 : Math.min(remaining - 60_000, 15_000);
  useEffect(() => {
    if (!wait) return;
    const timer = setInterval(() => tick(n => n + 1), wait);
    return () => clearInterval(timer);
  }, [wait]);
  const title = locationLabel(point, now);
  const countdown = !live ? '' : remaining <= 60_000 ? Math.ceil(remaining / 1000) + 's left' :
    Math.ceil(remaining / 60_000) + ' min left';
  const coordinates = locationCoordinates(point);
  const updated = new Date(point.timestamp);
  const today = updated.toDateString() === new Date(now).toDateString();
  const when = updated.toLocaleString(undefined, {
    ...(!today && { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit',
  });
  const subtitle = point.expiresAt ? 'Updated ' + when : coordinates;
  return { title, countdown, coordinates, subtitle, person };
}
