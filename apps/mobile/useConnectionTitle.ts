import { useEffect, useState } from 'react';
import type { ChatsProps } from './model';

type Status = Pick<ChatsProps, 'connection' | 'checkingConnection' | 'catchingUp'>;
type Disconnected = 'Offline' | 'Reconnecting…';
type Title = 'Connecting…' | 'Updating…' | Disconnected | undefined;
export const relayTitle = 'Online via relay';
export const relayDetail = 'Messages still work through a relay. We’ll keep trying to connect directly.';

export function nodeConnectionLabel(connection: ChatsProps['connection'], path?: ChatsProps['nodePath']) {
  switch (connection) {
    case 'online': return path === 'direct' ? 'Direct' : path === 'relay' ? 'Via relay' : 'Connected to node';
    case 'demo': return 'Local demo';
    case 'connecting': return 'Connecting…';
    case 'offline': return 'Node offline';
    case 'revoked': return 'Pairing revoked';
  }
}

export function busyTitle(title?: string) {
  return title === 'Connecting…' || title === 'Updating…';
}

const graceMs = 750;
const minimumVisibleMs = 700;
const phaseDelayMs = 200;

export function createConnectionTitle(show: (title: Title) => void, disconnected: Disconnected = 'Offline') {
  let visible: Title;
  let requested: Title;
  let holdUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function publish(title: Title) {
    if (title === visible) return;
    if (!visible && title) holdUntil = performance.now() + minimumVisibleMs;
    visible = title;
    show(title);
  }

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }

  function schedule(delay: number) {
    timer ??= setTimeout(() => {
      timer = undefined;
      publish(requested);
    }, delay);
  }

  function update({ connection, checkingConnection, catchingUp }: Status) {
    if (connection === 'demo' || connection === 'revoked') {
      cancel();
      requested = undefined;
      publish(undefined);
      return;
    }
    const next = catchingUp ? 'Updating…'
      : connection === 'offline' ? disconnected
      : connection === 'connecting' || checkingConnection ? 'Connecting…'
      : undefined;
    if (requested === next) return;
    requested = next;

    // Offline must disappear as soon as we have evidence of recovery.
    if (visible === 'Offline') publish(undefined);
    if (!visible && next) {
      // Keep one deadline across connection, retries and initial sync.
      schedule(graceMs);
      return;
    }

    cancel();
    if (next === visible) return;
    // A brief final sync or retry shouldn't flash a different caption.
    const delay = next ? phaseDelayMs : holdUntil - performance.now();
    if (delay > 0) schedule(delay);
    else publish(next);
  }

  function dispose() {
    cancel();
    visible = requested = undefined;
  }
  return { update, dispose };
}

function useSyncTitle({ connection, checkingConnection, catchingUp }: Status, disconnected: Disconnected) {
  const [title, setTitle] = useState<Title>();
  const [controller] = useState(() => createConnectionTitle(setTitle, disconnected));
  useEffect(() => controller.dispose, [controller]);
  useEffect(() => {
    controller.update({ connection, checkingConnection, catchingUp });
  }, [controller, connection, checkingConnection, catchingUp]);
  if (connection === 'revoked' || connection === 'demo') return;
  return title;
}

// Under a contact's name “Offline” would read as their presence. Keep
// reconnect → sync on one line until recovered, and leave healthy routes alone.
export function useConversationTitle(chat: Status) {
  return useSyncTitle(chat, 'Reconnecting…');
}

export function useConnectionTitle(chat: Status & Pick<ChatsProps, 'relayed'>) {
  const title = useSyncTitle(chat, 'Offline');
  // The transport already applies a grace period. Never hold a relay label
  // after the next sync has confirmed a direct path.
  return title ?? (chat.connection === 'online' && chat.relayed ? relayTitle : undefined);
}
