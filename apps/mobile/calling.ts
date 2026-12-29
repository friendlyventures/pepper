import type { ChatsProps, Person } from './model';

export type CallKind = 'voice' | 'video';
export type VisualSource = 'off' | 'camera' | 'screen';
export type VisualState = {
  ready: boolean;
  local: VisualSource;
  remote: VisualSource;
  remoteWidth?: number;
  remoteHeight?: number;
  camera: boolean;
  screen: boolean;
  pending?: boolean;
  pendingSource?: 'camera' | 'screen';
};

export type CallRecord = {
  id: string;
  peer: string;
  kind: CallKind;
  incoming: boolean;
  outcome: 'missed' | 'declined' | 'cancelled' | 'completed' | 'failed';
  startedAt: number;
  durationMs: number;
};
export type LiveCall = {
  id: string;
  peer: string;
  kind: CallKind;
  phase: 'incoming' | 'calling' | 'ringing' | 'connecting' | 'active' | 'reconnecting';
  connectedAt?: number;
  visual?: VisualState;
  room?: { starter: string; members: string[]; joining: string[] };
  muted: boolean;
  minimized: boolean;
  route?: 'direct' | 'localHome' | 'peerHome';
};
export type CallActions = {
  connectionNotice?: string;
  privacy?: {
    peer: string;
    incoming: boolean;
    title: string;
    message: string;
    cancel(): void;
    continue(): void;
  };
  observe?: (peer: string) => () => void;
  canGroupCall?: (group: string) => boolean;
  canCall: (peer: string, kind: CallKind) => boolean;
  start: (peer: string, kind: CallKind) => void;
  video?: boolean;
  camera?: (id: string, enabled: boolean) => void;
  flipCamera?: (id: string) => void;
  screen?: (id: string, enabled: boolean) => void;
  audioClaimed?: boolean;
  openHistory: () => void;
  closeHistory: () => void;
  historyOpen: boolean;
  history: CallRecord[];
  missed: number;
  busy: boolean;
  current?: LiveCall;
  answer: (id: string, kind: CallKind) => void;
  end: (id: string) => void;
  mute: (id: string, muted: boolean) => void;
  minimize: (id: string, minimized: boolean) => void;
};

function directContact(person: Person) {
  return !person.deleted && !person.saved && !person.group && !person.bot;
}

export function callable(chat: Pick<ChatsProps, 'account' | 'contacts' | 'calls' | 'connection'>, peer: Person, kind: CallKind = 'voice'): boolean {
  const { calls, account, contacts } = chat;
  if (chat.connection === 'revoked' || !calls || calls.busy || !peer.id || peer.id === account.id) return false;
  if (peer.group) {
    return kind === 'voice' && !peer.deleted && !peer.saved && !peer.bot &&
      contacts.some(current => current.id === peer.id && !!current.group && !current.deleted) &&
      !!calls.canGroupCall?.(peer.id);
  }
  if (!directContact(peer)) return false;
  if (kind === 'video' && !calls.video) return false;
  // A profile may have outlived the contact or come from the group roster.
  return contacts.some(current => current.id === peer.id && directContact(current)) && calls.canCall(peer.id, kind);
}
