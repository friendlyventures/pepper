import { useCallback, createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { audioRouteLabel, chooseCall, isCallContact, type CallActions, type CallChoice, type LiveCall } from '../../mobile/calling';
import type { Corner } from '../../mobile/callPreview';
import { callTimeline } from '../../mobile/callTimeline';
import { useChat } from '../../mobile/chatContext';
import { onPrepareCallAudio } from '../../mobile/prepareCallAudio';
import type { Message, Person } from '../../mobile/model';
import { callRouteLabel, callStatus, callVisual, groupCallRoster } from './callDisplay';
import { fitScreen } from './presentation';

export function useCallTimeline<T extends Pick<Message, 'createdAt'>>(
  peer: string, { rows, hasOlder, hasNewer }: { rows: readonly T[]; hasOlder: boolean; hasNewer: boolean },
) {
  const { calls, connection } = useChat();
  const history = connection === 'revoked' ? undefined : calls?.history;
  return useMemo(() => callTimeline(peer, history, rows, { hasOlder, hasNewer }),
    [peer, history, rows, hasOlder, hasNewer]);
}

export const callOptions = [
  { kind: 'voice', title: 'Voice call', short: 'Voice' },
  { kind: 'video', title: 'Video call', short: 'Video' },
] as const;
export const CallTranscript = createContext<(id: string) => void>(() => {});

// Ringing on the receiving device must not take over its audio session.
export const CallAudio = createContext(false);

export function useCallProbe(peer?: Person) {
  const chat = useChat();
  const observe = chat.calls?.observe;
  const id = peer && (isCallContact(chat, peer) || (peer.group && chat.calls?.canGroupCall)) ? peer.id : undefined;
  useEffect(() => id ? observe?.(id) : undefined, [id, observe]);
}

export type CallPrompt = {
  peer: Person;
  account: string;
  roster: ReturnType<typeof groupCallRoster>;
  live?: string;
};

// Profile actions and callbacks always recheck the current contact.
export function useCalls(peer?: Person, profile = false, renderer = false) {
  const chat = useChat();
  const transcript = useContext(CallTranscript);
  useCallProbe(profile ? peer : undefined);
  const latest = useRef<typeof chat | null>(null);
  useLayoutEffect(() => {
    latest.current = chat;
    return () => { latest.current = null; };
  }, [chat]);

  function openHistory() {
    const current = latest.current;
    if (current?.account.id === chat.account.id && current.connection !== 'revoked') current.calls?.openHistory();
  }

  const direct = !!peer && isCallContact(chat, peer);
  const roster = profile && peer?.group && chat.calls?.canGroupCall ? groupCallRoster(peer, chat.account.id) : [];
  const prompt: CallPrompt | undefined = peer && (direct || roster.length)
    ? { peer, account: chat.account.id, roster, live: chat.calls?.current?.id } : undefined;

  function start(kind: CallChoice) {
    const current = latest.current;
    if (!current || !peer || current.account.id !== chat.account.id) return 'This account is no longer available.';
    if (current.calls?.current) return 'Finish your current call before starting another.';
    if (!renderer && kind === 'video') return 'Video isn’t available in this version of Pepper.';
    const error = chooseCall(current, peer, kind);
    if (error) return error;
    if (current.calls?.historyOpen) current.calls.closeHistory();
    transcript(peer.id);
  }

  return { openHistory, prompt, start };
}

export function useCallPrompt(request: CallPrompt, renderer: boolean, close: () => void) {
  const chat = useChat();
  const peer = chat.contacts.find(person => person.id === request.peer.id);
  const { start } = useCalls(peer, false, renderer);
  useCallProbe(peer);
  const [error, setError] = useState<string>();
  const sent = useRef(false);
  const { roster } = request;
  const members = roster.length ? groupCallRoster(peer, request.account) : [];
  const valid = chat.account.id === request.account && chat.connection !== 'revoked' &&
    chat.calls?.current?.id === request.live && !!peer && (roster.length
      ? members.length === roster.length && roster.every(r => members.some(m => m.person.id === r.person.id))
      : isCallContact(chat, peer));
  useLayoutEffect(() => { if (!valid) close(); }, [valid, close]);
  const options = roster.length ? [{ kind: 'voice', title: 'Start voice call' }] as const : callOptions;
  function select(kind: CallChoice) {
    if (!valid || sent.current) return;
    sent.current = true;
    const reason = start(kind);
    if (!reason) return close();
    sent.current = false;
    setError(reason);
  }
  return { error, options, select, title: roster.length ? 'Group voice call' : 'Call back' };
}

export function useCallShell(split: boolean, releasePlayback: () => Promise<void>) {
  const chat = useChat();
  const account = chat.account.id;
  const calls = chat.connection === 'revoked' ? undefined : chat.calls;
  const current = calls?.current;
  const supported = !!calls;
  // A single account session owns the selection and both scroll offsets.
  // They survive closing the panel, but never persist across sign-outs.
  const historyPosition = useMemo(() => ({
    account, missed: false, all: { y: 0 }, filtered: { y: 0 },
  }), [account]);
  const audio = calls?.audioClaimed ?? (!!current && current.phase !== 'incoming' && current.phase !== 'failed');
  useLayoutEffect(() => {
    if (supported) return onPrepareCallAudio(releasePlayback);
  }, [supported, releasePlayback]);
  const [previous, remember] = useState<{ account: string; call: LiveCall }>();
  // The controller removes current on hangup. Only leave a short confirmation
  // in the expanded view. Never interrupt another chat or another account.
  useLayoutEffect(() => {
    if (current) remember(current.minimized || current.phase === 'failed' ? undefined : { account, call: current });
    else if (!supported || previous?.account !== account) remember(undefined);
    else {
      const timer = setTimeout(() => remember(undefined), 1400);
      return () => clearTimeout(timer);
    }
  }, [account, current, supported, previous?.account]);
  const display = current ?? (calls && previous?.account === account ? previous.call : undefined);
  const expanded = !!display && !display.minimized;
  return {
    calls, display, expanded, historyPosition,
    audio,
    covered: expanded || (!!calls?.historyOpen && !split),
    dismiss: () => {
      if (current?.phase === 'failed') calls?.end(current.id);
      else if (current && calls) calls.minimize(current.id, true);
      else remember(undefined);
    },
  };
}

export type CallDisplay = { calls: CallActions; call: LiveCall; dismiss: () => void };

// A sync, a history row or an offscreen mount isn't a displayed invitation.
// Give the expanded answer controls a paint before acknowledging this ID.
export function useCallPresentation({ calls, call }: CallDisplay, visible: boolean, onScreen?: () => boolean) {
  const reported = useRef<string | undefined>(undefined);
  const id = visible && calls.presented && calls.current?.id === call.id &&
    call.phase === 'incoming' && !call.room && !call.minimized ? call.id : undefined;
  const acknowledge = useEffectEvent((expected: string) => {
    if (expected !== id || reported.current === id || (onScreen && !onScreen())) return;
    reported.current = expected;
    calls.presented?.(expected);
  });
  useLayoutEffect(() => {
    if (!id || reported.current === id) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => acknowledge(id));
    });
    return () => cancelAnimationFrame(frame);
  }, [id]);
}

export type HistoryPosition = ReturnType<typeof useCallShell>['historyPosition'];

// The list owns no navigation state. Retain it through Back so a quick
// reversal resumes the same surface, with the same scroll and filter.
export function useHistorySlide(open: boolean, reduced: boolean) {
  const [state, set] = useState({ open: false, moving: false, reverse: false, id: 0 });
  if (state.open !== open || (state.moving && reduced)) {
    set({ open, moving: !reduced, reverse: state.moving, id: state.id + 1 });
  }
  const settle = useCallback((id: number) => {
    set(current => current.id === id && current.moving ? { ...current, moving: false } : current);
  }, []);
  useEffect(() => {
    if (!state.moving) return;
    // Animation completion can be lost if the window is hidden.
    const timeout = setTimeout(() => settle(state.id), 500);
    return () => clearTimeout(timeout);
  }, [state, settle]);
  return { ...state, settle };
}

export function useCallHistory(calls: CallActions, session: HistoryPosition) {
  const { contacts } = useChat();
  const [missed, setMissed] = useState(session.missed);
  function filter(value: boolean) {
    session.missed = value;
    setMissed(value);
  }
  const rows = useMemo(() => {
    const people = new Map(contacts.filter(p => !p.deleted).map(p => [p.id, p]));
    return calls.history.filter(row => !missed || row.outcome === 'missed')
      .sort((a, b) => b.startedAt - a.startedAt)
      .map(row => ({ row, peer: people.get(row.peer) }));
  }, [contacts, calls.history, missed]);
  return { rows, missed, filter, position: missed ? session.filtered : session.all };
}

export function useCallStatus({ calls, call }: CallDisplay, hasRenderer = false) {
  const { contacts, account } = useChat();
  const peer = contacts.find(p => p.id === call.peer && !p.deleted);
  const failed = call.phase === 'failed';
  const ended = !calls.current || failed;
  const visual = callVisual(call, calls, hasRenderer);
  const { remoteWidth: width = 0, remoteHeight: height = 0 } = call.visual ?? {};
  // Keep the viewport through minimize, but reset on rotation or a new source.
  const orientation = visual.remote === 'screen' && width && height ? (width > height ? 'wide' : 'tall') : undefined;
  const corner = useMemo(() => ({ current: 'bottomRight' as Corner }), [call.id]);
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
  const name = peer?.name ?? 'Unknown contact';
  const video = !call.room && hasRenderer && calls.video === true && call.kind === 'video';
  const status = !calls.current ? 'Call ended' : callStatus(call, now, visual.sending);
  // The avatar stage has space for the share state. Keep the clock and
  // route in the header, and retain the standalone status for overlays.
  const share = call.phase === 'active' && !call.minimized && visual.sharing && visual.remote === 'off'
    ? visual.sending : undefined;
  return {
    visual, width, height, saved, corner,
    peer, name, ended, failed, output, status,
    waiting: !ended && (call.phase === 'calling' || call.phase === 'ringing' ||
      call.phase === 'connecting' || call.phase === 'reconnecting'),
    routeLabel: ended ? undefined : callRouteLabel(call),
    stageStatus: ended ? status : callStatus(call, now, share ? undefined : visual.sending, 'stage'),
    subtitle: call.phase === 'incoming' ? status : share ?? (video ? 'Video call' : 'Voice call'),
    incoming: !ended && call.phase === 'incoming',
    canMute: !ended && (visual.setup || call.phase === 'active' || call.phase === 'reconnecting' || call.phase === 'connecting'),
    roster: call.room && !ended ? groupCallRoster(peer, account.id, call.room, call.phase) : [],
    leave: call.phase === 'incoming' ? 'Decline' : call.room ? 'Leave' : 'End call',
    answer: call.room ? 'Join' : call.kind === 'video' ? 'Audio only' : 'Answer',
    video,
  };
}

export function historyLabel(missed: number) {
  return missed > 0 ? `Calls · ${missed} missed` : 'Calls';
}
