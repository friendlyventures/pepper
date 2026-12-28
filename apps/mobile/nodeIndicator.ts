import { useSyncExternalStore } from 'react';

import { readNodeIndicator, writeNodeIndicator } from './mailbox';
import type { ChatsProps } from './model';

let enabled = readNodeIndicator();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setNodeIndicator(value: boolean) {
  if (enabled === value) return;
  writeNodeIndicator(value);
  enabled = value;
  for (const listener of listeners) listener();
}

export function useNodeIndicator() {
  return useSyncExternalStore(subscribe, () => enabled);
}

const gray = '#92969E';
const states = {
  direct: { kind: 'direct', color: '#19B65D', label: 'Connected directly to node' },
  relay: { kind: 'relay', color: '#F5AA17', label: 'Connected to node via relay' },
  unknown: { kind: 'unknown', color: gray, label: 'Connected to node, route unknown' },
  connecting: { kind: 'unknown', color: gray, label: 'Connecting to node' },
  offline: { kind: 'offline', color: gray, label: 'Node offline' },
  revoked: { kind: 'offline', color: gray, label: 'Pairing revoked' },
} as const;

export function nodeIndicatorState(connection: ChatsProps['connection'], path?: ChatsProps['nodePath']) {
  if (connection === 'demo') return;
  if (connection !== 'online') return states[connection];
  return path === 'direct' || path === 'relay' ? states[path] : states.unknown;
}
