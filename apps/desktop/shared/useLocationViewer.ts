import { createContext, useCallback, useEffect, useMemo, useState } from 'react';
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

// Resolve the original on each mailbox change. Keeping a copy of the fix
// here would freeze the viewer when the row scrolls out or is deleted.
export function useLocationViewer({ history, messages, account }: ChatsProps, peer?: string) {
  const [target, setTarget] = useState<MessageRef>();
  const open = useCallback(({ sender, id }: MessageRef) => setTarget({ sender, id }), []);
  const point = useMemo(() => {
    if (!target || !peer) return;
    const anchor = history?.locate(peer, target);
    const source = history && anchor ? history.messageWindow(peer, { anchor, before: 0, after: 1 }).messages : messages;
    const message = source.find(m => m.id === target.id && m.sender === target.sender && inConversation(m, peer, account.id));
    return message && messageLocation(message);
  }, [history, messages, account.id, peer, target]);
  useEffect(() => {
    if (target && !point) setTarget(undefined);
  }, [target, point]);
  return { point, sender: target?.sender, open, close: () => setTarget(undefined) };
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
