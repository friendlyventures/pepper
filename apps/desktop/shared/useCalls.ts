import { createContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { audioRouteLabel, callable, callUnavailable, isCallContact, type CallActions, type CallKind, type LiveCall } from '../../mobile/calling';
import { callTimeline } from '../../mobile/callTimeline';
import { useChat } from '../../mobile/chatContext';
import { onPrepareCallAudio } from '../../mobile/prepareCallAudio';
import type { Message, Person } from '../../mobile/model';
import { callStatus, callVisual, groupCallRoster } from './callDisplay';
import { fitScreen } from './presentation';

export function useCallTimeline<T extends Pick<Message, 'createdAt'>>(
  peer: string, { rows, hasOlder, hasNewer }: { rows: readonly T[]; hasOlder: boolean; hasNewer: boolean },
) {
  const { calls, connection } = useChat();
  const history = connection === 'revoked' ? undefined : calls?.history;
  return useMemo(() => callTimeline(peer, history, rows, { hasOlder, hasNewer }),
    [peer, history, rows, hasOlder, hasNewer]);
}

const choices = [
  { kind: 'voice', label: 'Voice call' },
  { kind: 'video', label: 'Video call' },
] as const;

// Ringing on the receiving device must not take over its audio session.
export const CallAudio = createContext(false);

// AppKit can deliver a menu selection after the contact changed. The main
// menu also finishes its close animation before opening history on both OSes.
// A video-capable peer or engine alone is insufficient. The desktop shell
// must also have a native presentation surface.
export function useCalls(peer?: Person, source: 'profile' | 'chat' | 'history' = 'profile', hasRenderer = false) {
  const chat = useChat();
  const observe = chat.calls?.observe;
  // Groups can only be called from their chat, after previewing the roster.
  const groupChat = !!peer?.group && source === 'chat' && !!chat.calls?.canGroupCall;
  const direct = !!peer && isCallContact(chat, peer);
  const id = source !== 'history' && (direct || groupChat) ? peer?.id : undefined;
  const roster = groupChat ? groupCallRoster(peer, chat.account.id) : [];
  useEffect(() => id ? observe?.(id) : undefined, [id, observe]);
  const latest = useRef<{ chat: typeof chat; peer?: Person } | null>(null);
  useLayoutEffect(() => {
    latest.current = { chat, peer };
    return () => { latest.current = null; };
  }, [chat, peer]);

  function unavailable() {
    const current = latest.current;
    if (!direct || !current?.peer || current.peer.id !== peer?.id || current.chat.account.id !== chat.account.id) return;
    return callUnavailable(current.chat, current.peer);
  }

  function start(kind: CallKind) {
    const reason = unavailable();
    if (reason) return reason;
    const current = latest.current;
    if (current?.chat.account.id === chat.account.id && current.peer && current.peer.id === peer?.id &&
        !current.chat.calls?.current && callable(current.chat, current.peer) &&
        (kind === 'voice' || (hasRenderer && callable(current.chat, current.peer, kind)))) {
      if (current.peer.group || peer?.group) {
        const group = current.chat.contacts.find(p => p.id === current.peer?.id);
        const members = groupCallRoster(group, chat.account.id);
        if (!roster.length || !members.length || roster.some(r => !members.some(m => m.person.id === r.person.id))) return;
      }
      current.chat.calls?.start(current.peer.id, kind);
    }
  }

  function openHistory() {
    const current = latest.current?.chat;
    if (current?.account.id === chat.account.id && current.connection !== 'revoked') current.calls?.openHistory();
  }

  const eligible = peer && (direct || roster.length > 0) && !chat.calls?.current && callable(chat, peer);
  return {
    start: direct || eligible ? start : undefined,
    unavailable, eligible: !!eligible,
    roster,
    callChoices: groupChat ? [{ kind: 'voice', label: 'Start voice call' }] as const
      : hasRenderer && eligible && callable(chat, peer, 'video') ? choices : choices.slice(0, 1),
    openHistory,
  };
}

export function useCallShell(split: boolean, releasePlayback: () => Promise<void>) {
  const chat = useChat();
  const account = chat.account.id;
  const calls = chat.connection === 'revoked' ? undefined : chat.calls;
  const current = calls?.current;
  const supported = !!calls;
  const audio = calls?.audioClaimed ?? (!!current && current.phase !== 'incoming');
  useLayoutEffect(() => {
    if (supported) return onPrepareCallAudio(releasePlayback);
  }, [supported, releasePlayback]);
  const [previous, remember] = useState<{ account: string; call: LiveCall }>();
  // The controller removes current on hangup. Only leave a short confirmation
  // in the expanded view. Never interrupt another chat or another account.
  useLayoutEffect(() => {
    if (current) remember(current.minimized ? undefined : { account, call: current });
    else if (!supported || previous?.account !== account) remember(undefined);
    else {
      const timer = setTimeout(() => remember(undefined), 1400);
      return () => clearTimeout(timer);
    }
  }, [account, current, supported, previous?.account]);
  const display = current ?? (calls && previous?.account === account ? previous.call : undefined);
  const expanded = !!display && !display.minimized;
  return {
    calls, display, expanded,
    audio,
    covered: expanded || (!!calls?.historyOpen && !split),
    dismiss: () => {
      if (current && calls) calls.minimize(current.id, true);
      else remember(undefined);
    },
  };
}

export type CallDisplay = { calls: CallActions; call: LiveCall; dismiss: () => void };

export function useCallHistory(calls: CallActions) {
  const { contacts } = useChat();
  const [missed, filter] = useState(false);
  const rows = useMemo(() => {
    const people = new Map(contacts.filter(p => !p.deleted).map(p => [p.id, p]));
    return calls.history.filter(row => !missed || row.outcome === 'missed')
      .sort((a, b) => b.startedAt - a.startedAt)
      .map(row => ({ row, peer: people.get(row.peer) }));
  }, [contacts, calls.history, missed]);
  return { rows, missed, filter };
}

export function useCallStatus({ calls, call }: CallDisplay, hasRenderer = false) {
  const { contacts, account } = useChat();
  const peer = contacts.find(p => p.id === call.peer && !p.deleted);
  const ended = !calls.current;
  const visual = callVisual(call, calls, hasRenderer);
  const { remoteWidth: width = 0, remoteHeight: height = 0 } = call.visual ?? {};
  // Keep the viewport through minimize, but reset on rotation or a new source.
  const orientation = visual.remote === 'screen' && width && height ? (width > height ? 'wide' : 'tall') : undefined;
  const saved = useMemo(() => ({ current: fitScreen }), [call.id, orientation]);
  const [now, tick] = useState(Date.now);
  const timing = !ended && call.phase === 'active' && call.connectedAt !== undefined;
  const output = calls.current?.id === call.id && call.phase === 'active' && !call.minimized && calls.chooseAudioRoute
    ? {
        label: audioRouteLabel(call.audioRoute),
        headphones: call.audioRoute === 'wired' || call.audioRoute === 'bluetooth',
        // Keep native device selection in the user gesture that opened it.
        open: () => calls.chooseAudioRoute?.(call.id),
      }
    : undefined;
  useEffect(() => {
    if (!timing) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [timing]);
  return {
    visual, width, height, saved,
    peer, name: peer?.name ?? 'Unknown contact', ended, output,
    incoming: !ended && call.phase === 'incoming',
    canMute: !ended && (call.phase === 'active' || call.phase === 'reconnecting' || call.phase === 'connecting'),
    roster: call.room && !ended ? groupCallRoster(peer, account.id, call.room, call.phase) : [],
    leave: call.phase === 'incoming' ? 'Decline' : call.room ? 'Leave' : 'End call',
    answer: call.room ? 'Join' : call.kind === 'video' ? 'Audio only' : 'Answer',
    video: !call.room && hasRenderer && calls.video === true && call.kind === 'video',
    status: ended ? 'Call ended' : callStatus(call, now, visual.sending),
  };
}

export function historyLabel(missed: number) {
  return missed > 0 ? `Calls · ${missed} missed` : 'Calls';
}
