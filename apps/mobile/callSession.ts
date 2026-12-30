import type { AudioRoute, CallActions, CallKind, CallRecord, LiveCall, VisualSource } from './calling';

type Cue = 'incoming' | 'connecting' | 'ringback' | 'connected' | 'busy' | 'reconnecting' | 'disconnected' | 'stop';
type Capabilities = { video: boolean; screenSend: boolean; screenReceive: boolean };
type VisualStatus = {
  pictureActive?: boolean;
  restorePicture?: boolean;
  generation: number;
  ready: boolean;
  dual?: boolean;
  localCamera?: boolean;
  remoteCamera?: boolean;
  local: VisualSource;
  remote: VisualSource;
  remoteWidth?: number;
  remoteHeight?: number;
};
const noPicture = { dual: false, localCamera: false, remoteCamera: false, remote: 'off', remoteWidth: undefined, remoteHeight: undefined } as const;

export type CallCommand =
  | { action: 'sync'; ringVideo?: boolean; holding?: string; adoptVisual?: { id: string; event: string }; probe?: string; after?: number; media?: Capabilities }
  | { action: 'seen'; through: number }
  | { action: 'ringing'; id: string }
  | { action: 'invite'; id: string; peer: string; mode?: 'video' }
  | { action: 'accept'; id: string; mode?: CallKind }
  | { action: 'camera' | 'screen'; id: string; enabled: boolean }
  | { action: 'decline' | 'cancel' | 'end'; id: string }
  | { action: 'signal'; id: string; generation: number; data: string };

export type Observation = { action: 'observe' | 'observation'; id: string; endpoint: string; generation: number };
export type ObservationReply = { version: 1; owner: string; addresses?: string[]; ttlMs?: number; endpoint?: string; address?: string | null };

type Party = { mode?: CallKind; id: string; peer: string; direction: 'incoming' | 'outgoing'; startedAt: number; answeredAt: number | null };
type Active = Party & { ringing?: boolean; adoptVisual?: boolean; ringEvent?: string; camera?: boolean; screen?: boolean; screenPending?: boolean; peerMedia?: Capabilities; peerScreen?: boolean; peerCamera?: boolean; state: 'ringing' | 'connected'; expiresAt: number; signal: null | { generation: number; data: string } };
export type CallPage = {
  version: 1;
  callsRevision?: number;
  callsAdoptVisual?: number;
  callsRingback?: number;
  videoPeers?: string[];
  callsObservation?: number;
  callsHome?: number;
  callsGroupVoice?: number;
  callsRing?: number;
  callsRingVideo?: number;
  ringRegistered?: boolean;
  more?: boolean;
  peers: string[];
  active: Active | null;
  history: (Party & { seq: number; endedAt: number; outcome: 'completed' | 'missed' | 'declined' | 'canceled' | 'interrupted' })[];
  missed: number;
  seen: number;
};

// The native module owns capture, codecs, playout and the isolated media endpoint.
// No raw frames, paths or remote addresses go into the mailbox database.
export type VoiceEngine = Partial<Pick<import('./ringEnrollment').RingEngine,
  'incomingCallsSupported' | 'ringStatus' | 'ringAction' | 'ringDecide' | 'ringRelease' | 'ringPresent'>> & {
  voiceSupported?: boolean;
  ringVideoSupported?: boolean;
  videoSupported?: boolean;
  voiceCameraAvailable?(): Promise<boolean>;
  voiceCameraQuality?(mode: import('./cameraQuality').CameraQuality): Promise<boolean>;
  screenSendSupported?: boolean;
  screenReceiveSupported?: boolean;
  voiceMediaPermission?(): Promise<boolean>;
  voiceAdoptVisual?(id: string, event: string): Promise<boolean>;
  voiceDetachVisual?(id: string, event: string): Promise<boolean>;
  voiceOpenMedia?(id: string, caller: boolean): Promise<string>;
  voiceCamera?(id: string, enabled: boolean): Promise<boolean>;
  flipCameraSupported?: boolean;
  voiceFlipCamera?(id: string): Promise<boolean>;
  voiceContinuationSupported?: boolean;
  voiceBackgroundReady?(id: string): boolean;
  voiceWait?(id: string, ms: number): Promise<boolean>;
  addListener?(event: 'onVoiceAction', listener: (event: VoiceAction) => void): { remove(): void };
  voiceLease?(id: string, remainingMs: number): Promise<boolean>;
  voiceCameraPermissionPending?(id: string): boolean;
  voiceScreenIntent?(id: string): boolean;
  voiceCameraIntent?(id: string): boolean;
  voiceScreenPermissionPending?(id: string): boolean;
  voiceScreen?(id: string, enabled: boolean): Promise<boolean>;
  voiceVisualStatus?(id: string): Promise<VisualStatus>;
  voicePictureInPictureSupported?: boolean;
  voicePictureInPicture?(id: string): Promise<boolean>;
  voiceStopPictureInPicture?(id: string): Promise<boolean>;
  voiceTone?(id: string, cue: Cue): Promise<boolean>;
  voiceRingOffer?(id: string, expiresAt: number, video: boolean): Promise<boolean>;
  voiceRing?(id: string, expiresAt: number): Promise<boolean>;
  voiceVideoSpeaker?(id: string): Promise<boolean>;
  voiceAudioRoute?(id: string): Promise<string>;
  voiceChooseAudioRoute?(id: string): Promise<boolean>;
  voicePermission(): Promise<boolean>;
  voiceOpen(id: string, caller: boolean): Promise<string>;
  voiceConnect(id: string, remoteOffer: string, muted: boolean): Promise<boolean>;
  voiceHome?(id: string, command: string): Promise<string>;
  voiceProbe?(id: string, paired: string, home: string): Promise<boolean>;
  voiceConfirm?(id: string, paired: string, report: string): Promise<string>;
  voiceConnectObserved?(id: string, remoteOffer: string, muted: boolean): Promise<boolean>;
  voiceMute(id: string, muted: boolean): Promise<boolean>;
  voiceAlive(id: string): Promise<boolean>;
  voiceClose(id: string): Promise<void>;
};

export function hasVoiceEngine(engine: Partial<VoiceEngine> | undefined): engine is VoiceEngine {
  return !!engine && engine.voiceSupported !== false && (['voicePermission', 'voiceOpen', 'voiceConnect', 'voiceMute', 'voiceAlive', 'voiceClose'] as const)
    .every(method => typeof engine[method] === 'function');
}

type HomeTrials = typeof import('./callHomes').startHomeTrials;
type Binding = {
  request(command: CallCommand): Promise<CallPage>;
  mediaVersion?(): number | undefined;
  continuation?(): boolean;
  screenRequiresContinuation?: boolean;
  ownerURL?: string;
  homes?(trial: Omit<Parameters<HomeTrials>[0], 'self' | 'request'>): ReturnType<HomeTrials>;
  observation?(command: Observation): Promise<ObservationReply>;
  engine: VoiceEngine;
  approved(peer: string): boolean;
  uuid(): string;
  prepareAudio?(): Promise<void>;
  publish(actions: CallActions | undefined): void;
  failed(message: string): void;
};
type VoiceAction = { id: string; action: 'end' | 'stopScreen' | 'mute'; muted?: boolean };
type Retry = { generation: number; at: number; sent: boolean; dialing: boolean; revoked?: boolean };
type Attempt = {
  confirmed?: { revision?: number };
  retry?: Retry;
  leaseUntil?: number;
  wantCamera?: boolean;
  visual?: Capabilities;
  adopting?: boolean;
  retryAdoption?: number;
  adopted?: boolean;
  checkingVisual?: boolean;
  pictureActive?: boolean;
  pictureRequest?: { until: number };
  generation?: number;
  operation: number;
  trackOperation?: Partial<Record<'camera' | 'screen', number>>;
  muteRevision: number;
  offeredSpeaker?: boolean;
  requested?: CallCommand;
  requestedAt?: number;
  awaitingPresenter?: boolean;
  id: string; peer: string; caller: boolean;
  homes?: ReturnType<HomeTrials>;
  observed?: boolean;
  queryingRoute?: symbol;
  setupAt?: number;
  unconfirmedAccept?: boolean;
  lostAt?: number; opening?: boolean; local?: string; connected?: boolean; connecting?: boolean; startedAt: number;
};

function recent(page: CallPage): CallRecord[] {
  return page.history.slice().reverse().map(row => ({
    id: row.id, peer: row.peer, kind: row.mode === 'video' ? 'video' : 'voice', incoming: row.direction === 'incoming',
    startedAt: row.startedAt,
    durationMs: row.answeredAt === null ? 0 : Math.max(0, row.endedAt - row.answeredAt),
    outcome: row.outcome === 'canceled' ? 'cancelled' : row.outcome === 'interrupted' ? 'failed' : row.outcome,
  }));
}

// One instance per signed-in device. Commands are ordered independently of
// message sends. Never infer permission to open the microphone from a snapshot.
export function createCalls(binding: Binding) {
  const { engine, approved } = binding;
  let disposed = false;
  let snapshot: CallPage | undefined;
  let publishedVideo = false;
  let attempt: Attempt | undefined;
  let current: LiveCall | undefined;
  // The system owns the answer and audio even after React remounts. A
  // paired snapshot alone never adopts that audio or opens a second call.
  // A system answer can borrow visual controls after foreground verification.
  // Keep it out of the attempt that owns mic, liveness, mute and hangup.
  let systemVisual: (Attempt & { event: string; nextGrant: number }) | undefined;
  let systemCall: Active | undefined;
  let checkingSystem: Active | undefined;
  let refresh = 0;
  let checkingRefresh = 0;
  let deferredRing: Active | undefined;
  let presentations = 0;
  let presentAfter = 0;
  let preparedSystemCall: string | undefined;
  const ring = engine.incomingCallsSupported && engine.ringPresent && engine.ringStatus && engine.ringAction
    ? engine as VoiceEngine & import('./ringEnrollment').RingEngine : undefined;
  let deciding: Active | undefined;
  let decisionDeadline = 0;
  async function inspectSystem() {
    const live = systemCall;
    if (!ring || !live || (checkingSystem === live && checkingRefresh === refresh)) return;
    const observedRefresh = refresh;
    checkingRefresh = refresh;
    checkingSystem = live;
    try {
      const status = JSON.parse(await ring.ringStatus());
      if (disposed || observedRefresh !== refresh || live !== systemCall || !approved(live.peer)) return;
      if (live.state === 'ringing') {
        // Every attempt follows a fresh owner snapshot. Resolving, a prior
        // session still closing and an ambiguous status all retain OS ownership.
        const remaining = live.expiresAt - Date.now();
        if (paused || inBackground || !live.ringEvent || !(remaining > 0 && remaining <= 30000)) return;
        // Android may put the incoming alert in the shade without showing
        // a heads-up. Mirror only that exact confirmed alert on unlock.
        // Keep audio, receipt and both decisions with the native owner.
        // A foreground-service request can fail after Android accepted
        // dispatch. Allow another tap only if the same alert is still live.
        if (deciding === live && performance.now() >= decisionDeadline) deciding = undefined;
        const visible = ring.ringDecide && status.active === true && status.state === 'ringing' &&
          status.callId === live.id && status.ringingEvent === live.ringEvent;
        if (visible && !current) {
          current = { id: live.id, peer: live.peer, kind: 'voice', phase: 'incoming', muted: false, minimized: false };
          emit();
        } else if (!visible && current?.phase === 'incoming') {
          current = undefined;
          emit();
        }
        if (status.active === true && status.state === 'resolving' &&
            status.resolvingEvent === live.ringEvent && ring.ringRelease) {
          // A separate scoped connection can stall while the authenticated
          // foreground path still works. Re-read the owner *after* native
          // retires the ticket. Only the subsequent fallbackEvent may ring.
          if (await ring.ringRelease(live.ringEvent, live.expiresAt) && !disposed && systemCall === live) sync();
          return;
        }
        if (status.active !== false || status.state !== 'idle') return;
        if (!status.pairing || status.available === false || status.fallbackEvent === live.ringEvent) {
          // Either this installation has no system registration or native
          // explicitly retired this ticket before handing anything to the OS.
          systemCall = undefined;
          current = { id: live.id, peer: live.peer, kind: live.mode === 'video' ? 'video' : 'voice',
            phase: 'incoming', muted: false, minimized: false };
          emit();
        } else if (presentations < 3 && Date.now() >= presentAfter) {
          // Native deduplicates by event, including OS-filtered reports.
          // An accepted bridge request alone doesn't prove the phone rang.
          presentations++;
          presentAfter = Date.now() + 900;
          const accepted = await ring.ringPresent(live.ringEvent, live.expiresAt);
          if (!accepted && systemCall === live) nextSync = Math.min(nextSync, presentAfter);
        }
        return;
      }
      // Native ownership is already established. Let a mounted composer
      // collect the interrupted voice note without reopening either device.
      if (status.active && status.callId === live.id && preparedSystemCall !== live.id &&
          ['connecting', 'connected', 'reconnecting'].includes(status.state)) {
        preparedSystemCall = live.id;
        void binding.prepareAudio?.().catch(() => {});
      }
      if (!status.active || status.callId !== live.id ||
          (status.state !== 'connected' && status.state !== 'reconnecting')) {
        releaseSystemVisual();
        if (current) {
          current = undefined;
          emit();
        }
        return;
      }
      const phase = status.state === 'connected' ? 'active' : 'reconnecting';
      if (current?.id !== live.id || current.phase !== phase || current.muted !== status.muted) {
        current = { id: live.id, peer: live.peer, kind: 'voice', phase, connectedAt: live.answeredAt ?? live.startedAt,
          visual: current?.id === live.id ? current.visual : undefined,
          audioRoute: current?.id === live.id ? current.audioRoute : undefined,
          muted: status.muted === true, minimized: current?.id === live.id && current.minimized };
        emit();
      }
      if (phase === 'active' && !paused && !inBackground && live.ringEvent && snapshot?.callsAdoptVisual === 1 &&
          engine.voiceAdoptVisual && capabilities()) {
        if (!systemVisual) {
          systemVisual = { id: live.id, peer: live.peer, caller: false, event: live.ringEvent,
            connected: true, startedAt: live.startedAt, operation: 0, muteRevision: 0, nextGrant: 0 };
          if (!live.adoptVisual) sync();
        }
        adoptVisual(systemVisual, systemVisual.event);
      }
      if (systemVisual) inspectVisual(systemVisual);
    } catch {
      // An unavailable bridge cannot authorize a second answer.
    } finally {
      if (checkingSystem === live && checkingRefresh === observedRefresh) checkingSystem = undefined;
    }
  }
  function decideRing(live: Active, id: string, answer: boolean) {
    if (disposed || paused || inBackground || live !== systemCall || deciding === live ||
        !live.ringEvent || live.id !== id || !approved(live.peer) || !canAnswer(id, 'voice') || !ring?.ringDecide) return;
    deciding = live;
    decisionDeadline = performance.now() + 2000;
    void ring.ringDecide(id, live.ringEvent, answer).catch(() => false).then(ok => {
      if (!ok && deciding === live) deciding = undefined;
      if (!disposed && live === systemCall) sync();
    });
  }
  function systemAction(id: string, action: 'mute' | 'unmute' | 'end') {
    if (!disposed && ring && systemCall?.id === id && current?.id === id)
      void ring.ringAction(id, action).then(() => inspectSystem(), () => {});
  }
  let history: CallRecord[] = [];
  let historyOpen = false;
  let permission: { preparing: boolean; outgoing?: LiveCall } | undefined;
  let resumePermission: (() => void) | undefined;
  let foreground: Promise<void> | undefined;
  let paused = false;
  let inBackground = false;
  let pulseId = 0;
  const canRetain = () => !!engine.voiceLease && binding.continuation?.() === true;
  let syncing = false;
  let dirty = false;
  let reloadHistory = false;
  let pendingSeen = 0;
  let closing: Extract<CallCommand, { id: string }> | undefined;
  let consentPending = false;
  let chain = Promise.resolve();
  let nextSync = 0;
  let revision: number | undefined;
  let checking = false;
  let renewedAt = 0;
  const observed = new Map<object, string>();
  const foregroundPeer = () => Array.from(observed.values()).at(-1);

  function observe(peer: string) {
    const key = {};
    const previous = foregroundPeer();
    if (!disposed && approved(peer)) {
      observed.set(key, peer);
      if (peer !== previous && !current) sync();
    }
    return () => { observed.delete(key); };
  }

  const valid = (a: Attempt) => !disposed && (attempt === a || systemVisual === a) && approved(a.peer);
  const available = (peer: string) => !disposed && !inBackground && !closing && !current && !systemCall &&
    !attempt && Date.now() - renewedAt < 45000 && !!snapshot?.peers.includes(peer) && approved(peer);

  // Desktop cameras can be unplugged between calls. Refresh the native
  // launch-time value without delaying a heartbeat or changing a live offer.
  let cameraPresent: boolean | undefined;
  let nextCameraCheck = 0;
  let checkingCamera = false;
  async function refreshCamera() {
    if (!engine.voiceCameraAvailable || checkingCamera || binding.mediaVersion?.() !== 1 ||
        current || systemCall || permission || attempt || inBackground || Date.now() < nextCameraCheck) return;
    nextCameraCheck = Date.now() + 15000;
    checkingCamera = true;
    let present = false;
    try { present = await engine.voiceCameraAvailable() === true; }
    catch { /* Unavailable until the next device check. */ }
    finally { checkingCamera = false; }
    if (disposed || inBackground || paused || current || systemCall || permission || attempt ||
        present === (cameraPresent ?? engine.videoSupported)) return;
    cameraPresent = present;
    emit();
    sync();
  }

  function capabilities(): Capabilities | undefined {
    if (binding.mediaVersion?.() !== 1 || typeof engine.voiceOpenMedia !== 'function' ||
        typeof engine.voiceVisualStatus !== 'function') return;
    const video = (cameraPresent ?? engine.videoSupported) === true && typeof engine.voiceMediaPermission === 'function' &&
      typeof engine.voiceCamera === 'function';
    const screenSend = engine.screenSendSupported === true && typeof engine.voiceScreen === 'function' &&
      (!binding.screenRequiresContinuation || canRetain());
    const screenReceive = engine.screenReceiveSupported === true;
    if (video || screenSend || screenReceive) return { video, screenSend, screenReceive };
  }
  const supports = (peer: string, kind: CallKind) =>
    kind === 'voice' || (kind === 'video' && !!capabilities()?.video && !!snapshot?.videoPeers?.includes(peer));
  const canStart = (peer: string, kind: CallKind) => !permission && available(peer) && supports(peer, kind);
  const expired = (live: Active) => live.direction === 'incoming' && live.state === 'ringing' &&
    Number.isFinite(live.expiresAt) && live.expiresAt <= Date.now();
  const canAnswer = (id: string, kind: CallKind) =>
    current?.id === id && current.phase === 'incoming' && snapshot?.active?.id === id && !expired(snapshot.active) &&
    (kind === 'voice' || (kind === 'video' && current.kind === 'video' && !!capabilities()?.video));

  function closeMedia() {
    const last = attempt;
    attempt = undefined;
    consentPending = false;
    last?.homes?.stop();
    if (last?.opening) void engine.voiceClose(last.id).catch(() => {});
  }

  // Output selection follows the device, including native lock-screen calls.
  // A picker result only requests a refresh. The OS owns the actual route.
  let routeQuery: symbol | undefined;
  let picker: string | undefined;
  function readOutput() {
    if (disposed || inBackground || current?.phase !== 'active' || !engine.voiceAudioRoute || routeQuery) return;
    const { id } = current;
    const token = routeQuery = Symbol();
    void engine.voiceAudioRoute(id).catch(() => 'other').then(value => {
      if (routeQuery !== token) return;
      routeQuery = undefined;
      if (disposed || inBackground || current?.id !== id || current.phase !== 'active') return;
      const route: AudioRoute = value === 'speaker' || value === 'receiver' || value === 'bluetooth' ||
        value === 'wired' ? value : 'other';
      if (current.audioRoute === route) return;
      current = { ...current, audioRoute: route };
      emit();
    });
  }

  function chooseAudioRoute(id: string) {
    if (disposed || inBackground || picker || current?.phase !== 'active' || current.id !== id ||
        !engine.voiceChooseAudioRoute) return;
    picker = id;
    void engine.voiceChooseAudioRoute(id).catch(() => false).then(() => {
      if (picker !== id) return;
      picker = undefined;
      routeQuery = undefined;
      readOutput();
    });
  }

  // Local effects only. Native owns focus, quiet mode and system incoming
  // calls. A mailbox refresh must never restart a loop or replay a chime.
  // Media and signaling end immediately. Keep only the outcome visible
  // long enough to hear the terminal cue, without blocking a new ring.
  let outcome: LiveCall | undefined;
  let dismissal: ReturnType<typeof setTimeout> | undefined;
  function clearOutcome() {
    clearTimeout(dismissal);
    outcome = undefined;
  }
  function finish(call: LiveCall, failure: string) {
    if (disposed || inBackground || !approved(call.peer)) return;
    clearOutcome();
    outcome = { id: call.id, peer: call.peer, kind: call.kind, phase: 'failed',
      failure, muted: false, minimized: call.minimized };
    dismissal = setTimeout(() => {
      outcome = undefined;
      emit();
    }, 2200);
  }

  let sounding: { id: string; phase: LiveCall['phase'] } | undefined;
  let reconnectTone: ReturnType<typeof setTimeout> | undefined;
  function play(id: string, cue: Cue) {
    const live = snapshot?.active;
    if (cue === 'incoming' && live?.id === id && Number.isSafeInteger(live.expiresAt)) {
      const alert = engine.voiceRingOffer
        ? engine.voiceRingOffer(id, live.expiresAt, live.mode === 'video')
        : engine.voiceRing?.(id, live.expiresAt);
      if (alert) {
        void alert.catch(() => false);
        return;
      }
    }
    void engine.voiceTone?.(id, cue).catch(() => false);
  }

  function feedback() {
    if (!engine.voiceTone) return;
    const next = disposed || paused || inBackground || systemCall || permission ? undefined : current;
    const last = sounding;
    if (last?.id === next?.id && last?.phase === next?.phase) return;
    clearTimeout(reconnectTone);
    sounding = next && { id: next.id, phase: next.phase };
    if (last && last.id !== next?.id) {
      if (disposed || inBackground || next || systemCall || last.phase === 'incoming') play(last.id, 'stop');
      else play(last.id, outcome?.id === last.id ? 'busy' : 'disconnected');
    }
    if (!next) return;
    const { id, phase } = next;
    if (phase === 'reconnecting') {
      reconnectTone = setTimeout(() => {
        if (sounding?.id === id && sounding.phase === phase) play(id, 'reconnecting');
      }, 500);
    } else if (phase === 'active') {
      play(id, last?.phase === 'reconnecting' || !last ? 'stop' : 'connected');
    } else if (phase !== 'failed') {
      // A quick answer may go from Calling directly to Connecting.
      if (phase === 'connecting' && last?.id === id && last.phase === 'calling') return;
      play(id, phase === 'ringing' ? 'ringback' : phase === 'calling' ? 'connecting' : phase);
    }
  }

  // Only a mounted incoming call surface can acknowledge presentation.
  // OS-owned screens send their own scoped receipt. This optional hint must
  // never delay an answer or apply an older snapshot over a newer call.
  let acknowledged: string | undefined;
  function presented(id: string) {
    if (disposed || paused || inBackground || permission || systemCall || attempt || closing ||
        id === acknowledged || snapshot?.callsRingback !== 1 || !canAnswer(id, 'voice') ||
        current?.minimized || !current || !approved(current.peer)) return;
    acknowledged = id;
    void binding.request({ action: 'ringing', id }).catch(() => {});
  }

  function emit() {
    if (disposed || !snapshot) return;
    if (outcome && (current || permission || systemCall || !approved(outcome.peer))) clearOutcome();
    feedback();
    if (current?.phase !== 'active') {
      picker = undefined;
      routeQuery = undefined;
    } else if (!current.audioRoute) readOutput();
    const media = capabilities();
    publishedVideo = !!media?.video;
    const owner = attempt ?? systemVisual;
    const live = owner?.pictureActive && current?.id === owner.id ? { ...current, pictureActive: true } : current;
    const alert = current?.phase === 'incoming' ? systemCall : undefined;
    const actions: CallActions = {
      presented,
      chooseAudioRoute: current?.phase === 'active' && engine.voiceChooseAudioRoute ? chooseAudioRoute : undefined,
      observe, video: publishedVideo, audioClaimed: !!(attempt || permission?.preparing || systemCall?.state === 'connected'),
      current: live ?? permission?.outgoing ?? outcome, history, historyOpen, missed: snapshot.missed,
      busy: !!(outcome || current || systemCall || permission || attempt || closing),
      canCall: canStart,
      start(peer, kind) {
        if (canStart(peer, kind)) void consent(peer, kind);
      },
      answer(id, kind) {
        if (alert && kind === 'voice') return decideRing(alert, id, true);
        if (systemCall) return;
        if (current && canAnswer(id, kind) && !permission && !attempt)
          void consent(current.peer, kind, id);
      },
      end: alert ? id => decideRing(alert, id, false) : end,
      camera: (owner?.visual?.video || owner?.wantCamera) ? (id, enabled) => chooseVisual(id, 'camera', enabled) : undefined,
      screen: owner?.visual?.screenSend ? (id, enabled) => chooseVisual(id, 'screen', enabled) : undefined,
      pictureInPicture: owner && hasPicture(owner) ? id => {
        if (id === owner.id) void pictureInPicture(owner);
      } : undefined,
      flipCamera: owner?.visual?.video && engine.flipCameraSupported !== false && engine.voiceFlipCamera ? id => {
        if (owner?.id === id && cameraActive(visualView(owner)) && current?.phase === 'active')
          void engine.voiceFlipCamera!(id).catch(() => {});
      } : undefined,
      mute(id, muted) {
        if (!disposed && permission?.outgoing?.id === id) {
          permission.outgoing = { ...permission.outgoing, muted };
          return emit();
        }
        if (systemCall) return systemAction(id, muted ? 'mute' : 'unmute');
        const a = attempt;
        if (!a || !valid(a) || current?.id !== id || a.id !== id || current.muted === muted) return;
        if (!a.connected) {
          current = { ...current, muted };
          emit();
          return;
        }
        const revision = ++a.muteRevision;
        void engine.voiceMute(id, muted).then(ok => {
          if (!valid(a) || current?.id !== id || revision !== a.muteRevision) return;
          if (!ok) return fail(a, 'mute');
          current = { ...current, muted };
          emit();
        }, () => { if (revision === a.muteRevision) fail(a, 'mute'); });
      },
      minimize(id, minimized) {
        if (!disposed && permission?.outgoing?.id === id) {
          permission.outgoing = { ...permission.outgoing, minimized };
          return emit();
        }
        if (!disposed && current?.id === id) {
          const active = attempt ?? systemVisual;
          if (!minimized && current.minimized && active && (active.pictureActive || active.pictureRequest)) {
            active.pictureRequest = undefined;
            void engine.voiceStopPictureInPicture?.(id).catch(() => {});
          }
          if (minimized && active && current.visual?.pendingSource) {
            turnOff(active, current.visual.pendingSource);
            if (current?.id !== id) return;
          }
          current = { ...current, minimized };
          emit();
        }
      },
      openHistory() {
        if (disposed) return;
        historyOpen = true;
        emit();
        markSeen();
      },
      closeHistory() { if (!disposed) { historyOpen = false; emit(); } },
    };
    binding.publish(actions);
  }

  function markSeen() {
    const seq = snapshot?.history.at(-1)?.seq;
    if (historyOpen && seq && snapshot?.missed && seq > pendingSeen) {
      pendingSeen = seq;
      enqueue({ action: 'seen', through: seq });
    }
  }

  async function consent(peer: string, kind: CallKind, incoming?: string) {
    if (disposed || !approved(peer)) return;
    const requestedAt = Date.now();
    const id = incoming ?? binding.uuid();
    const ticket = { preparing: false, outgoing: incoming ? undefined : {
      id, peer, kind, phase: 'calling' as const, muted: false, minimized: false,
    } };
    permission = ticket;
    emit();
    const video = kind === 'video';
    const allowed = await (video ? engine.voiceMediaPermission!() : engine.voicePermission()).catch(() => false);
    // Android may report background while its permission dialog is up. A
    // fresh mailbox page on resume must still authorize this contact.
    if (foreground) await foreground;
    if (disposed || permission !== ticket) return;
    function eligible() {
      if (!approved(peer)) return false;
      const expired = Date.now() - requestedAt >= 30000;
      if (incoming) return !expired && current?.peer === peer && canAnswer(incoming, kind);
      if (!expired && available(peer) && supports(peer, kind)) return true;
      if (!paused && !inBackground) binding.failed(expired ? 'Call setup timed out. Try again.' :
        video ? 'Your contact can’t take a video call right now.' : 'Your contact can’t take a call right now.');
      return false;
    }
    if (!allowed || !eligible()) {
      permission = undefined;
      if (!allowed) binding.failed(video ? 'Allow camera and microphone access to make a video call.' :
        'Check your microphone, audio output and microphone permission.');
      return emit();
    }
    if (binding.prepareAudio) {
      ticket.preparing = true;
      emit();
      const ready = await binding.prepareAudio().then(() => true, () => false);
      if (disposed || permission !== ticket) return;
      if (!ready || !eligible()) {
        permission = undefined;
        if (!ready) binding.failed('Finish recording or close the camera before starting a call.');
        return emit();
      }
    }
    const muted = ticket.outgoing?.muted ?? false;
    const minimized = ticket.outgoing?.minimized ?? false;
    permission = undefined;
    consentPending = true;
    attempt = { id, peer, caller: !incoming, startedAt: Date.now(), wantCamera: video && !minimized,
      operation: 0, muteRevision: 0 };
    current = { id, peer, phase: incoming ? 'connecting' : 'calling', kind, muted, minimized };
    if (video) current.visual = {
      camera: true, screen: false, ready: false, local: 'off', remote: 'off',
      pending: !minimized, pendingSource: minimized ? undefined : 'camera',
    };
    emit();
    if (incoming) enqueue(video ? { action: 'accept', id, mode: 'video' } : { action: 'accept', id });
    else enqueue(video ? { action: 'invite', id, peer, mode: 'video' } : { action: 'invite', id, peer });
  }

  function end(id: string) {
    if (disposed) return;
    if (outcome?.id === id) {
      clearOutcome();
      return emit();
    }
    if (permission?.outgoing?.id === id) {
      permission = undefined;
      return emit();
    }
    endCall(id);
  }

  function endCall(id: string) {
    if (systemCall) return systemAction(id, 'end');
    if (disposed || current?.id !== id) return;
    permission = undefined;
    const action = current.phase === 'incoming' ? 'decline'
      : current.phase === 'calling' || current.phase === 'ringing' ? 'cancel' : 'end';
    closing = { action, id };
    current = undefined;
    closeMedia();
    emit();
    enqueue(closing);
  }

  const failure = {
    invite: 'Call failed', accept: 'Couldn’t answer', open: 'Audio unavailable',
    signal: 'Call failed', connect: 'Couldn’t connect', lease: 'Connection lost',
    mute: 'Microphone unavailable', lost: 'Connection lost',
  };
  function fail(a: Attempt, stage: keyof typeof failure) {
    if (disposed || attempt !== a || current?.id !== a.id) return;
    finish(current, failure[stage]);
    endCall(a.id);
  }

  // The observer is the device's authenticated account endpoint. A peer
  // can never supply an observer, a grant or a replacement endpoint ID.
  async function discover(a: Attempt, local: string, generation = 1): Promise<string> {
    const owner = /^iroh:\/\/([a-f0-9]{64})$/.exec(binding.ownerURL ?? '')?.[1];
    const request = binding.observation;
    if (!owner || snapshot?.callsObservation !== 1 || !request ||
        !engine.voiceProbe || !engine.voiceConfirm || !engine.voiceConnectObserved) return local;
    const expires = Date.now() + 1600;
    async function ask(command: Observation) {
      // Only time out owner requests. Native socket operations are serialized
      // with connect and carry their own timeout and hangup cancellation.
      const remaining = expires - Date.now();
      if (!request || !valid(a) || remaining <= 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([request(command), new Promise<undefined>(resolve => {
          timer = setTimeout(() => resolve(undefined), remaining);
        })]);
      } finally { clearTimeout(timer); }
    }
    try {
      const endpoint: unknown = JSON.parse(local).id;
      if (typeof endpoint !== 'string' || !/^[a-f0-9]{64}$/.test(endpoint)) return local;
      const token = { id: a.id, endpoint, generation };
      const grant = await ask({ action: 'observe', ...token });
      if (!valid(a) || grant?.version !== 1 || grant.owner !== owner ||
          !Array.isArray(grant.addresses) || !grant.addresses.length || grant.addresses.length > 8 ||
          !grant.ttlMs || grant.ttlMs > 5000 || grant.ttlMs < 1) return local;
      const home = JSON.stringify({ id: owner, ips: grant.addresses });
      if (generation === 1) {
        if (!await engine.voiceProbe(a.id, owner, home)) return local;
      } else {
        if (a.retry?.generation !== generation) return local;
        const probe = { op: 'directProbe', generation, paired: owner, home: JSON.parse(home) };
        if (!JSON.parse(await engine.voiceHome!(a.id, JSON.stringify(probe)))?.ok) return local;
      }
      for (let i = 0; i < 3; i++) {
        const report = await ask({ action: 'observation', ...token });
        if (!valid(a) || report?.version !== 1 || report.owner !== owner || report.endpoint !== endpoint) return local;
        if (report.address === null) {
          await new Promise(resolve => setTimeout(resolve, 40));
          continue;
        }
        if (typeof report.address !== 'string') return local;
        const proof = JSON.stringify({ id: endpoint, ips: [report.address] });
        if (generation !== 1 && a.retry?.generation !== generation) return local;
        const result = generation === 1
          ? await engine.voiceConfirm(a.id, owner, proof)
          : await engine.voiceHome!(a.id, JSON.stringify({
            op: 'directConfirm', generation, paired: owner, report: JSON.parse(proof),
          }));
        if (!valid(a) || !result || JSON.parse(result).id !== endpoint) return local;
        if (generation === 1) a.observed = true;
        return result;
      }
    } catch { /* Discovery is optional. The original direct offer remains usable. */ }
    return local;
  }

  // Only the original caller drives the next generation. Neither side
  // switches paths until its home has accepted its own fresh offer and
  // returned the other accepted device's offer for that exact generation.
  function directStatus(a: Attempt, state: 'pending' | 'up' | 'lost') {
    if (!valid(a) || !a.connected || !engine.voiceHome) return;
    const now = Date.now();
    const signal = snapshot?.active?.signal;
    const previous = a.retry;
    // Reoffers are sequential. Budget for both peers' address discovery
    // and signaling inside the native 15-second offer lifetime.
    if (previous && !previous.revoked && !previous.dialing && now - previous.at >= 13000)
      revokeDirect(a, previous);
    if (previous && !previous.revoked && previous.sent && !previous.dialing && signal?.generation === previous.generation) {
      previous.dialing = true;
      void allowDirect(a, previous, signal.data);
      return;
    }
    if (a.caller && (state !== 'lost' || (previous && !previous.revoked && !previous.dialing))) return;
    const generation = a.caller ? (previous?.generation ?? 1) + 1 : signal?.generation;
    if (generation === undefined || !Number.isSafeInteger(generation) || generation > 10000 ||
        generation <= (previous?.generation ?? 1)) return;
    // Leave time for both owner observations, one new handshake and
    // occasional signaling delays. Avoid constant retries on a good home.
    const delay = a.caller && a.lostAt === undefined ? Math.min(60000, 10000 * (generation - 2)) : 5500;
    if (previous && now - previous.at < delay) return;
    const retry = { generation, at: now, sent: false, dialing: false };
    a.retry = retry;
    if (previous && !previous.dialing) revokeDirect(a, previous);
    void prepareDirect(a, retry);
  }

  function revokeDirect(a: Attempt, retry: Retry) {
    if (!valid(a) || retry.revoked) return;
    retry.revoked = true;
    const op = JSON.stringify({ op: 'directRevoke', generation: retry.generation });
    void engine.voiceHome?.(a.id, op).catch(() => {});
  }

  async function prepareDirect(a: Attempt, retry: Retry) {
    const { generation } = retry;
    try {
      const local = await engine.voiceHome!(a.id, JSON.stringify({ op: 'directPrepare', generation }));
      if (!valid(a) || a.retry !== retry || retry.revoked || !local || local.length > 4096) return;
      const offer = await discover(a, local, generation);
      if (!valid(a) || a.retry !== retry || retry.revoked || !offer || offer.length > 4096) return;
      enqueue({ action: 'signal', id: a.id, data: offer, generation });
    } catch { revokeDirect(a, retry); }
  }

  async function allowDirect(a: Attempt, retry: Retry, data: string) {
    try {
      if (typeof data !== 'string' || data.length > 4096) return revokeDirect(a, retry);
      const op = { op: 'directAllow', generation: retry.generation, remote: JSON.parse(data) };
      const result = await engine.voiceHome!(a.id, JSON.stringify(op));
      if (JSON.parse(result)?.ok !== true) revokeDirect(a, retry);
    } catch { revokeDirect(a, retry); }
  }

  // Bind the media surface to the device that actually answered. A contact
  // may have both modern and voice-only devices online when the call starts.
  function visualPair(peer?: Capabilities): Capabilities | undefined {
    const here = capabilities();
    if (!here || !peer) return;
    const video = here.video && peer.video === true;
    const screenSend = here.screenSend && peer.screenReceive === true;
    const screenReceive = here.screenReceive && peer.screenSend === true;
    if (video || screenSend || screenReceive) return { video, screenSend, screenReceive };
  }

  function releaseSystemVisual() {
    const a = systemVisual;
    systemVisual = undefined;
    if (a?.adopted || a?.adopting) void engine.voiceDetachVisual?.(a.id, a.event).catch(() => {});
  }

  function eligiblePair(a: Attempt, event: string) {
    const live = snapshot?.active;
    if (!valid(a) || !a.connected || paused || inBackground || current?.id !== a.id ||
        current.phase !== 'active' || snapshot?.callsAdoptVisual !== 1 ||
        live?.id !== a.id || live.peer !== a.peer || live.state !== 'connected' ||
        (live.mode === 'video' && snapshot.callsRingVideo !== 1)) return;
    if (event ? systemVisual !== a || live.ringEvent !== event || !live.adoptVisual
      : !a.caller || live.direction !== 'outgoing') return;
    return visualPair(live.peerMedia);
  }

  // Opening a second audio session would lose the original OS answer. Only
  // add a dormant visual track, then wait for mutual native readiness.
  function adoptVisual(a: Attempt, event: string) {
    if (a.visual || a.adopting || a.adopted || !engine.voiceAdoptVisual ||
        Date.now() < (a.retryAdoption ?? 0) || !eligiblePair(a, event)) return;
    a.adopting = true;
    a.retryAdoption = Date.now() + 2000;
    void engine.voiceAdoptVisual(a.id, event).then(ok => {
      if (!ok) return;
      const pair = eligiblePair(a, event);
      if (!pair || !current) {
        void engine.voiceDetachVisual?.(a.id, event).catch(() => {});
        return;
      }
      a.adopted = true;
      a.visual = pair;
      current = { ...current, visual: { ready: false, pending: false, camera: pair.video,
        screen: pair.screenSend, local: 'off', remote: 'off' } };
      emit();
      inspectVisual(a);
    }).catch(() => {}).finally(() => { a.adopting = false; });
  }

  function reconcileVisual(a: Attempt, live: Active, command: CallCommand, refreshPending: boolean) {
    if (current?.id !== a.id) return;
    const pair = visualPair(live.peerMedia);
    if (a.visual && current.visual) {
      // A disappearing capability retires the source for this negotiation.
      if (a.visual.video && !pair?.video) {
        a.visual.video = false;
        if (a.wantCamera || current.visual.pendingSource === 'camera' || cameraActive(current.visual))
          turnOff(a, 'camera');
        updateView(a, { camera: false });
      }
      if (a.visual.screenSend && !pair?.screenSend) {
        a.visual.screenSend = false;
        if (current.visual.pendingSource === 'screen' || current.visual.local === 'screen') turnOff(a, 'screen');
        updateView(a, { screen: false });
      }
      if (!pair?.screenReceive) a.visual.screenReceive = false;
    }
    if (a.requested) {
      // Only this tap's reply can arm subsequent presenter updates. An
      // earlier grant may still be arriving after Stop and a second tap.
      if (command === a.requested || a.awaitingPresenter) {
        if (live.screen && !live.peerScreen && Date.now() - (a.requestedAt ?? 0) < 10000) {
          // A delayed grant can arrive after a cancel or redial wake.
          // Let the newer owner read confirm it before opening a picker.
          if (refreshPending) a.awaitingPresenter = true;
          else void publishVisual(a, 'screen');
        } else if (live.peerScreen || !live.screenPending) turnOff(a, 'screen');
        else a.awaitingPresenter = true;
      }
    } else if ((current.visual?.local === 'screen' || current.visual?.pendingSource === 'screen') &&
        (!live.screen || live.peerScreen)) turnOff(a, 'screen');
    if (a.adopted && a.visual && !pair) {
      a.visual = undefined;
      current = { ...current, visual: undefined };
      void engine.voiceDetachVisual?.(a.id, live.ringEvent ?? '').catch(() => {});
    }
  }

  function visualView(a: Attempt) {
    return valid(a) && current?.id === a.id ? current.visual : undefined;
  }

  function updateView(a: Attempt, change: Partial<NonNullable<LiveCall['visual']>>) {
    const before = visualView(a);
    if (!before || !current) return;
    if (!Object.keys(change).some(k => change[k as keyof typeof before] !== before[k as keyof typeof before])) return;
    current = { ...current, visual: { ...before, ...change } };
    emit();
  }

  function cameraActive(view?: LiveCall['visual']) {
    return view?.local === 'camera' || (view?.dual === true && view.localCamera === true);
  }

  // Any local change invalidates a status read. Only a change to the same
  // track invalidates an in-flight permission dialog on a dual-track call.
  function beginChange(a: Attempt, source: 'camera' | 'screen') {
    const revision = ++a.operation;
    if (visualView(a)?.dual) (a.trackOperation ??= {})[source] = revision;
    else a.trackOperation = undefined;
    return revision;
  }

  function lastChange(a: Attempt, source: 'camera' | 'screen') {
    return a.trackOperation?.[source] ?? a.operation;
  }

  function turnOff(a: Attempt, source: 'camera' | 'screen') {
    const view = visualView(a);
    beginChange(a, source);
    if (!view?.dual || source === 'camera') a.wantCamera = false;
    if (!view?.dual || source === 'screen') a.requested = undefined;
    const stop = !a.connected ? undefined : source === 'camera' ? engine.voiceCamera?.(a.id, false) : engine.voiceScreen?.(a.id, false);
    void stop?.catch(() => {});
    const keepCamera = !!view?.dual && source === 'screen' && cameraActive(view);
    const keepScreen = !!view?.dual && source === 'camera' && view.local === 'screen';
    const keepPending = view?.dual && view.pendingSource && view.pendingSource !== source;
    updateView(a, { local: keepScreen ? 'screen' : keepCamera ? 'camera' : 'off', localCamera: keepCamera,
      ...(!keepPending && { pending: false, pendingSource: undefined }) });
    enqueue({ action: source, id: a.id, enabled: false });
  }

  function stopVisuals(a: Attempt, view: NonNullable<LiveCall['visual']>) {
    a.wantCamera = false;
    if (view.dual) {
      if (cameraActive(view) || view.pendingSource === 'camera') turnOff(a, 'camera');
      if (view.local === 'screen' || view.pendingSource === 'screen') turnOff(a, 'screen');
    } else if (view.local !== 'off' || view.pending) {
      turnOff(a, view.pendingSource ?? (view.local === 'screen' ? 'screen' : 'camera'));
    }
  }

  function canPresent(a: Attempt) {
    try { return !engine.voiceBackgroundReady || engine.voiceBackgroundReady(a.id); }
    catch { return false; }
  }

  function hasPicture(a: Attempt) {
    const view = visualView(a);
    return engine.voicePictureInPictureSupported === true && !!engine.voicePictureInPicture && !a.pictureActive &&
      canRetain() && a.connected && current?.phase === 'active' && !current.minimized &&
      view?.ready && !view.pending && view.remote !== 'off' && !!view.remoteWidth && !!view.remoteHeight;
  }

  // Android accepting the activity launch doesn't mean the OS has pinned
  // the video. Keep the inline receiver until native confirms presentation.
  async function pictureInPicture(a: Attempt) {
    if (a.pictureRequest || inBackground || paused || !hasPicture(a)) return;
    const request = a.pictureRequest = { until: performance.now() + 4000 };
    let opened = false;
    try {
      opened = canPresent(a) && await engine.voicePictureInPicture!(a.id);
    } catch { /* The OS can decline a request while the app is changing state. */ }
    if (a.pictureRequest !== request) return;
    if (opened) return inspectVisual(a);
    a.pictureRequest = undefined;
    if (!inBackground && hasPicture(a)) binding.failed('Picture in Picture is unavailable right now.');
  }

  // Automatic PiP leaves the call layout intact. Explicit PiP gives the
  // user their chat back. Only Expand (not Close) restores the call.
  function inspectPicture(a: Attempt, state: VisualStatus) {
    if (!current || !engine.voicePictureInPictureSupported) return;
    const live = state?.ready === true && state.generation === a.generation && current.phase === 'active';
    const active = live && state.pictureActive === true;
    const requested = !!a.pictureRequest && performance.now() < a.pictureRequest.until;
    if (!live || active || !requested || state.restorePicture) a.pictureRequest = undefined;
    const minimized = live && state.restorePicture ? false : current.minimized || (active && requested);
    if (!!a.pictureActive === active && minimized === current.minimized) return;
    a.pictureActive = active;
    current = { ...current, minimized };
    emit();
  }

  // Only the user's own video choice suggests a default route. Native keeps
  // a connected accessory or a manual selection, even if a picker just closed.
  function suggestSpeaker(a: Attempt) {
    if (a.offeredSpeaker || !engine.voiceVideoSpeaker || inBackground ||
        current?.phase !== 'active' || !visualView(a)?.ready) return;
    a.offeredSpeaker = true;
    void engine.voiceVideoSpeaker(a.id).then(changed => {
      if (changed && valid(a) && current?.id === a.id) readOutput();
    }).catch(() => {});
  }

  async function publishVisual(a: Attempt, source: 'camera' | 'screen') {
    const view = visualView(a);
    if (inBackground || !view?.ready || current?.phase !== 'active' || !view[source]) return;
    if (source === 'screen' && !canPresent(a)) return turnOff(a, source);
    const operation = beginChange(a, source);
    const generation = a.generation;
    a.requested = undefined;
    a.wantCamera = false;
    updateView(a, { pending: true, pendingSource: source, cameraFailed: undefined });
    let ok = false;
    try {
      ok = await (source === 'camera' ? engine.voiceCamera!(a.id, true) : engine.voiceScreen!(a.id, true));
    } catch { /* local consent denied or device unavailable */ }
    if (!valid(a) || operation !== lastChange(a, source)) return;
    if (!ok || !visualView(a)?.ready || generation !== a.generation || current?.phase !== 'active' ||
        (source === 'screen' && (!visualView(a)?.screen || !canPresent(a) ||
          !snapshot?.active?.screen || snapshot.active.peerScreen))) {
      const refused = source === 'camera' && !ok && visualView(a)?.ready && current?.phase === 'active' &&
        !inBackground && generation === a.generation;
      turnOff(a, source);
      if (refused) updateView(a, { cameraFailed: true });
      return;
    }
    // The other track may have stopped while the OS picker was displayed.
    const latest = visualView(a);
    const sharing = source === 'screen' || (latest?.dual && latest.local === 'screen');
    ++a.operation;
    updateView(a, { local: sharing ? 'screen' : 'camera', localCamera: source === 'camera' || cameraActive(latest),
      pending: false, pendingSource: undefined });
    if (source === 'camera') suggestSpeaker(a);
    if (source === 'camera' && !snapshot?.active?.camera)
      enqueue({ action: 'camera', id: a.id, enabled: true });
  }

  function chooseVisual(id: string, source: 'camera' | 'screen', enabled: boolean) {
    const a = attempt ?? systemVisual;
    if (!a || id !== a.id || !valid(a)) return;
    const view = visualView(a);
    if (!enabled) {
      if (view?.local === source || view?.pendingSource === source || (source === 'camera' && (a.wantCamera || cameraActive(view))))
        turnOff(a, source);
      return;
    }
    if (inBackground || current?.phase !== 'active' || current.minimized || !view?.ready || !view[source] || view.pending) return;
    if (source === 'camera') {
      if (cameraActive(view)) return;
      if (view.local === 'off' || view.dual) void publishVisual(a, source);
      else if (view.local === 'screen') {
        if (!engine.voiceCameraIntent || engine.voiceCameraIntent(id)) void switchToCamera(a);
        else updateView(a, { cameraFailed: true });
      }
      return;
    }
    if (view.local === 'screen' || view.remote === 'screen' || snapshot?.active?.peerScreen || !canPresent(a)) return;
    // Windows needs the original button gesture before we await anything.
    if (engine.voiceScreenIntent && !engine.voiceScreenIntent(id)) return;
    updateView(a, { cameraFailed: undefined });
    void requestScreen(a, !view.dual && view.local === 'camera');
  }

  // The Camera tap authorizes only this transition. Wait for native
  // capture to stop, and never restart sharing after a denial or cancel.
  async function switchToCamera(a: Attempt) {
    const operation = ++a.operation;
    const generation = a.generation;
    updateView(a, { local: 'off', pending: true, pendingSource: 'camera' });
    enqueue({ action: 'screen', id: a.id, enabled: false });
    const stopped = await engine.voiceScreen?.(a.id, false).catch(() => false);
    if (!valid(a) || a.operation !== operation) return;
    if (!stopped || generation !== a.generation || inBackground || current?.minimized ||
        current?.phase !== 'active' || !visualView(a)?.ready || !visualView(a)?.camera)
      return turnOff(a, 'screen');
    await publishVisual(a, 'camera');
  }

  async function requestScreen(a: Attempt, replaceCamera: boolean) {
    const operation = beginChange(a, 'screen');
    const generation = a.generation;
    a.wantCamera = false;
    const request = a.requested = { action: 'screen', id: a.id, enabled: true } as const;
    a.awaitingPresenter = false;
    a.requestedAt = Date.now();
    updateView(a, { pending: true, pendingSource: 'screen' });
    if (replaceCamera) {
      // Never overlap capture or restore the camera after picker cancellation.
      enqueue({ action: 'camera', id: a.id, enabled: false });
      const stopped = await engine.voiceCamera?.(a.id, false).catch(() => false);
      if (!valid(a) || operation !== a.operation) return;
      if (!stopped || generation !== a.generation || inBackground || current?.phase !== 'active' ||
          !visualView(a)?.ready || !visualView(a)?.screen || snapshot?.active?.peerScreen || !canPresent(a)) {
        turnOff(a, 'camera');
        return;
      }
      updateView(a, { local: 'off' });
    }
    // Wait for both homes to agree on a presenter before opening the OS picker.
    enqueue(request);
  }

  function inspectVisual(a: Attempt) {
    if (!a.visual || !a.connected || a.checkingVisual || !engine.voiceVisualStatus || !valid(a)) return;
    a.checkingVisual = true;
    const operation = a.operation;
    void engine.voiceVisualStatus(a.id).then(state => {
      const view = visualView(a);
      if (!view || !current) return;
      // The one-shot OS restore is independent of a concurrent camera stop.
      inspectPicture(a, state);
      if (operation !== a.operation) return;
      const ready = state?.ready === true && state.generation > 0 && current.phase === 'active' &&
        (!a.homes || current.route === 'direct');
      const changed = a.generation && (a.generation !== state.generation || (view.dual && !state.dual));
      if (!ready || changed) {
        if (view.ready || changed || (current.route && current.route !== 'direct') ||
            (a.wantCamera && current.connectedAt && Date.now() - current.connectedAt >= 5000)) {
          stopVisuals(a, view);
        }
        a.generation = 0;
        updateView(a, { ready: false, local: 'off', ...noPicture });
        return;
      }
      a.generation = state.generation;
      if (view.dual) {
        if (cameraActive(view) && state.local !== 'camera' && !state.localCamera) {
          turnOff(a, 'camera');
          if (!inBackground) updateView(a, { cameraFailed: true });
        }
        if (view.local === 'screen' && state.local !== 'screen') turnOff(a, 'screen');
      } else if (view.local !== 'off' && state.local !== view.local && !view.pending) {
        turnOff(a, view.local);
        if (view.local === 'camera' && !inBackground) updateView(a, { cameraFailed: true });
      }
      const remote = state.remote === 'camera' && a.visual?.video ? 'camera'
        : state.remote === 'screen' && a.visual?.screenReceive ? 'screen' : 'off';
      const { remoteWidth: w = 0, remoteHeight: h = 0 } = state;
      const measured = remote !== 'off' && Number.isInteger(w) && Number.isInteger(h) &&
        w > 0 && h > 0 && Math.max(w, h) <= 1920 && Math.min(w, h) <= 1080;
      updateView(a, { ready: true, remote, dual: state.dual === true,
        remoteCamera: remote === 'camera' || (remote === 'screen' && !!a.visual?.video && state.dual === true && state.remoteCamera === true),
        screen: !!a.visual?.screenSend && canPresent(a),
        remoteWidth: measured ? w : undefined, remoteHeight: measured ? h : undefined });

      if (a.wantCamera) {
        if (Date.now() - (current.connectedAt ?? a.startedAt) < 5000) {
          suggestSpeaker(a);
          void publishVisual(a, 'camera');
        } else turnOff(a, 'camera');
      }
      if (a.requested && Date.now() - (a.requestedAt ?? 0) >= 10000) turnOff(a, 'screen');
    }).catch(() => {
      const view = visualView(a);
      if (!view || operation !== a.operation) return;
      stopVisuals(a, view);
      updateView(a, { ready: false, local: 'off', ...noPicture });
    }).finally(() => { a.checkingVisual = false; });
  }

  async function negotiate(a: Attempt, remote: Active['signal']) {
    if (!valid(a)) return;
    try {
      if (!a.opening) {
        a.opening = true;
        a.visual = visualPair(snapshot?.active?.peerMedia);
        if (!a.visual && current?.id === a.id) {
          a.wantCamera = false;
          current = { ...current, visual: undefined };
        }
        if (a.visual && current?.id === a.id) {
          // An OS answer to a video offer selects voice. A fast unlock may
          // supply peerMedia before we even observe the initial answer.
          if (!a.visual.video || (snapshot?.callsRingVideo === 1 && snapshot.active?.mode === 'video' &&
              snapshot.active.camera === false)) a.wantCamera = false;
          current = { ...current, visual: {
            pending: !!a.wantCamera, pendingSource: a.wantCamera ? 'camera' : undefined,
            ready: false, camera: a.visual.video, screen: a.visual.screenSend, local: 'off', remote: 'off',
          } };
        }
        const local = a.visual
          ? await engine.voiceOpenMedia!(a.id, a.caller)
          : await engine.voiceOpen(a.id, a.caller);
        if (!valid(a)) return;
        if (!local) return fail(a, 'open');
        if (snapshot?.callsHome === 1 && binding.homes && engine.voiceHome) {
          a.homes = binding.homes({
            id: a.id, peer: a.peer, caller: a.caller, valid: () => valid(a),
            control: command => engine.voiceHome!(a.id, command),
          });
        }
        a.local = await discover(a, local);
        if (!valid(a)) return;
        enqueue({ action: 'signal', id: a.id, generation: 1, data: a.local });
        return;
      }
      if (!a.local || !remote || a.connecting || a.connected || (canRetain() && !a.leaseUntil)) return;
      if (remote.generation !== 1 || typeof remote.data !== 'string' || remote.data.length > 16384) return fail(a, 'signal');
      a.connecting = true;
      // Honor a mute pressed during ringing or while the handshake was
      // outstanding. Start silent and only release audio on the live attempt.
      const ok = a.observed && engine.voiceConnectObserved
        ? await engine.voiceConnectObserved(a.id, remote.data, true)
        : await engine.voiceConnect(a.id, remote.data, true);
      if (!valid(a) || current?.id !== a.id) return;
      if (!ok) return fail(a, 'connect');
      a.connected = true;
      if (!current.muted) {
        const unmuted = await engine.voiceMute(a.id, false);
        if (!valid(a) || current?.id !== a.id) return;
        if (!unmuted) return fail(a, 'mute');
      }
      current = { ...current, phase: 'active', route: a.homes ? undefined : 'direct', connectedAt: Date.now() };
      refreshRoute(a);
      inspectVisual(a);
      emit();
    } catch { fail(a, a.connected ? 'mute' : a.connecting ? 'connect' : 'open'); }
  }

  function receive(page: CallPage, command: CallCommand, refreshPending: boolean) {
    if (page.version !== 1 || !Array.isArray(page.peers) || !Array.isArray(page.history)) throw Error('Unsupported calls');
    renewedAt = Date.now();
    const previous = snapshot;
    if (command.action === 'sync' && command.holding && previous) {
      // A continuation carries no account activity, only this call.
      page.seen = previous.seen;
      page.missed = previous.missed;
      page.callsRevision = previous.callsRevision;
    }
    if (command.action === 'sync' && command.after !== undefined && previous) {
      // The first request reads the latest page. Later heartbeats fetch only
      // completed calls since its last row. A long gap reloads the latest page.
      if (page.more) {
        dirty = true;
        reloadHistory = true;
      }
      const additions = page.history.filter(row => row.seq > command.after!);
      page.history = additions.length ? [...previous.history, ...additions].slice(-100) : previous.history;
    }
    snapshot = page;
    // After the first authenticated snapshot, advertise support even for a
    // registration installed before this upgrade. The owner stores the bit
    // on that existing device grant only.
    if (ring?.ringVideoSupported && page.callsRingVideo === 1 && page.ringRegistered &&
        !(previous?.callsRingVideo === 1 && previous.ringRegistered) &&
        command.action === 'sync' && command.ringVideo === undefined && !command.adoptVisual) dirty = true;
    if (previous?.history !== page.history) history = recent(page);
    if ((command.action !== 'sync' || previous?.active) && !page.active && foregroundPeer()) sync();
    if (command.action === 'sync' && previous && !previous.active && !page.active &&
        !current && !attempt && !closing && !permission && previous.history === page.history &&
        previous.missed === page.missed && previous.seen === page.seen &&
        publishedVideo === !!capabilities()?.video &&
        !previous.videoPeers?.length && !page.videoPeers?.length &&
        previous.peers.length === page.peers.length && previous.peers.every((id, i) => id === page.peers[i])) return;
    const live = page.active && !expired(page.active) ? page.active : null;
    if (live?.state === 'ringing' && live.direction === 'incoming')
      nextSync = Math.min(nextSync, Date.now() + 2500);
    if ((current?.phase === 'incoming' && current.id !== live?.id) ||
        (live?.direction === 'incoming' && live.id !== current?.id)) permission = undefined;
    const phoneVideo = live?.mode === 'video' && page.callsRingVideo === 1 && ring?.ringVideoSupported;
    // A connected ticket belongs to the system even if a simultaneous
    // in-app Answer returned first. Never signal, end or open audio for it.
    if (phoneVideo && live.ringEvent && live.direction === 'incoming' && live.state === 'connected') {
      if (closing?.id === live.id) closing = undefined;
      if (attempt?.id === live.id && !attempt.caller) closeMedia();
    } else if (attempt?.unconfirmedAccept && live?.state === 'ringing' && live.id === attempt.id) {
      closeMedia();
      current = undefined;
    }
    if (closing) {
      if (live?.id === closing.id) {
        if (command.action === 'sync') {
          if (live.state === 'connected') closing = { action: 'end', id: live.id };
          else closing = { action: live.direction === 'incoming' ? 'decline' : 'cancel', id: live.id };
          enqueue(closing);
        }
        return emit();
      }
      closing = undefined;
    }
    // An outgoing invitation may not exist on the home yet. An incoming
    // invitation must still belong to us when the queued answer runs.
    if (consentPending && command.action !== 'invite' && command.action !== 'accept') {
      if ((attempt?.caller && !live) || (live && !attempt?.caller &&
          live.direction === 'incoming' && live.state === 'ringing' &&
          live.id === attempt?.id && live.peer === attempt.peer && approved(live.peer))) return emit();
      closeMedia();
      current = undefined;
    }
    consentPending = false;
    // A foreground video offer has no event until the owner dispatches
    // the phone wake. Yield once then, keeping a retired fallback local.
    if (ring && live?.ringEvent && live.direction === 'incoming' && (live.mode !== 'video' || phoneVideo) &&
        approved(live.peer) && !attempt && (systemCall || current?.id !== live.id || current.phase !== 'incoming' ||
          (phoneVideo && previous?.active?.ringEvent !== live.ringEvent))) {
      const changed = systemCall?.peer !== live.peer || systemCall?.ringEvent !== live.ringEvent || systemCall?.id !== live.id;
      if (changed || live.state !== 'connected' || page.callsAdoptVisual !== 1 ||
          (systemVisual?.adopted && !live.adoptVisual)) {
        releaseSystemVisual();
        if (current?.visual) current = { ...current, visual: undefined };
      }
      if (changed) {
        permission = undefined;
        current = undefined;
        deciding = undefined;
        presentations = 0;
        presentAfter = 0;
      }
      if (changed || live.state === 'connected' || live.state !== systemCall?.state) {
        systemCall = live;
      }
      if (live.state === 'ringing' && (presentations < 3 || ring.ringDecide))
        nextSync = Math.min(nextSync, Date.now() + 900);
      if (systemVisual && live.adoptVisual) reconcileVisual(systemVisual, live, command, refreshPending);
      void inspectSystem();
      emit();
      markSeen();
      return;
    }
    releaseSystemVisual();
    systemCall = undefined;
    if (!live || !approved(live.peer)) {
      // A local cancel already retired the attempt. An unanswered
      // sibling never owned it. Neither should hear a failure.
      if (!live && current && attempt && current.connectedAt === undefined) {
        const row = history.find(item => item.id === attempt?.id);
        if (attempt.caller || attempt.setupAt !== undefined) {
          finish(current, row?.outcome === 'declined' ? 'Call declined'
            : row?.outcome === 'missed' ? 'No answer'
            : attempt.setupAt !== undefined ? 'Couldn’t connect' : 'Call failed');
        }
      }
      closeMedia();
      current = undefined;
    } else {
      const a = attempt;
      const owns = a && a.id === live.id && a.peer === live.peer && a.caller === (live.direction === 'outgoing');
      if (!owns) closeMedia();
      if (live.state === 'ringing' && live.direction === 'incoming' && !owns) {
        current = { id: live.id, peer: live.peer, kind: live.mode === 'video' ? 'video' : 'voice', phase: 'incoming', muted: false, minimized: current?.id === live.id && current.minimized };
      } else if (owns && current) {
        if (!a.connected) current = { ...current, phase: live.state === 'connected' ? 'connecting'
          : live.ringing === true ? 'ringing' : 'calling' };
        if (live.state === 'connected') {
          // A late answer still gets the full connection budget, once.
          a.setupAt ??= Date.now();
          reconcileVisual(a, live, command, refreshPending);
          if (a.caller) adoptVisual(a, '');
          void negotiate(a, live.signal);
        }
      } else current = undefined;
    }
    emit();
    markSeen();
  }

  // Only a fresh, authenticated reply for this accepted pair can extend
  // native capture. Deduct round-trip time, even if JS was suspended.
  async function renewAudio(command: CallCommand, page: CallPage, sent: number) {
    const a = attempt;
    const live = page.active;
    if (!canRetain() || !engine.voiceLease || !a?.local || !valid(a) || page.version !== 1 ||
        live?.state !== 'connected' || live.id !== a.id || live.peer !== a.peer ||
        live.direction !== (a.caller ? 'outgoing' : 'incoming') ||
        (command.action !== 'sync' && !(command.action === 'signal' && command.generation === 1))) return;
    const until = sent + 45000;
    const budget = Math.floor(until - performance.now());
    const ok = budget > 0 && budget <= 45000 &&
      await engine.voiceLease(a.id, budget).catch(() => false);
    if (!valid(a)) return;
    if (!ok || performance.now() >= until) return fail(a, 'lease');
    a.leaseUntil = until;
  }

  function enqueue(command: CallCommand) {
    const owner = command.action === 'camera' || command.action === 'screen' ? attempt ?? systemVisual : attempt;
    const operation = owner && (command.action === 'camera' || command.action === 'screen')
      ? lastChange(owner, command.action) : undefined;
    chain = chain.then(async () => {
      if (disposed) return;
      // A sync can replace End with Decline or retire it on redial.
      if ((command.action === 'end' || command.action === 'decline' || command.action === 'cancel') &&
          command !== closing) return;
      if (['accept', 'invite', 'signal', 'camera', 'screen'].includes(command.action) &&
          (!owner || !valid(owner) || !('id' in command) || owner.id !== command.id)) return;
      // Reconcile a wake queued behind this decision. Once a read started
      // after consent confirms it, duplicate hints must not starve Answer.
      if (syncing && (command.action === 'accept' || command.action === 'invite') &&
          (!attempt?.confirmed || attempt.confirmed.revision !== revision)) return enqueue(command);
      if (command.action === 'accept') {
        if (snapshot?.active?.id !== command.id || expired(snapshot.active)) {
          closeMedia();
          current = undefined;
          emit();
          return sync();
        }
      }
      if (command.action === 'signal' && command.generation > 1 &&
          (command.generation !== attempt?.retry?.generation || attempt.retry.revoked)) return;
      if (command.action === 'sync') {
        if (inBackground && !attempt) {
          syncing = false;
          return;
        }
        if (inBackground && attempt) {
          command.holding = attempt.id;
          delete command.probe;
        }
        const media = capabilities();
        if (media) command.media = media;
        const a = systemVisual;
        if (a && media && !paused && !inBackground && !command.probe && !command.holding &&
            current?.phase === 'active' && current.id === a.id && valid(a) &&
            !systemCall?.adoptVisual && Date.now() >= a.nextGrant) {
          command.adoptVisual = { id: a.id, event: a.event };
          a.nextGrant = Date.now() + 10000;
        } else if (!paused && !inBackground && !command.holding && snapshot?.callsRingVideo === 1 &&
            ring?.ringVideoSupported) {
          command.ringVideo = media?.video === true;
        }
      }
      if (command.action === 'sync' && snapshot) {
        if (!reloadHistory) command.after = snapshot.history.at(-1)?.seq ?? 0;
        reloadHistory = false;
      }
      const resume = command.action === 'sync' && !paused ? resumePermission : undefined;
      try {
        const sent = performance.now();
        const requestedRevision = revision;
        const requestedRefresh = refresh;
        const pending = command.action === 'sync' && consentPending ? attempt : undefined;
        const page = await binding.request(command);
        // System changes can force a refresh before the mailbox revision
        // advances. Recheck that ticket once. Repeated hints must not
        // starve a matching invitation from two consecutive owner reads.
        if (command.action === 'sync') {
          const incoming = page.active;
          if (dirty && requestedRefresh !== refresh && !attempt &&
              incoming?.direction === 'incoming' && incoming.state === 'ringing' &&
              ((requestedRevision !== revision && page.callsRevision !== revision) ||
                deferredRing?.id !== incoming.id || deferredRing.ringEvent !== incoming.ringEvent)) {
            deferredRing = incoming;
            return;
          }
          deferredRing = undefined;
        }
        if (!disposed && engine.voiceLease) await renewAudio(command, page, sent);
        if (!disposed && !paused && (!resumePermission || resume === resumePermission)) {
          if (command.action === 'signal' && command.id === attempt?.id &&
              command.generation === attempt.retry?.generation) attempt.retry.sent = true;
          receive(page, command, command.action === 'sync' ? dirty && requestedRefresh !== refresh : syncing);
          if (pending && pending === attempt && consentPending &&
              (requestedRevision === revision || page.callsRevision === revision)) {
            pending.confirmed = { revision };
          }
          resume?.();
          foreground = undefined;
          resumePermission = undefined;
        }
      } catch {
        if (disposed) return;
        if (command.action === 'camera' || command.action === 'screen') {
          if (command.enabled && owner?.id === command.id && valid(owner) && lastChange(owner, command.action) === operation) turnOff(owner, command.action);
          return;
        }
        if (command.action === 'seen') pendingSeen = 0;
        if (command === closing) {
          // Cancellation can race the other device answering. Sync chooses
          // the terminal action against the server's new state.
          nextSync = 0;
        }
        if (command.action === 'sync' && snapshot?.peers.length) {
          snapshot = { ...snapshot, peers: [] };
          emit();
        }
        if (command.action === 'signal' && command.generation > 1) {
          if (command.id === attempt?.id && attempt.retry?.generation === command.generation)
            revokeDirect(attempt, attempt.retry);
        } else if (command.action === 'accept' && attempt?.id === command.id && ring?.ringVideoSupported &&
            snapshot?.callsRingVideo === 1 && snapshot.active?.mode === 'video') {
          // A lost reply is ambiguous. Reconcile the winner without
          // repeating Accept or sending End to a concurrent system answer.
          attempt.unconfirmedAccept = true;
          consentPending = false;
          return sync();
        } else if ('id' in command && attempt?.id === command.id) {
          fail(attempt, command.action === 'invite' || command.action === 'accept' ? command.action : 'signal');
        }
        if (command !== closing) nextSync = Date.now() + 1500;
      } finally {
        if (command.action === 'sync') {
          syncing = false;
          if (dirty) sync();
        }
      }
    });
  }

  function sync() {
    if (disposed || paused || (inBackground && !attempt)) return;
    dirty = syncing;
    if (syncing) return;
    syncing = true;
    void refreshCamera();
    nextSync = Date.now() + 15000;
    // The profile or callback sheet may close during the OS prompt. The
    // owner returns eligibility only for the contact this sync asks about.
    const probe = permission?.outgoing?.peer ?? foregroundPeer();
    enqueue(probe && !current && approved(probe) ? { action: 'sync', probe } : { action: 'sync' });
  }

  // Route status is informational. A delayed UI status reply must not hold
  // up the media heartbeat or change the identity of a later call.
  function refreshRoute(a: Attempt) {
    if (!a.homes || a.queryingRoute) return;
    const query = a.queryingRoute = Symbol();
    // Continue retrying the transport while reconnecting, but never show
    // a route sampled before the last liveness transition.
    void a.homes.route(state => {
      if (a.queryingRoute === query) directStatus(a, state);
    }).catch(() => undefined).then(route => {
      if (a.queryingRoute !== query) return;
      a.queryingRoute = undefined;
      if (!valid(a) || current?.id !== a.id || current.phase !== 'active' || current.route === route) return;
      current = { ...current, route };
      emit();
    });
  }

  function tick() {
    if (disposed || paused) return;
    if (foreground) {
      if (Date.now() >= nextSync) sync();
      return;
    }
    const a = attempt;
    if (inBackground && !a) return;
    if (!a && snapshot?.active && expired(snapshot.active) &&
        (current?.phase === 'incoming' || systemCall?.state === 'ringing')) {
      systemCall = undefined;
      current = undefined;
      permission = undefined;
      emit();
      sync();
      return;
    }
    readOutput();
    if (systemCall?.state === 'connected') void inspectSystem();
    if (a?.leaseUntil && performance.now() >= a.leaseUntil) return fail(a, 'lease');
    if (current && !approved(current.peer)) return end(current.id);
    if (a && !a.connected && Date.now() - (a.setupAt ?? a.startedAt) >= 30000) {
      if (a.setupAt === undefined) return fail(a, a.caller ? 'invite' : 'accept');
      return fail(a, !a.local ? 'open' : !a.connecting ? 'signal' : 'connect');
    }
    if (a?.connected && !checking) {
      checking = true;
      void engine.voiceAlive(a.id).then(ok => {
        if (!valid(a) || current?.id !== a.id) return;
        // Losing the last grant reports immediately. Silence is detected
        // later. Give both a full recovery window after the first report.
        if (!ok && a.lostAt === undefined) {
          a.lostAt = Date.now();
          a.queryingRoute = undefined;
          current = { ...current, phase: 'reconnecting', route: undefined };
          emit();
        } else if (!ok && a.lostAt !== undefined && Date.now() - a.lostAt >= 30000) {
          fail(a, 'lost');
        } else if (ok && a.lostAt !== undefined) {
          a.lostAt = undefined;
          a.queryingRoute = undefined;
          current = { ...current, phase: 'active', route: a.homes ? undefined : 'direct' };
          emit();
        }
        if (valid(a)) {
          refreshRoute(a);
          if (a.caller) adoptVisual(a, '');
          inspectVisual(a);
        }
      }, () => fail(a, 'lost')).finally(() => { checking = false; });
    }
    if (Date.now() >= nextSync) sync();
  }

  // Android suspends JS timers when the activity stops. Keep only this
  // exact live attempt ticking using the foreground service's native clock.
  async function pulse(a: Attempt) {
    const generation = ++pulseId;
    while (inBackground && generation === pulseId && attempt === a && engine.voiceWait && !disposed) {
      const elapsed = await engine.voiceWait(a.id, 1000).catch(() => false);
      if (!inBackground || generation !== pulseId || attempt !== a || disposed) return;
      if (!elapsed) return fail(a, 'lease');
      tick();
    }
  }

  return {
    nativeAction(event: VoiceAction) {
      if (event.action === 'stopScreen' && systemVisual?.id === event.id)
        return chooseVisual(event.id, 'screen', false);
      if (disposed || !attempt?.connected || event.id !== attempt.id || current?.id !== event.id) return;
      if (event.action === 'end') end(event.id);
      else if (event.action === 'stopScreen') chooseVisual(event.id, 'screen', false);
      else if (event.action === 'mute' && typeof event.muted === 'boolean') {
        ++attempt.muteRevision;
        current = { ...current, muted: event.muted };
        emit();
      }
    },
    background() {
      const a = attempt ?? systemVisual;
      if (disposed || !canRetain() || !a?.connected || current?.id !== a.id ||
          (a === systemVisual ? !a.adopted || systemVisual.event !== systemCall?.ringEvent
            : !a.leaseUntil || performance.now() >= a.leaseUntil) ||
          (current.phase !== 'active' && current.phase !== 'reconnecting')) return false;
      if (inBackground) return true;
      try { if (engine.voiceBackgroundReady && !engine.voiceBackgroundReady(a.id)) return false; }
      catch { return false; }
      inBackground = true;
      feedback();
      const visual = current.visual;
      let picker = false;
      if (visual?.pendingSource === 'screen') {
        // Android may background Pepper while its own projection picker is open.
        // A reservation alone never authorizes a start from the background.
        try { picker = !a.requested && engine.voiceScreenPermissionPending?.(a.id) === true; }
        catch { /* Unverified prompts are cancelled. */ }
        if (!picker) turnOff(a, 'screen');
      }
      if (a.wantCamera || visual?.pendingSource === 'camera' || (cameraActive(visual) && !picker)) turnOff(a, 'camera');
      sync();
      if (a === attempt) void pulse(a);
      return true;
    },
    foreground() {
      if (!inBackground) return;
      inBackground = false;
      nextCameraCheck = 0;
      feedback();
      sync();
    },
    // Android reports the OS camera permission dialog as a pause. Only
    // native code can distinguish its own prompt from a real stop.
    pauseForPermission() {
      const a = attempt ?? systemVisual;
      if (!disposed && a?.connected && current?.id === a.id &&
          current.phase === 'active' && current.visual?.pendingSource === 'camera') {
        try { return engine.voiceCameraPermissionPending?.(a.id) === true; }
        catch { return false; }
      }
      if (disposed || attempt || !permission || permission.preparing) return false;
      paused = true;
      foreground ??= new Promise<void>(resolve => { resumePermission = resolve; });
      return true;
    },
    wake(value?: number, force = false) {
      if (disposed) return;
      if (paused) {
        paused = false;
        nextSync = 0;
      }
      if (force || value !== revision) refresh++;
      if (force || value !== revision || Date.now() >= nextSync) sync();
      revision = value;
    },
    tick,
    dispose() {
      disposed = true;
      clearOutcome();
      feedback();
      permission = undefined;
      resumePermission?.();
      resumePermission = undefined;
      foreground = undefined;
      releaseSystemVisual();
      closeMedia();
      binding.publish(undefined);
    },
  };
}
