import type { ChatsProps, Person } from './model';

export type CallKind = 'voice' | 'video';
export type CallChoice = CallKind;
export type AudioRoute = 'speaker' | 'receiver' | 'bluetooth' | 'wired' | 'other';
export function audioRouteLabel(route: AudioRoute = 'other') {
  return { speaker: 'Speaker', receiver: 'Phone', bluetooth: 'Bluetooth', wired: 'Headphones', other: 'Audio' }[route];
}

export type VisualSource = 'off' | 'camera' | 'screen';
export type VisualState = {
  ready: boolean;
  // local and remote are screen-first. A camera can also be active behind a share.
  dual?: boolean;
  localCamera?: boolean;
  remoteCamera?: boolean;
  local: VisualSource;
  remote: VisualSource;
  remoteWidth?: number;
  remoteHeight?: number;
  camera: boolean;
  screen: boolean;
  pending?: boolean;
  pendingSource?: 'camera' | 'screen';
  cameraFailed?: boolean;
};

// On older calls the pending replacement takes over the controls. On a
// dual call the user must still be able to stop the other active track.
export function localCapture(view?: VisualState) {
  const pending = view?.pendingSource;
  const cameraLive = view?.local === 'camera' || !!(view?.dual && view.localCamera);
  const screenLive = view?.local === 'screen';
  const preview = cameraLive && (pending !== 'screen' || !!view?.dual);
  const cameraOn = preview || pending === 'camera';
  const sharing = (screenLive && (pending !== 'camera' || !!view?.dual)) || pending === 'screen';
  return {
    preview, cameraOn, sharing,
    cameraLabel: view?.cameraFailed ? 'Retry camera' : screenLive && !view?.dual ? 'Switch to camera' : 'Turn on camera',
    shareLabel: cameraLive && !view?.dual ? 'Switch to screen sharing' : 'Share screen',
  };
}

// Keep the native surface mounted while waiting. Android and Windows need
// a real target before they can present a picture and report its dimensions.
export function waitingForPicture(view?: VisualState) {
  if (!view?.ready || view.remote === 'off' || (view.remoteWidth && view.remoteHeight)) return;
  return view.remote === 'screen' ? 'Waiting for screen…' : 'Waiting for video…';
}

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
  phase: 'incoming' | 'calling' | 'ringing' | 'connecting' | 'active' | 'reconnecting' | 'failed';
  failure?: string;
  connectedAt?: number;
  visual?: VisualState;
  room?: { starter: string; members: string[]; joining: string[] };
  muted: boolean;
  minimized: boolean;
  pictureActive?: boolean;
  audioRoute?: AudioRoute;
  route?: 'direct' | 'localHome' | 'peerHome';
};

// The starter can leave while the other two participants keep talking.
// Match the connected stage while permissions and the direct path settle.
// This is a layout hint only. A pending request is never a live preview.
export function videoSetup(call: LiveCall) {
  return !call.room && !call.minimized && call.kind === 'video' &&
    (call.phase === 'calling' || call.phase === 'ringing' || call.phase === 'connecting' ||
      (call.phase === 'active' && call.visual?.pendingSource === 'camera' && call.visual.local === 'off'));
}

export function participantStatus(room: NonNullable<LiveCall['room']>, id: string, phase: LiveCall['phase']) {
  if (room.members.includes(id)) return id === room.starter ? 'Started call' : 'In call';
  if (room.joining.includes(id)) return 'Joining…';
  return phase === 'incoming' || phase === 'ringing' || phase === 'calling' ? 'Invited' : 'Not in call';
}

export type CallActions = {
  presented?: (id: string) => void;
  observe?: (peer: string) => () => void;
  canGroupCall?: (group: string) => boolean;
  canCall: (peer: string, kind: CallKind) => boolean;
  start: (peer: string, kind: CallKind) => void;
  video?: boolean;
  camera?: (id: string, enabled: boolean) => void;
  flipCamera?: (id: string) => void;
  pictureInPicture?: (id: string) => void;
  screen?: (id: string, enabled: boolean) => void;
  audioClaimed?: boolean;
  chooseAudioRoute?(id: string): void;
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

// Discoverability follows the contact. Reachability is checked on tap.
export function isCallContact(chat: Pick<ChatsProps, 'account' | 'contacts'>, peer: Person): boolean {
  return !!peer.id && peer.id !== chat.account.id && directContact(peer) &&
    chat.contacts.some(current => current.id === peer.id && directContact(current));
}

export function callUnavailable(chat: Pick<ChatsProps, 'account' | 'contacts' | 'calls' | 'connection'>, peer: Person): string | undefined {
  if (!isCallContact(chat, peer)) return 'You can only call current contacts.';
  if (chat.connection === 'revoked') return 'Pair this device again to make calls.';
  if (chat.connection === 'offline' || chat.connection === 'connecting') return 'Wait for Pepper to reconnect, then try again.';
  if (chat.connection === 'demo') return 'Calls are unavailable in the demo.';
  if (!chat.calls) return 'Calling isn’t available yet. Check that Pepper and your node are up to date.';
  if (chat.calls.busy) return 'Finish your current call before starting another.';
  if (!callable(chat, peer)) return 'Your contact can’t take a call right now. Try again when they’re available.';
}

export function callable(chat: Pick<ChatsProps, 'account' | 'contacts' | 'calls' | 'connection'>, peer: Person, kind: CallKind = 'voice'): boolean {
  const { calls, account, contacts } = chat;
  if (chat.connection === 'revoked' || chat.connection === 'offline' || chat.connection === 'connecting' ||
      chat.connection === 'demo' || !calls || calls.busy || !peer.id || peer.id === account.id) return false;
  if (peer.group) {
    return kind === 'voice' && !peer.deleted && !peer.saved && !peer.bot &&
      contacts.some(current => current.id === peer.id && !!current.group && !current.deleted) &&
      !!calls.canGroupCall?.(peer.id);
  }
  if (kind === 'video' && !calls.video) return false;
  return isCallContact(chat, peer) && calls.canCall(peer.id, kind);
}

// Check at selection time, including stale controls from an older client.
export function chooseCall(chat: Pick<ChatsProps, 'account' | 'contacts' | 'calls' | 'connection'>,
  peer: Person, choice: CallChoice): string | undefined {
  const { calls } = chat;
  if (choice !== 'voice' && choice !== 'video') return 'Choose a voice or video call.';
  if (peer.group) {
    if (choice !== 'voice' || !calls || !callable(chat, peer)) return 'This group can’t take a voice call right now.';
  } else {
    const reason = callUnavailable(chat, peer);
    if (reason || !calls) return reason ?? 'Calls are unavailable.';
    if (choice === 'video') {
      if (!calls.video) return 'Video is unavailable. Check that this device has a camera and Pepper is up to date.';
      if (!calls.canCall(peer.id, choice)) return 'Ask your contact to open Pepper on a device with a camera, then try again.';
    }
  }
  calls.start(peer.id, choice);
}
