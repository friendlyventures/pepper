import { requireNativeModule, requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { prepareCallAudio } from './prepareCallAudio';
import type { CallActions } from './calling';
import { startHomeTrials } from './callHomes';
import { withGroupCalls } from './groupCalls';
import { attachCameraQuality, type CameraQualityControl } from './cameraQuality';
import { createCalls, hasVoiceEngine, type VoiceEngine } from './callSession';
import { createBotUI } from './botUiSession';
import type { BotUI } from './botUi';
import { takeSignIn, webAdmin, type AdminSignIn } from './adminSignIn';
import { useNodeUpdates } from './nodeUpdates';
import { createVideoDurations } from './videoDurations';
import { inlineVideoDuration } from './videoPreview';
import { videoPosters } from './videoPosters';
import { createFilePreviewLoader } from './useFilePreview';
import { showAlert } from './showAlert';
import { subscribeReconnect } from './subscribeReconnect';

import {
  callRequest, observeCall, requestCallHome, requestGroupCall, inviteProtected, listInvites, revokeInvite,
  addGroupBot, blockBot, editBotProfile, getFilePreview, getVoiceWaveform, requestBotUI, setGroupBotPosting,
  acknowledgeReactions, cancelPersonInvite, changeContact, deleteAccount, logout, NodeError, UploadCancelled, inviteContact, invitePerson, activity, sendReaction, getPhoto,
  updateVoiceTranscriptSharing, changeGroup, createGroup, deleteMessage as requestDeletion, edit, forwardMessage, getGroupPhoto, getMessageImage, videoPreviewChunk, rejected, setDisplayName, setPhoto, setPresence, setProfileBio, saveLargeFile as downloadFile, submit, sync, syncDrafts, syncGroups, updateForwarding, updateMediaQuality, updateMutes, updateNews, updatePinLayout, updatePins, type GroupPage,
} from './nodeApi';
import type { MediaQuality, MediaQualityDefaults } from './mediaQuality';
import { isLargeVideo, mediaFeatures, mediaUnavailable } from './mediaSupport';
import { StagedFileUnavailable, type DownloadSink } from './largeFiles';
import { botBadges } from './botBadges';
import { isGroupId, peerId, reactionLimit } from './groups';
import { describeRequest, type PendingContact } from './groupContact';
import { staticLocationBody } from './location';
import { botInviteFailure, botProfileConflict, canAddBot, canReactToMessage, canSendBotPhoto, canSendBotVoice, currentGroupBotChoice, editableBotVersion, groupAppSetup, groupBotPosting, initialNameError } from './bots';
import { createForwarder, ForwardRejected, type ForwardRequest } from './forwarding';
import { clearGifCache } from './inlineGif';
import { clearShareTargets, donateShare } from './shares';
import { widgets } from './widgets';
import { validDisplayName } from './pairing';
import { usePush, revokePush } from './push';
import { readInbox, readReactionAlerts, withPushPreviews, type PushSnapshot } from './pushInbox';
import { sendingReply, sendNotificationReply, type ReplyHandler } from './notificationReply';
import { createComposerPreviews, type PreparedPreview } from './links/composerPreview';
import { createLinkPreview, supportsPreviewHref } from './links/preview';
import * as mail from './mailbox';
import { voiceTranscriptWorker, type VoiceRecognizer } from './voiceTranscriptWorker';
import { debugModeEnabled } from './debugMode';
import { createTransfers, transferKey, type ObserveTransfer } from './transfers';
import { createPhotoSources } from './photoSources';
import { createGalleryPrefetch, galleryKey } from './mediaGallery';
import { createTypingRoster, createTypingWriter } from './typingTransport';
import { createLastSeen } from './useProfilePresence';
import { editBody, GroupAttachmentError, GroupCreationError, maxVideoBytes } from './model';
import type { ChatAttachment, ChatImage, ChatsProps, ComposerDraft, ContactActions, DeleteScope, Device, GroupActions, Mention, Message, MessageRef, Person, SessionAction } from './model';

function showReactionLimit() {
  showAlert('Reaction limit', 'You can add up to ' + reactionLimit + ' reactions to this message. Remove one to add another.');
}

// Give direct recovery time to work before surfacing a persistent relay.
const relayWarningMs = 90_000;

// A full outbox or lost reply leaves the original write in SQLite. Keep
// syncing during the backoff, including when a desktop wake arrives early.
function writeBackoff() {
  let delay = 0;
  let retryAt = 0;
  let transportFailure = false;
  let route = 0;
  return {
    ready: () => Date.now() >= retryAt,
    remaining: () => Math.max(0, retryAt - Date.now()),
    reset() { delay = retryAt = 0; },
    // A new route may unblock a transport failure, never a node throttle.
    reconnect() {
      route++;
      if (transportFailure) delay = retryAt = 0;
    },
    async attempt<T>(write: () => Promise<T>) {
      const startedOn = route;
      try {
        const value = await write();
        delay = retryAt = 0;
        return { accepted: true, value } as const;
      } catch (error) {
        if (error instanceof StagedFileUnavailable) {
          delay = retryAt = 0;
          return { accepted: false, status: 413 } as const;
        }
        if (error instanceof UploadCancelled) {
          delay = retryAt = 0;
          return { accepted: false, status: 499 } as const;
        }
        if (error instanceof NodeError && error.status === 401) throw error;
        if (rejected(error)) {
          delay = retryAt = 0;
          return { accepted: false, status: error.status } as const;
        }
        transportFailure = !(error instanceof NodeError);
        // The old path failed after a reconnect had already requested a drain.
        if (transportFailure && startedOn !== route) {
          delay = retryAt = 0;
          return null;
        }
        delay = Math.min(15_000, delay ? delay * 2 : 1200);
        retryAt = Date.now() + delay;
        return null;
      }
    },
  };
}

type SendWindow = {
  setSending?: (active: boolean) => boolean;
  waitToRetrySend?: (delayMs: number) => Promise<boolean>;
};

// Only a foreground send can start work. A granted window lets the same
// SQLite writer continue after a switch, without starting a second sender.
function sendWindow() {
  const native = Platform.OS === 'ios' || Platform.OS === 'android'
    ? requireNativeModule<SendWindow>('PepperIroh') : undefined;
  let held = false;
  let preparing = 0;
  let generation = 0;
  function start() {
    try { held = !!native?.setSending?.(true); } catch { held = false; }
    return held;
  }
  function end() {
    generation++;
    if (!held) return;
    held = false;
    try { native?.setSending?.(false); } catch { /* The OS also bounds this window. */ }
  }
  function pending() {
    if (!held) return false;
    if (mail.hasPendingDraft()) return true;
    if (!preparing) end();
    return false;
  }
  return {
    start,
    end,
    pending,
    prepare() {
      start();
      preparing++;
      return () => {
        preparing--;
        pending();
      };
    },
    canContinue: () => held && start(),
    async retry(delay: number, ready: () => void) {
      const current = ++generation;
      try {
        if (await native?.waitToRetrySend?.(delay) && generation === current) ready();
      } catch { /* The next foreground refresh resumes the durable queue. */ }
    },
  };
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0x7fffffff;
}

const downloadDelays = [400, 1600];

// Only distinct cache misses take a slot. Resolve the viewer's priority
// when a slot opens, even if a tile queued the same download long ago.
function downloadQueue() {
  type Waiter = { start: () => void; reject: (error: Error) => void };
  const pending = new Map<string, mail.PendingDownload>();
  const opened: Waiter[] = [];
  const previews: (Waiter & { key: string })[] = [];
  const viewer = createGalleryPrefetch();
  let available = 3;
  function nextPreview() {
    for (const key of viewer.priority()) {
      const index = previews.findIndex(item => item.key === key);
      if (index >= 0) return previews.splice(index, 1)[0];
    }
    return previews.shift();
  }
  return {
    pending,
    viewer,
    spareCapacity: () => available >= 2,
    async run<T>(previewKey: string | undefined, read: () => Promise<T>) {
      await new Promise<void>((start, reject) => {
        if (available) {
          available--;
          start();
        } else if (previewKey) {
          previews.push({ key: previewKey, start, reject });
        } else {
          opened.push({ start, reject });
        }
      });
      try {
        return await read();
      } finally {
        const next = opened.shift() ?? nextPreview();
        if (next) next.start();
        else available++;
      }
    },
    clear() {
      viewer.clear();
      pending.clear();
      for (const task of [...opened, ...previews]) task.reject(new Error('Attachment no longer visible.'));
      opened.length = previews.length = 0;
    },
  };
}

async function download(device: Device, message: Message, attempt: number, observe: ObserveTransfer,
  check: () => void, active: () => boolean) {
  try {
    const bytes = await getMessageImage(device, message, observe, check, active);
    if (!bytes?.jpeg) throw new Error('Incomplete download.');
    return bytes;
  } catch (error) {
    if (!message.image || !active()) throw error;
    if (error instanceof NodeError && error.status < 500 && ![408, 425, 429].includes(error.status)) throw error;
    // Large images already retry individual chunks. Never restart the
    // whole transfer repeatedly if a single chunk stays unavailable.
    if ((message.image.size ?? 0) > maxVideoBytes || attempt >= downloadDelays.length) {
      throw Object.assign(new Error('Image download interrupted.'), { retryable: true });
    }
    return null;
  }
}

// Desktop sync runs even while minimized. Only an active phone or a focused
// window may refresh this device's lease. Serialize transitions so a delayed
// request cannot undo the most recent change of focus.
export function foregroundLease(device: Device, desktop: boolean) {
  let supported = false;
  let focused = false;
  let announced: boolean | undefined = desktop ? undefined : false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function publish(renew = false, retries = 0) {
    const active = focused && supported;
    if (pending || (active === announced && !renew)) return;
    if (announced === undefined && !active && !renew) {
      // A previous desktop process may have left a lease behind. Give the
      // initial focus event its one-second grace before clearing that lease.
      if (supported) timer ??= setTimeout(() => void publish(true), 1_500);
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    pending = true;
    announced = active;
    let failed = false;
    try {
      await setPresence(device, active);
    } catch {
      failed = true;
    } finally {
      pending = false;
    }
    if (active !== (focused && supported)) void publish();
    else if (active) timer = setTimeout(() => void publish(true), 12_000);
    else if (desktop && failed && retries < 2) {
      // Reconcile on reconnect if sync dropped. A refocus supersedes any
      // scheduled withdrawal. The node expires an unreachable device.
      announced = undefined;
      if (supported) timer = setTimeout(() => void publish(true, retries + 1), retries ? 3_000 : 1_000);
    }
  }
  return {
    focus(value: boolean) { focused = value; void publish(); },
    enable(value: boolean) {
      supported = value;
      if (!supported) {
        clearTimeout(timer);
        timer = undefined;
      }
      void publish();
    },
  };
}

export function useMailbox(device: Device, onDisconnect: (action: SessionAction) => void, setBusy: ChatsProps['setBusy'],
  contactControls: Pick<ContactActions, 'add' | 'setSharing'>, hasCallVideo: boolean,
  waitForChanges?: (device: Device, revision: number) => Promise<boolean>, desktopPresent?: boolean, recognizer?: VoiceRecognizer): ChatsProps & {
    sendShare: (id: string, peer: string, text: string, media: ChatImage[], file?: ChatAttachment) => void;
    location: {
      beforeClose: (callback: () => void) => () => void;
      initial: (peer: string, body: string, deadline: number) => Message;
      edit: (message: Message, body: string) => Promise<void>;
      cancel: (draft: Message) => void;
    };
  } {
  const [data, setData] = useState(mail.snapshot);
  // Expire the next mute locally even if no message arrives or the node
  // is offline. Recheck wall time when mobile timers resume after sleep.
  useEffect(() => {
    if (!data.mutedUntil) return;
    let earliest = Infinity;
    for (const until of Object.values(data.mutedUntil)) {
      if (until > 0) earliest = Math.min(earliest, until);
    }
    if (!Number.isFinite(earliest)) return;
    const refresh = () => {
      const now = Date.now();
      setData(previous => !previous.mutedUntil ? previous : {
        ...previous,
        mutedUntil: Object.fromEntries(Object.entries(previous.mutedUntil)
          .filter(([, until]) => until === -1 || until > now)),
      });
    };
    const timer = setTimeout(refresh, Math.max(0, Math.min(earliest - Date.now(), 2_147_483_647)));
    const resume = AppState.addEventListener('change', state => {
      if (state === 'active' && Date.now() >= earliest) refresh();
    });
    return () => { clearTimeout(timer); resume.remove(); };
  }, [data.mutedUntil]);
  const [botInterface, setBotInterface] = useState<{ pairing: Device; ui: BotUI }>();
  // Recheck restrictions between awaits in a multi-recipient forward, even
  // when the picker and its original callbacks predate the mode change.
  const liveBotUI = useRef<BotUI | undefined>(undefined);
  const composerPreviews = useMemo(() => createComposerPreviews(null, (peer, text) =>
    mail.dismissDraftPreview(device, peer, text)), [device]);
  const mobile = Platform.OS === 'ios' || Platform.OS === 'android';
  const [cameraQuality, setCameraQuality] = useState<CameraQualityControl>();
  useEffect(() => {
    if (hasCallVideo) return attachCameraQuality(requireOptionalNativeModule<Partial<VoiceEngine>>('PepperIroh'), setCameraQuality);
  }, [hasCallVideo]);
  const [conserveMobileData, setConserve] = useState(() => mobile && mail.readConserveMobileData());
  const [unmetered, setUnmetered] = useState(false);
  const conservePrefetch = conserveMobileData && !unmetered;
  const allowVoiceDownload = useRef(!conservePrefetch);
  useEffect(() => { allowVoiceDownload.current = !conservePrefetch; }, [conservePrefetch]);
  const setConserveMobileData = useCallback((enabled: boolean) => {
    mail.writeConserveMobileData(enabled);
    setConserve(enabled);
  }, []);
  const publishDrafts = useCallback(() => {
    const composerDrafts = mail.composerDrafts();
    setData(previous => ({ ...previous, composerDrafts }));
  }, []);
  const [signIn, setSignIn] = useState<{ device: Device; request: AdminSignIn }>();
  useEffect(() => {
    if (!signIn) return;
    const timer = setTimeout(() => {
      setSignIn(current => current === signIn ? undefined : current);
    }, Math.max(0, signIn.request.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [signIn]);
  const [pending, setPending] = useState<{ incoming: PendingContact[]; outgoing: PendingContact[]; canRequestGroupContacts?: boolean }>({ incoming: [], outgoing: [] });
  const requestState = useMemo(() => ({
    canRequestGroupContacts: pending.canRequestGroupContacts,
    incoming: pending.incoming.map(person => describeRequest(person, data.contacts)),
    outgoing: pending.outgoing.map(person => describeRequest(person, data.contacts)),
  }), [pending, data.contacts]);
  const [connection, setConnection] = useState<ChatsProps['connection']>('connecting');
  const [transport, setTransport] = useState<{ device: Device; path?: ChatsProps['nodePath']; warn: boolean }>();
  const [syncPhase, setSyncPhase] = useState<'checking' | 'updating' | 'current'>('checking');
  const [retryingSend, setRetryingSend] = useState(false);
  const reconnectRef = useRef<(source?: 'manual') => void>(() => {});
  const reconnect = useCallback(() => reconnectRef.current(), []);
  const retryConnection = useCallback(() => reconnectRef.current('manual'), []);
  const [nodeVersion, setNodeVersion] = useState<string | null>();
  const { controls: nodeUpdates, receive: receiveUpdates, revision: updateRevision, role: nodeRole } =
    useNodeUpdates(device, connection, reconnect);
  const [typing, showTyping] = useState<string[]>([]);
  const [typingMembers, showTypingMembers] = useState<Record<string, string[]>>({});
  const writeTyping = useRef<ReturnType<typeof createTypingWriter>>(() => {});
  const [online, setOnline] = useState<string[]>([]);
  const lastSeen = useMemo(() => createLastSeen(device.account.id), [device.account.id]);
  const transfers = useMemo(() => createTransfers(debugModeEnabled), []);
  const downloads = useMemo(() => downloadQueue(), []);
  const cancel = useRef<(owner: Device, message: Message) => void>(() => {});
  const cancelUpload = useCallback((message: Message) => {
    if (message.sender === device.account.id && message.status === 'queued' && message.submissionId === message.id &&
        (message.image || message.attachment)) cancel.current(device, message);
  }, [device]);
  const desktop = desktopPresent !== undefined;
  const presence = useMemo(() => foregroundLease(device, desktop), [device, desktop]);
  useEffect(() => {
    if (desktopPresent !== undefined) presence.focus(desktopPresent);
  }, [desktopPresent, presence]);
  const [canEnablePush, setCanEnablePush] = useState(false);
  const [foregroundForPreviews, setForegroundForPreviews] = useState(() => AppState.currentState !== 'background');
  const [canLoadWaveforms, setCanLoadWaveforms] = useState(false);
  const [canPreviewFiles, setCanPreviewFiles] = useState(false);
  const missingRing = useRef<((requestedAt: number) => void) | undefined>(undefined);
  const [canRing, setCanRing] = useState(false);
  const [canPreviewPush, setCanPreviewPush] = useState(false);
  // Cached counts populate Chats, but aren't a new OS badge or the
  // Windows notification baseline. A push may have arrived while asleep.
  const [unreadCount, setUnreadCount] = useState<number>();
  const readRevision = useRef(0);
  const [pushSnapshot, setPushSnapshot] = useState<PushSnapshot>();
  const [unreadByPeer, setUnreadByPeer] = useState(() => mail.unreadState().unreadByPeer);
  const [unreadPending, setUnreadPending] = useState(false);
  const [arrivingUnread, setArrivingUnread] = useState<ChatsProps['arrivingUnread']>();
  const awaitingUnread = useRef(false);
  const publishUnread = useCallback((state: ReturnType<typeof mail.unreadState>, local: boolean, force = false) => {
    if (local && Platform.OS === 'windows') {
      setUnreadCount(previous => previous === undefined ? undefined : state.unreadCount);
    } else {
      setUnreadCount(state.unreadCount);
    }
    const entries = Object.entries(state.unreadByPeer);
    setUnreadByPeer(prev => !force && Object.keys(prev).length === entries.length &&
      entries.every(([id, n]) => prev[id] === n) ? prev : state.unreadByPeer);
  }, []);
  const [canGroups, setCanGroups] = useState(false);
  const [canCreateGroupPhoto, setCanCreateGroupPhoto] = useState(false);
  const refreshGroups = useRef<() => Promise<void>>(async () => {});
  const [canInviteGuest, setCanInviteGuest] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [canSyncNews, setCanSyncNews] = useState(false);
  const [canSyncForwarding, setCanSyncForwarding] = useState<boolean>();
  const [canSyncPinLayout, setCanSyncPinLayout] = useState<boolean>();
  const [canSyncMediaQuality, setCanSyncMediaQuality] = useState<boolean>();
  const rename = useRef<{ supported?: boolean; saving: boolean; revision: number }>({ saving: false, revision: 0 });
  const portrait = useRef<{ initial?: Promise<unknown>; editing: boolean }>({ editing: false });
  const botRevision = useRef(0);
  const blockedBot = useRef<(id: string) => void>(() => {});
  const botWrites = useRef(new Set<string>());
  const botInvites = useRef(new Map<string, string>());
  const [canDelete, setCanDelete] = useState(false);
  const wake = useRef<(mode?: 'ifWaiting') => void>(() => {});
  const refreshNodePath = useCallback(() => wake.current('ifWaiting'), []);
  const windowRef = useRef<ReturnType<typeof sendWindow> | undefined>(undefined);
  const prepareSend = useCallback(() => windowRef.current?.prepare() ?? (() => {}), []);
  const queueSend = useCallback(<T,>(persist: () => T) => {
    const finish = prepareSend();
    try {
      const result = persist();
      setData(mail.snapshot());
      wake.current();
      return result;
    } finally {
      finish();
    }
  }, [prepareSend]);
  const session = useRef<'open' | 'closing' | 'revoked'>('open');
  const stopCalls = useRef<() => void>(() => {});
  const [calling, setCalling] = useState<{ device: Device; actions: CallActions }>();
  const beforeClose = useRef<(() => void) | undefined>(undefined);
  const onClosing = useCallback((stop: () => void) => {
    beforeClose.current = stop;
    return () => { beforeClose.current = undefined; };
  }, []);
  const retired = useRef(new Set<string>());
  const callDirectory = useRef(data.contacts);
  useEffect(() => { callDirectory.current = data.contacts; }, [data.contacts]);
  const botIds = useRef(new Set(data.contacts.filter(p => p.bot).map(p => p.id)));
  const historyDirty = useRef(false);
  const reactionAlerts = pushSnapshot?.device === device ? pushSnapshot.reactionAlerts : undefined;
  const markReactionsSeen = useCallback((peer: string) => {
    if (session.current !== 'open') return;
    // After relaunch the authenticated snapshot may still be offline.
    if (reactionAlerts && !reactionAlerts.some(alert => alert.peer === peer)) return;
    if (mail.queueReactionReads(peer)) wake.current();
  }, [reactionAlerts]);

  const reply = useCallback<ReplyHandler>(async message => {
    if (session.current !== 'open' || retired.current.has(message.peer)) return false;
    return sendNotificationReply(device, message, () => {
      if (session.current === 'open') setData(mail.snapshot());
    });
  }, [device]);
  const visibleBotUI = connection !== 'revoked' && botInterface?.pairing === device ? botInterface.ui : undefined;
  const badges = useMemo(() => botBadges(data, visibleBotUI, unreadByPeer, unreadCount),
    [data, visibleBotUI, unreadByPeer, unreadCount]);
  const notifications = usePush(device, setBusy, canPreviewPush && connection === 'online', badges.total, pushSnapshot, badges.book, unreadByPeer, reply,
    reconnect, canRing && connection === 'online', calling?.device === device && calling.actions.busy);
  useEffect(() => {
    missingRing.current = notifications?.missingRing;
    return () => { missingRing.current = undefined; };
  }, [notifications?.missingRing]);
  const pendingMessages = connection !== 'revoked' && device.account.id === data.account.id
    ? notifications?.pendingMessages : undefined;
  const displayed = useMemo(() => withPushPreviews(data, pendingMessages), [data, pendingMessages]);

  const fetchBytes = useCallback((message: Message) => {
    return async (checkAvailable: () => void, isActive: () => boolean) => {
      const key = transferKey('download', message);
      const generation = transfers.generation;
      try {
        for (let attempt = 0; ; attempt++) {
          const bytes = await downloads.run(message.attachment ? undefined : galleryKey(message), () => {
            const active = () => generation === transfers.generation && session.current === 'open' && isActive();
            if (!active()) {
              throw new Error('Attachment no longer visible.');
            }
            checkAvailable();
            return transfers.track(key, observe => download(device, message, attempt, observe, checkAvailable, active));
          });
          if (generation !== transfers.generation) throw new Error('Attachment no longer visible.');
          if (bytes) return bytes;
          // No slot is held during backoff. Never rejoin a new session's queue.
          await new Promise(resolve => setTimeout(resolve, downloadDelays[attempt]));
          if (generation !== transfers.generation) throw new Error('Attachment no longer visible.');
        }
      } finally {
        if (generation === transfers.generation) transfers.cancelRetry(key);
      }
    };
  }, [device, transfers, downloads]);

  const endSession = useCallback(async (action: SessionAction) => {
    if (session.current !== 'open' && !(session.current === 'revoked' && action === 'forget')) return;
    session.current = 'closing';
    stopCalls.current();
    beforeClose.current?.();
    windowRef.current?.end();
    try {
      if (action === 'logout') await logout(device);
      if (action === 'delete') await deleteAccount(device);
    } catch (error) {
      session.current = 'open';
      wake.current();
      throw error;
    }
    try {
      lastSeen.replace([]);
      clearGifCache();
      await Promise.all([revokePush(), mail.forget(), clearShareTargets(), widgets?.clear(device)]);
      onDisconnect(action);
    } catch {
      // Never reopen a revoked archive because the OS refused local cleanup.
      session.current = 'revoked';
      setConnection('revoked');
    }
  }, [device, lastSeen, onDisconnect]);

  useEffect(() => {
    let stopped = false;
    let running = false;
    let requested = false;
    // Desktop sync follows the session. Window focus gates read receipts
    // separately. On mobile only outgoing drafts may continue in background.
    let active = !!waitForChanges || AppState.currentState !== 'background';
    let backgrounded = !active;
    const sending = sendWindow();
    windowRef.current = sending;
    if (!waitForChanges) presence.focus(AppState.currentState === 'active');
    let waiting = false;
    let live = false;
    let lastAlertCursor: number | undefined;
    let lastGroupAlertCursor: number | undefined;
    let lastEditRevision: number | undefined;
    let retryWaitAt = 0;
    let route = 0;
    let pathEpoch = 0;
    let sampledAt = -Infinity;
    setTransport(undefined);
    let syncFailures = 0;
    const drafts = writeBackoff();
    const uploads = writeBackoff();
    let quietDrain = false;
    let uploading = false;
    let uploadSettled = false;
    let retryUpload: { id: string; key: string } | undefined;
    let retrying: string | undefined;
    let lastWake = -Infinity;
    setRetryingSend(false);
    const reactions = writeBackoff();
    const sharingWrites = writeBackoff();
    let transcriptWrites = false;
    // Remembered capabilities allow offline taps. Wait for a current sync
    // before replaying caption or multi-reaction writes after reconnecting.
    let captionWrites = false;
    let multipleReactionWrites = false;
    const reactionReads = writeBackoff();
    const muteWrites = writeBackoff();
    const pinWrites = writeBackoff();
    const pinLayoutWrites = writeBackoff();
    const newsWrites = writeBackoff();
    const forwardingWrites = writeBackoff();
    const qualityWrites = writeBackoff();
    const composerWrites = writeBackoff();
    const previews = writeBackoff();
    const photoWrites = writeBackoff();
    const bioWrites = writeBackoff();
    const actions = [sharingWrites, reactions, reactionReads, muteWrites, pinWrites, pinLayoutWrites, newsWrites, forwardingWrites, qualityWrites, composerWrites, previews, photoWrites, bioWrites];
    let canLinkPreview = false;
    let richPreviews: boolean | undefined;
    let savedPreviews = false;
    let socialPreviews = false;
    let mapPreviews = false;
    let publicPreviews = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1200;
    const hints = createTypingRoster(showTyping, device.account.id, showTypingMembers);
    let foreground = 0;
    let onlineExpiry: ReturnType<typeof setTimeout> | undefined;
    let lastSeenExpiry: ReturnType<typeof setTimeout> | undefined;
    function cancelPresenceTimers() {
      clearTimeout(onlineExpiry);
      clearTimeout(lastSeenExpiry);
    }
    function clearPresence() {
      setTransport(undefined);
      hints.replace('groups', {});
      cancelPresenceTimers();
      lastSeen.replace([]);
      setOnline(old => old.length ? [] : old);
    }

    function open() {
      return !stopped && session.current === 'open';
    }

    liveBotUI.current = undefined;
    const botUI = createBotUI({
      account: device.account.id,
      directory: callDirectory.current,
      store: mail.botUIStore(device),
      request: command => requestBotUI(device, command),
      uuid: randomUUID, active: () => active, current: open,
      publish: ui => {
        liveBotUI.current = ui;
        setBotInterface({ pairing: device, ui });
      },
    });
    let botContacts = callDirectory.current.filter(p => p.bot);
    let botGroups = callDirectory.current.filter(p => p.group);
    let botUiRevision: number | undefined;
    blockedBot.current = id => {
      botContacts = botContacts.map(p => p.id === id && p.bot ? { ...p, bot: { ...p.bot, blocked: true } } : p);
      botUI.sync(botUiRevision, botContacts.concat(botGroups));
    };

    // Capabilities are live. Never advertise a lease on an older runtime or
    // repurpose the mailbox's (possibly relayed) connection for voice.
    let calls: ReturnType<typeof createCalls> | undefined;
    let mediaVersion: number | undefined;
    let retainingCall = false;
    let supportsContinuation = false;
    let notification: { remove(): void } | undefined;
    let ringChanges: { remove(): void } | undefined;
    let callSupport: { continuation: boolean; revision?: number } | undefined;
    let callTimer: ReturnType<typeof setInterval> | undefined;
    let callPeers = new Set<string>();
    function detachCalls() {
      retainingCall = false;
      notification?.remove();
      notification = undefined;
      ringChanges?.remove();
      ringChanges = undefined;
      clearInterval(callTimer);
      calls?.dispose();
      calls = undefined;
    }
    stopCalls.current = detachCalls;
    function updateCalls(page: import('./nodeApi').Page) {
      mediaVersion = hasCallVideo ? page.callsMedia : undefined;
      if (page.callsVersion !== 1) {
        callSupport = undefined;
        setCanRing(false);
        return detachCalls();
      }
      callPeers = new Set(page.contacts.filter(p => !p.deleted && !p.bot && !p.group && !p.saved).map(p => p.id));
      callSupport = { continuation: page.callsContinuation === 1, revision: page.callsRevision ?? page.wakeRevision };
      syncCalls();
    }
    // On return to this pairing, the previous mailbox read may still be
    // blocked. Reuse only its negotiated capabilities, never its call state.
    function syncCalls(force = false) {
      if (!active || !open() || !callSupport) return;
      const engine = requireOptionalNativeModule<Partial<VoiceEngine>>('PepperIroh') ?? undefined;
      if (!hasVoiceEngine(engine)) return;
      supportsContinuation = callSupport.continuation && engine.voiceContinuationSupported === true &&
        (Platform.OS === 'ios' || (Platform.OS === 'android' && !!engine.voiceWait &&
          !!engine.voiceBackgroundReady && !!engine.addListener));
      if (!calls) {
        let groups = false;
        calls = withGroupCalls(createCalls, {
          engine,
          uuid: randomUUID,
          prepareAudio: prepareCallAudio,
          approved: peer => open() && (active || retainingCall || AppState.currentState !== 'background') && peer !== device.account.id && callPeers.has(peer) && !retired.current.has(peer),
          mediaVersion: () => mediaVersion,
          continuation: () => supportsContinuation,
          screenRequiresContinuation: Platform.OS === 'ios' || Platform.OS === 'android',
          request: async command => {
            const owner = calls;
            const requestedAt = Date.now();
            const page = await callRequest(device, command);
            if (command.action === 'sync' && !command.holding && open() && owner === calls) {
              groups = page.callsGroupVoice === 1;
              setCanRing(page.callsRing === 1);
              if (page.callsRing === 1 && page.ringRegistered === false) missingRing.current?.(requestedAt);
            }
            return page;
          },
          ownerURL: device.url,
          homes: trial => startHomeTrials({
            ...trial, self: device.account.id,
            wait: supportsContinuation && engine.voiceWait ? ms => engine.voiceWait!(trial.id, ms) : undefined,
            request: command => requestCallHome(device, command),
          }),
          observation: command => observeCall(device, command),
          publish: actions => {
            setCalling(actions ? { device, actions } : undefined);
          },
          failed(message) { showAlert('Call', message); },
        }, {
          engine, self: device.account.id,
          supported: () => groups && open(),
          roster(group) {
            const chat = callDirectory.current.find(p => p.id === group && !p.deleted);
            if (!chat?.group || chat.group.pending?.length) return;
            return chat.group.members;
          },
          request: command => requestGroupCall(device, command),
        });
        if (Platform.OS === 'android' && engine.voiceContinuationSupported)
          notification = engine.addListener?.('onVoiceAction', calls.nativeAction);
        if (mobile && engine.incomingCallsSupported) {
          const system = requireOptionalNativeModule<Partial<import('./ringEnrollment').RingEngine>>('PepperIroh');
          const owner = calls;
          let pending = false;
          ringChanges = system?.addListener?.('onRingChange', event => {
            // Treat system call transitions as hints only. Token rotation
            // belongs to enrollment. Always ask the authenticated home.
            if (event.tokenChanged || pending || !active || owner !== calls) return;
            pending = true;
            queueMicrotask(() => {
              pending = false;
              if (owner === calls && active && open()) owner.wake(callSupport?.revision, true);
            });
          });
        }
        callTimer = setInterval(calls.tick, 1000);
      }
      calls.wake(callSupport.revision, force);
    }

    function offline() {
      setConnection('offline');
      setSyncPhase('checking');
    }

    function revokeSession() {
      stopped = true;
      clearTimeout(timer);
      cancelPresenceTimers();
      hints.clear();
      presence.enable(false);
      return endSession('forget');
    }

    // A sync on the old interface can take the whole bridge timeout to fail.
    // Release only the loop's read, never a write. Keep at most one old
    // request alive until its native reply or watchdog, and honor revocation.
    const handoff = Symbol('handoff');
    let retryingRead = false;
    let retiredRead = false;
    let interruptRead: ((source?: 'manual') => void) | undefined;
    function onCurrentPath<T>(read: Promise<T>) {
      return new Promise<T>((resolve, reject) => {
        let retired = false;
        // A tap can release a stalled offline retry. Never promote a push
        // wake to a handoff or interrupt a healthy or throttled poll on tap.
        const retryAfter = retryingRead ? Date.now() + 2000 : Infinity;
        interruptRead = source => {
          if (retiredRead || (source === 'manual' && Date.now() < retryAfter)) return;
          interruptRead = undefined;
          retired = retiredRead = true;
          requested = true;
          reject(handoff);
        };
        read.then(value => {
          if (retired) {
            retiredRead = false;
            return;
          }
          interruptRead = undefined;
          resolve(value);
        }, error => {
          if (retired) {
            retiredRead = false;
            if (open() && error instanceof NodeError && error.status === 401) void revokeSession();
            return;
          }
          interruptRead = undefined;
          reject(error);
        });
      });
    }

    function networkChanged() {
      if (!open() || !active) return;
      // Even coalesced network changes invalidate a sample already in flight.
      pathEpoch++;
      setTransport(undefined);
      interruptRead?.();
      resume(mobile);
    }

    function resume(checkCalls = false, source?: 'manual') {
      if (!open() || !active) return;
      // A notification, retry tap or window focus asks for fresh data. None
      // invalidates a measured path. Background and disconnect clear it separately.
      // Focus, path change and a tap can arrive together. A single wake
      // is enough, even if the previous route still has a request in flight.
      const now = Date.now();
      if (now >= lastWake && now - lastWake < 1000) return;
      lastWake = now;
      if (source) interruptRead?.(source);
      if (checkCalls) syncCalls(true);
      route++;
      retryWaitAt = 0;
      live = false;
      drafts.reconnect();
      uploads.reconnect();
      for (const action of actions) action.reconnect();
      transcriptWrites = false;
      captionWrites = multipleReactionWrites = false;
      delay = 1200;
      void refresh();
    }

    function clearRetry() {
      retrying = undefined;
      setRetryingSend(false);
      drafts.reset();
    }

    function clearSettledUpload() {
      if (!retryUpload || mail.pendingDraft(retryUpload.id)) return false;
      transfers.cancelRetry(retryUpload.key);
      retryUpload = undefined;
      uploads.reset();
      return true;
    }

    // A sync or desktop long poll must never postpone the writer's wake.
    function schedule(ms: number) {
      clearTimeout(timer);
      if (retrying) ms = Math.min(ms, drafts.remaining());
      if (retryUpload) ms = Math.min(ms, Math.max(drafts.remaining(), uploads.remaining()));
      for (const action of actions) {
        const remaining = action.remaining();
        if (remaining) ms = Math.min(ms, remaining);
      }
      timer = setTimeout(refresh, ms);
    }

    // Scope the queue to this session, including requests released after
    // teardown. Transient sync failures don't reset the composer's cadence.
    writeTyping.current = createTypingWriter((peer, active) => {
      if (!open() || peer === device.account.id || retired.current.has(peer)) return;
      return isGroupId(peer)
        ? changeGroup(device, peer, { action: 'typing', active })
        : activity(device, peer, { typing: active });
    });

    function historyChanged(messages: readonly Message[], ids?: Record<string, string[]>) {
      historyDirty.current = true;
      // History can paint before the network round trip for delivery receipts.
      // Only exact IDs in this sync may bridge that gap. A received status
      // alone includes imported history and messages read on other devices.
      if (ids && messages.length) {
        const candidates = new Map<string, Message[]>();
        for (const message of messages) {
          if (message.status !== 'received') continue;
          const peer = peerId(message, device.account.id);
          const recent = ids[peer];
          if (!Array.isArray(recent) || recent.length > 128 || !recent.includes(message.id)) continue;
          const batch = candidates.get(peer);
          if (batch) batch.push(message);
          else candidates.set(peer, [message]);
        }
        const arrivals: Record<string, MessageRef> = {};
        for (const [peer, batch] of candidates) {
          // Sync order can differ from transcript order (for example, a
          // bot can reopen an earlier post). Check local reads once per chat.
          batch.sort((a, b) => a.createdAt - b.createdAt);
          const tokens = batch.map(m => m.alertEntry ? m.id + '@' + m.alertEntry : m.id);
          const pending = mail.pendingReadIds(peer, tokens);
          const first = batch.find((_, i) => pending.has(tokens[i]));
          if (first) arrivals[peer] = { sender: first.sender, id: first.id };
        }
        if (Object.keys(arrivals).length) setArrivingUnread(previous => ({ ...arrivals, ...previous }));
      }
      // An ordinary Mac poll can publish an incoming row before the delivery
      // ACK or group revision retry. Keep the opening intent alive until the
      // matching unread snapshot lands, even when its count hasn't changed.
      if (Platform.OS === 'macos' && !awaitingUnread.current && messages.some(m => m.status === 'received')) {
        awaitingUnread.current = true;
        setUnreadPending(true);
      }
    }

    function publishHistory() {
      if (!historyDirty.current || !open()) return;
      setData(mail.snapshot());
      historyDirty.current = false;
    }

    // Group sync has a separate cursor. A membership operation can finish
    // while a page is in flight. Serialize that follow-up read behind it
    // so a stale roster never replaces the new one.
    let groupRead = Promise.resolve();
    let unreadWindow: { revision: number; ids: Record<string, string[]> } | undefined;
    let groupState: Pick<GroupPage, 'cursor' | 'unreadByPeer' | 'unreadRevision' | 'more'> | undefined;
    // A missing avatar must never stall the inbox. Keep only the latest
    // advertised versions, with one optional read in flight per session.
    let portraits: Record<string, number> | undefined;
    let loadingPortraits = false;
    const failedPortraits = new Map<string, { version: number; retryAt: number }>();
    async function refreshPortraits(botVersion: number) {
      if (loadingPortraits || !portraits || !active || !open()) return;
      loadingPortraits = true;
      try {
        for (const { id, version } of mail.missingPortraits(portraits)) {
          if (!active || !open() || botRevision.current !== botVersion) break;
          if (portraits?.[id] !== version || retired.current.has(id)) continue;
          const failed = failedPortraits.get(id);
          if (failed?.version === version && failed.retryAt > Date.now()) continue;
          try {
            const photo = await getPhoto(device, id);
            if (!open() || botRevision.current !== botVersion) break;
            if (retired.current.has(id) || portraits?.[id] !== version || photo.version !== version) continue;
            failedPortraits.delete(id);
            mail.savePhoto(id, photo);
            setData(mail.snapshot());
          } catch (error) {
            if (!open()) break;
            if (error instanceof NodeError && error.status === 401) {
              await revokeSession();
              return;
            }
            failedPortraits.set(id, { version, retryAt: Date.now() + 15_000 });
          }
        }
      } finally {
        loadingPortraits = false;
      }
    }
    // Keep portraits off the sync and send paths. Failed requests are
    // eligible again on the next sync, without marking the chat offline.
    let fetchingPhotos = false;
    async function refreshGroupPhotos() {
      if (fetchingPhotos || !active || !open()) return;
      fetchingPhotos = true;
      try {
        const pending = mail.missingGroupPhotos();
        while (pending.length && active && open()) {
          const batch = await Promise.allSettled(pending.splice(0, 3).map(async ({ id }) =>
            ({ id, result: await getGroupPhoto(device, id) })));
          if (!open()) return;
          let changed = false;
          for (const item of batch) {
            if (item.status === 'fulfilled' && mail.saveGroupPhoto(item.value.id, item.value.result)) changed = true;
          }
          if (changed) setData(mail.snapshot());
        }
      } finally {
        fetchingPhotos = false;
      }
    }
    function readGroups(direct?: Pick<import('./nodeApi').Page, 'unreadRevision' | 'unreadIds'>) {
      const read = groupRead.then(async () => {
        if (!active || !open()) return;
        const epoch = foreground;
        const pending = syncGroups(device, mail.groupCursor());
        const page = await (direct ? onCurrentPath(pending) : pending);
        if (!open()) return;
        if (page.rewindFrom !== undefined) unreadWindow = undefined;
        if (active && epoch === foreground) hints.replace('groups', page);
        const changed = mail.applyGroupPage(device, page);
        if (page.rewindFrom === undefined && botUiRevision !== undefined) {
          botGroups = page.groups;
          botUI.sync(botUiRevision, botContacts.concat(botGroups));
        }
        if (changed) {
          const aligned = direct && direct.unreadRevision === page.unreadRevision;
          historyChanged(page.messages, aligned ? direct.unreadIds ?? unreadWindow?.ids : undefined);
          publishHistory();
        }
        if (page.groups.some(g => g.group.photoVersion)) void refreshGroupPhotos().catch(() => {});
        const { cursor, unreadByPeer, unreadRevision, more } = page;
        groupState = { cursor, unreadByPeer, unreadRevision, more };
        // Alternate bounded reads with the outbox and direct conversations.
        if (page.more || (page.messages.length && mail.nextReceipts().length)) requested = true;
      });
      groupRead = read.catch(() => {});
      return read;
    }
    refreshGroups.current = readGroups;

    // One bounded, authenticated wake request per desktop session. Never
    // await it in the writer loop: local sends and reads must run immediately.
    async function listen(revision: number) {
      if (!waitForChanges || waiting || !open() || Date.now() < retryWaitAt) return;
      const startedOn = route;
      waiting = true;
      const ok = await waitForChanges(device, revision).catch(() => false);
      waiting = false;
      if (!open()) return;
      // Don't let a superseded wait disable the new path for 30s.
      if (startedOn !== route) {
        if (active && !syncFailures) void refresh();
        return;
      }
      live = ok;
      if (ok) void refresh();
      else {
        retryWaitAt = Date.now() + 30_000;
        if (!running && active) schedule(delay);
      }
    }

    // Fetch one local send at a time outside the sync loop. A slow page
    // must never hold up text, receipts, or the next send.
    let fetching = false;
    async function fetchPreviews() {
      if (fetching) return;
      fetching = true;
      try {
        while (active && open()) {
          const job = mail.nextPreviewFetch();
          if (!job) break;
          const preview = !canLinkPreview || (job.peer === device.account.id && !savedPreviews)
            ? null : await createLinkPreview(job.body, richPreviews === true, socialPreviews, mapPreviews, publicPreviews);
          if (!open()) return;
          if (mail.finishPreviewFetch(job, preview)) {
            setData(mail.snapshot());
            wake.current();
          }
        }
      } finally {
        fetching = false;
      }
    }

    // One preference change at a time, independent of the inbox and
    // ordinary sends. SQLite reconciles late ACKs against the same revision.
    let savingSharing: Promise<void> | undefined;
    function flushSharing() {
      if (savingSharing || !active || !sharingWrites.ready()) return;
      const change = mail.nextVoiceTranscriptSharing();
      if (!change) return;
      savingSharing = sharingWrites.attempt(() => updateVoiceTranscriptSharing(device, change))
        .then(result => {
          if (!open() || !result) return;
          mail.finishVoiceTranscriptSharing(change, result.accepted ? result.value : undefined);
          setData(mail.snapshot());
        })
        .catch(async error => {
          if (open() && error instanceof NodeError && error.status === 401) await revokeSession();
        })
        .finally(() => {
          savingSharing = undefined;
          if (open()) void refresh();
        });
    }

    // One media upload can run alongside sync, receipts and text in other
    // chats. Only SQLite decides which messages are safe to send next.
    async function sendMedia(draft: NonNullable<ReturnType<typeof mail.nextDraft>>, key: string) {
      uploading = true;
      try {
        if (draft.attachment?.kind === 'voice' && !draft.accessRevision && savingSharing &&
            mail.nextVoiceTranscriptSharing()?.enabled) {
          // Give a just-confirmed opt-in one poll interval to reach the
          // node. A slow preference reply should not block a voice send.
          let deadline: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([savingSharing, new Promise<void>(resolve => { deadline = setTimeout(resolve, 1200); })]);
          } finally {
            clearTimeout(deadline);
          }
          if (!open() || !mail.pendingDraft(draft.id) || (!active && !sending.pending())) return;
          draft.voiceTranscriptRevision = mail.voiceTranscriptRevision(draft);
        }
        const result = await transfers.track(key, observe => uploads.attempt(() =>
          submit(device, draft, observe, () => open() && (active || sending.pending()) && mail.pendingDraft(draft.id))));
        if (!open()) return;
        // Sync may have recovered the final acknowledgement before this
        // request returned, or the user may have left the group.
        if (!mail.pendingDraft(draft.id, true)) {
          transfers.cancelRetry(key);
          uploads.reset();
          return;
        }
        // A confirmed cancellation moves the caption to the next album item.
        // An ambiguous stop must not resend it if the cover already committed.
        if (!result?.accepted && result?.status !== 499 && mail.dropStoppedUpload(draft)) {
          transfers.cancelRetry(key);
          uploads.reset();
          setData(mail.snapshot());
          return;
        }
        if (!result) {
          retryUpload = { id: draft.id, key };
          return;
        }
        if (result.accepted) {
          mail.accepted(device, result.value.message);
          if (!botIds.current.has(draft.recipient) && !liveBotUI.current?.forPeer(draft.recipient)?.appOnly) donateShare(device, draft.recipient);
        } else if (result.status === 499) {
          mail.discardUpload(device, draft);
        } else {
          mail.markFailed(draft.id, true);
          if (active && draft.image?.size && result.status === 422) {
            showAlert('Media not sent', mediaUnavailable(mediaFeatures([draft.image])));
          } else if (active && draft.image?.size && result.status === 413) {
            showAlert('Media not sent', 'Couldn’t send this attachment. Select it again or try a lower quality.');
          } else if (active && draft.attachment?.localFileId && result.status === 413) {
            showAlert('File not sent', 'Couldn’t read the staged file. Choose the original file again.');
          } else if (active && draft.attachment && result.status === 422) {
            showAlert('Attachment not sent', 'A recipient’s node is offline or needs an update. Retry the message later.');
          }
        }
        setData(mail.snapshot());
      } catch (error) {
        if (!open()) return;
        clearPresence();
        if (error instanceof NodeError && error.status === 401) {
          stopped = true;
          await endSession('forget');
        } else {
          offline();
        }
      } finally {
        uploading = false;
        if (open()) {
          uploadSettled = !mail.pendingDraft(draft.id);
          sending.pending();
          void refresh();
        }
      }
    }

    // Ignore all late responses once this pairing has closed.
    const processVoice = recognizer && voiceTranscriptWorker(device, recognizer, {
      active: () => open() && active,
      online: () => transcriptWrites,
      downloadAllowed: () => allowVoiceDownload.current,
      load: (message, visible) => mail.loadAttachment(message, fetchBytes(message), {
        pending: downloads.pending, active: visible,
      }),
      publish: () => setData(mail.snapshot()),
      revoke: async () => { if (open()) await revokeSession(); },
    });

    async function refresh() {
      clearTimeout(timer);
      if (!open() || (!active && !sending.pending())) return;
      flushSharing();
      processVoice?.();
      if (running) {
        requested = true;
        return;
      }
      running = true;
      requested = false;
      uploadSettled = false;
      let yieldMs = 0;
      const startedOn = route;
      let reading = false;
      try {
        // A slow radio can turn twenty sequential sends into many seconds
        // without incoming messages. Give the inbox a turn after one poll
        // interval, then keep draining without waiting for a desktop wake.
        const pollAt = Date.now() + (quietDrain ? 3000 : 1200);
        quietDrain = false;
        let moreSends = false;
        for (let i = 0; drafts.ready(); i++) {
          if (i >= 20 || (active && i > 0 && Date.now() >= pollAt)) {
            moreSends = mail.hasPendingDraft();
            break;
          }
          if (!active && !sending.canContinue()) break;
          clearSettledUpload();
          const draft = mail.nextDraft(uploading || !uploads.ready());
          const key = draft?.image || draft?.attachment ? transferKey('upload', draft) : undefined;
          // Sync can recover a lost acknowledgement while the writer backs off.
          if (retrying && draft?.id !== retrying) clearRetry();
          if (!draft) break;
          // A retry can outlive a home capability or a recipient's bot grant.
          if (draft.image && (draft.image.motionSize || draft.image.hdrSize || isLargeVideo(draft.image)) &&
              !mail.mediaAllowed(draft.recipient, mediaFeatures([draft.image]))) {
            mail.markFailed(draft.id, true);
            setData(mail.snapshot());
            continue;
          }
          if ((draft.image || draft.attachment) && draft.accessRevision) {
            const contact = mail.directContact(draft.recipient);
            if (!contact || contact.bot?.accessRevision !== draft.accessRevision ||
                (draft.image ? !canSendBotPhoto(contact) : draft.attachment?.kind !== 'voice' || !canSendBotVoice(contact))) {
              mail.markFailed(draft.id, true);
              setData(mail.snapshot());
              continue;
            }
          }
          if (sendingReply(draft.id)) {
            // Notification replies reserve their first attempt separately.
            yieldMs = 1200;
            break;
          }
          // Also cover persisted drafts recovered at launch.
          if (active) sending.start();
          if (key) {
            retryUpload = undefined;
            void sendMedia(draft, key);
            continue;
          }
          const result = await drafts.attempt(() => submit(device, draft));
          if (!open()) return;
          if (!result) {
            retrying = draft.id;
            setRetryingSend(true);
            if (drafts.ready()) return;
            break;
          }
          if (retrying) clearRetry();
          if (result.accepted) {
            mail.accepted(device, result.value.message);
            if (!botIds.current.has(draft.recipient) && !liveBotUI.current?.forPeer(draft.recipient)?.appOnly) donateShare(device, draft.recipient);
          } else {
            mail.markFailed(draft.id, true);
          }
          setData(mail.snapshot());
        }
        sending.pending();
        if (!active) return;
        // Wait for live capability confirmation before replaying a delta.
        // A downgraded node might interpret a removal as a replacement.
        const pendingReaction = active && reactions.ready() && mail.nextReaction();
        if (pendingReaction && (!pendingReaction.target || captionWrites) &&
            (pendingReaction.selected === undefined || multipleReactionWrites)) {
          const { peer, ...reaction } = pendingReaction;
          const result = await reactions.attempt(() => sendReaction(device, peer, reaction));
          if (!open()) return;
          if (result && mail.finishReaction(pendingReaction, result.accepted, result.accepted ? result.value : undefined)) {
            if (!result.accepted || result.value !== undefined) setData(mail.snapshot());
            if (!result.accepted) {
              if (result.status === 422 && reaction.selected) {
                showReactionLimit();
              } else if (result.status === 409 && isGroupId(peer) && (reaction.target || reaction.requestId)) {
                showAlert('Reaction not sent', 'A group member’s node is offline or needs an update. Try again later.');
              } else if (reaction.target === 'caption' && result.status === 400) {
                showAlert('Reaction not sent', 'Check the caption and try again.');
              } else {
                showAlert('Couldn’t update reaction', 'Your node rejected this reaction. Try another emoji or check the conversation.');
              }
            }
          }
          if (result && mail.nextReaction()) requested = true;
        }
        // Recheck capabilities after a restart before replaying a queued
        // preview. Older nodes reject unknown fields and query strings.
        const update = active && richPreviews !== undefined && previews.ready() && mail.nextPreviewUpdate();
        if (update) {
          const preview = update.preview === null ? null : JSON.parse(update.preview);
          const incompatible = !canLinkPreview || (update.peer === device.account.id && !savedPreviews) ||
            (preview && ((!richPreviews && preview.image) || !supportsPreviewHref(preview.href, richPreviews === true, socialPreviews, mapPreviews, publicPreviews)));
          const result = incompatible ? { accepted: false } : await previews.attempt(() => isGroupId(update.peer)
            ? changeGroup(device, update.peer, { action: 'preview', id: update.id, preview })
            : activity(device, update.peer, { linkPreview: { id: update.id, preview } }));
          if (!open()) return;
          if (result && mail.finishPreviewUpdate(update, result.accepted) && !result.accepted) {
            setData(mail.snapshot());
            if (update.preview === null) showAlert('Couldn’t remove preview', 'Your node rejected the removal.');
          }
          if (result && mail.nextPreviewUpdate()) requested = true;
        }
        // Persist every page immediately. Only rebuild the full transcript
        // on changed pages 1, 2, 4, 8… and at the end of catch-up.
        let changedPages = 0;
        let nextSnapshot = 1;
        let retriedCounts = false;
        let owePage = moreSends;
        while (active) {
          // Yield between catch-up pages for a draft queued during a read.
          if (!owePage && requested && drafts.ready() && mail.hasPendingDraft()) return;
          const revision = rename.current.revision;
          const botVersion = botRevision.current;
          const updateEpoch = updateRevision.current;
          const reads = readRevision.current;
          const epoch = foreground;
          const sampling = pathEpoch;
          const known = unreadWindow;
          let page;
          try {
            reading = true;
            page = await onCurrentPath(sync(device, mail.cursor(), known?.revision));
            reading = false;
          } catch (error) {
            unreadWindow = undefined;
            // A downgrade may have restored the old strict query parser.
            if (open() && known && error instanceof NodeError && error.status === 400) continue;
            throw error;
          }
          if (!open()) return;
          if (page.rewindFrom !== undefined || page.unreadRevision !== known?.revision) unreadWindow = undefined;
          // A name write doesn't advance the message cursor. Re-read the
          // same page if it predates a successful save on this device.
          if (revision !== rename.current.revision || botVersion !== botRevision.current) continue;
          if (!page.more) rename.current.supported = page.canEditName === true;
          // A missing field revokes the previous request without a cursor change.
          const challenge = takeSignIn(page, device.account.id, Date.now());
          const role = page.account.id === device.account.id ? page.nodeRole : 'member';
          receiveUpdates(updateEpoch, role === 'admin' ? page.adminNodeUpdates : page.nodeUpdates, role);
          const request = active && epoch === foreground ? challenge : undefined;
          setSignIn(current => !request ? undefined
            : current?.device === device && current.request.id === request.id ? current : { device, request });
          const changed = mail.applyPage(device, page);
          transcriptWrites = page.supportsVoiceTranscripts === true && page.voiceTranscriptSharing?.enabled === true;
          // Establish pending tab resolution before the new directory becomes
          // visible. A newly paired device must not mark Chat read on arrival.
          if (page.rewindFrom === undefined) {
            botUiRevision = page.botUiRevision;
            botContacts = page.contacts.filter(p => p.bot);
            if (!page.canGroups) botGroups = [];
            botUI.sync(botUiRevision, botContacts.concat(botGroups));
          }
          if (changed) {
            retired.current = new Set(page.contacts.filter(peer => peer.deleted).map(peer => peer.id));
            botIds.current = new Set(page.contacts.filter(p => p.bot).map(p => p.id));
            historyChanged(page.messages, page.unreadIds ?? unreadWindow?.ids);
            if (++changedPages === nextSnapshot) {
              publishHistory();
              nextSnapshot *= 2;
            } else if (page.deletions?.length) publishHistory();
          }
          if (owePage) {
            owePage = false;
            requested = true;
          }
          // Each page has a full live snapshot, independent of the history
          // cursor. Don't wait for catch-up or revive hints from before sleep.
          if (active && epoch === foreground) {
            // The bridge samples the selected path for this node during sync.
            // Keep only the transition, never a ticking age or a stale route.
            if (startedOn === route && sampling === pathEpoch) {
              sampledAt = Date.now();
              const path = page.nodePath;
              const warn = (page.relayAgeMs ?? 0) >= relayWarningMs;
              setTransport(old => old?.device === device && old.path === path && old.warn === warn
                ? old : { device, path, warn });
            }
            // A valid page proves contact with the node. Only show catch-up
            // on launch or recovery, never during ordinary polls or writes.
            setSyncPhase(phase => phase === 'checking' ? 'updating' : phase);
            updateCalls(page);
            hints.replace('direct', page, retired.current);
            if (!page.canGroups) hints.replace('groups', {});
            // The online list advertises support. Older nodes never receive
            // a new request. Never persist the live roster in local history.
            presence.enable(Array.isArray(page.online));
            const ids = new Set(Array.isArray(page.online) ? page.online : []);
            const nextOnline = ids.size ? page.contacts.filter(p => !p.deleted && !p.bot && ids.has(p.id)).map(p => p.id) : [];
            setOnline(old => old.length === nextOnline.length && old.every((id, i) => id === nextOnline[i]) ? old : nextOnline);
            cancelPresenceTimers();
            const seen = lastSeen.replace(page.contacts, page.lastSeenMinutes);
            // A stalled read invalidates live status sooner than an approximate
            // age. Keep the short deadline for ages already in their final minute.
            if (nextOnline.length || seen) onlineExpiry = setTimeout(() => {
              setOnline(old => old.length ? [] : old);
              lastSeen.expireFinalMinute();
            }, 16_000);
            if (seen) lastSeenExpiry = setTimeout(() => lastSeen.replace([]), 60_000);
          }
          if (!page.more) {
            publishHistory();
            portraits = page.photos;
            for (const [id, failed] of failedPortraits) {
              if (portraits?.[id] !== failed.version) failedPortraits.delete(id);
            }
            if (waitForChanges && Number.isSafeInteger(page.wakeRevision) && page.wakeRevision !== undefined && page.wakeRevision >= 0) {
              if (syncFailures) retryWaitAt = 0;
              void listen(page.wakeRevision);
            }
            const supportsCaptions = page.canReact === true && page.supportsCaptionReactions === true;
            if (!captionWrites && supportsCaptions && mail.nextReaction()?.target) requested = true;
            captionWrites = supportsCaptions;
            const supportsMultiple = page.canReact === true && page.supportsMultipleReactions === true;
            if (!multipleReactionWrites && supportsMultiple && mail.nextReaction()?.requestId) requested = true;
            multipleReactionWrites = supportsMultiple;
            if (richPreviews === undefined && mail.nextPreviewUpdate()) requested = true;
            canLinkPreview = !!page.canLinkPreview;
            richPreviews = canLinkPreview && page.canRichLinkPreview === true;
            savedPreviews = !!page.canLinkPreview && !!page.canSaveMessages && page.canSavedLinkPreview === true;
            socialPreviews = richPreviews && page.canSocialLinkPreview === true;
            mapPreviews = socialPreviews && page.canMapLinkPreview === true;
            publicPreviews = mapPreviews && page.canPublicLinkPreview === true;
            composerPreviews.setSupport(page.canLinkPreview ? {
              rich: richPreviews, social: socialPreviews, maps: mapPreviews, publicPages: publicPreviews,
              saved: savedPreviews, local: device.account.id,
            } : null);
            if (page.canLinkPreview) void fetchPreviews().catch(() => {});
            const batch = mail.nextReceipts(page.canReadEditAlerts);
            if (active && batch.length) {
              const peer = batch[0].peer;
              if (isGroupId(peer)) {
                // Read implies delivered. Do not mark arrivals as read just
                // because their older neighbors were visible in this batch.
                const read = batch.filter(row => row.seen).map(row => row.id);
                const delivered = batch.filter(row => !row.seen).map(row => row.id);
                try {
                  if (read.length) {
                    const readAt = page.canReadTime ? Object.fromEntries(batch.flatMap(row =>
                      row.seen && row.readAt ? [[row.id, row.readAt]] : [])) : undefined;
                    const alerts = page.canReadEditAlerts ? batch.filter(row => row.seen && row.alertEntry) : [];
                    const alertEntries = alerts.length ? Object.fromEntries(alerts.map(row => [row.id, row.alertEntry!])) : undefined;
                    await changeGroup(device, peer, { action: 'read', ids: read, readAt, alertEntries });
                  }
                  if (open() && delivered.length) await changeGroup(device, peer, { action: 'delivered', ids: delivered });
                } catch (error) {
                  // Membership can be revoked while offline. Let the next
                  // roster sync retire the chat instead of retrying forever.
                  if (!(error instanceof NodeError && [403, 404, 410].includes(error.status))) throw error;
                }
              } else {
                // A bot read clears the account inbox only. Keep read times
                // and delivery-only acknowledgements out of its activity.
                const bot = page.contacts.some(p => p.id === peer && p.bot);
                const receipts = bot ? batch.filter(row => row.seen) : batch;
                if (receipts.length) await activity(device, peer, {
                  receipts: receipts.map(row => ({
                    id: row.id, read: !!row.seen, readAt: !bot && page.canReadTime && row.seen ? row.readAt ?? undefined : undefined,
                  })),
                });
              }
              if (!open()) return;
              mail.ackReceipts(batch);
              // This page predates the read. Fetch the new account totals
              // immediately instead of flashing the pre-read count.
              if (batch.some(row => row.seen)) continue;
              const pending = mail.nextReceipts();
              if (pending.some(row => row.seen)) continue;
              if (pending.length) requested = true;
            }
            const priorGroupCursor = groupState?.cursor;
            if (!page.canGroups) groupState = undefined;
            else if (active) {
              reading = true;
              await readGroups(page);
              reading = false;
              if (!open()) return;
            }
            setCanGroups(page.canGroups === true);
            setCanCreateGroupPhoto(page.canCreateGroupPhoto === true);
            // A visible row may have been read while either page was in
            // flight. Its wake will drain the receipt before we publish.
            const counts = { ...page.unreadByPeer, ...groupState?.unreadByPeer };
            const values = Object.values(counts);
            const complete = active && epoch === foreground && reads === readRevision.current && !groupState?.more;
            // A read on a second device and a new arrival can cancel each
            // other out in the total. Prefer matching revisions when available.
            const sameRevision = !groupState || page.unreadRevision === groupState.unreadRevision;
            const ids = page.unreadIds ?? unreadWindow?.ids;
            // Retry once, then leave the last confirmed snapshot in place
            // and let other queued work run until the next ordinary wake.
            const aligned = sameRevision && (!validCount(page.unreadCount) || !page.unreadByPeer ||
              values.reduce((sum, n) => sum + n, 0) === page.unreadCount);
            if (complete && !aligned && !retriedCounts) {
              retriedCounts = true;
              continue;
            }
            if (complete && aligned) {
              setArrivingUnread(undefined);
              const inbox = readInbox(page.inbox);
              const alerts = readReactionAlerts(page.reactionAlerts);
              if (alerts) mail.rememberReactionAlerts(alerts);
              const unreadRevision = Platform.OS === 'windows' ? page.unreadRevision : undefined;
              const quietPeers = Platform.OS === 'windows' && Array.isArray(page.quietPeers) ? page.quietPeers : undefined;
              const unreadEdits = unreadRevision !== lastEditRevision && ids ? mail.unreadEdits(ids) : undefined;
              lastEditRevision = unreadRevision;
              setPushSnapshot(previous => {
                if (page.canSyncInbox !== true && !alerts && unreadRevision === undefined) return undefined;
                if (previous?.device === device && previous.inbox?.scope === inbox?.scope) {
                  const prior = previous.inbox?.revision ?? -1;
                  const next = inbox?.revision ?? -1;
                  if (prior > next || (prior === next && previous.unreadRevision === unreadRevision && previous.reactionAlerts?.length === alerts?.length &&
                      !alerts?.some((alert, i) => previous.reactionAlerts?.[i].entry !== alert.entry))) return previous;
                }
                return { device, inbox, reactionAlerts: alerts, unreadRevision, unreadEdits, quietPeers,
                  unreadIds: unreadRevision === undefined ? undefined : ids };
              });
              if (validCount(page.unreadCount) && values.every(validCount)) {
                // A new arrival and a read can leave counts unchanged.
                const changed = Platform.OS === 'windows' &&
                  (lastAlertCursor !== page.cursor || lastGroupAlertCursor !== groupState?.cursor);
                lastAlertCursor = page.cursor;
                lastGroupAlertCursor = groupState?.cursor;
                publishUnread(mail.reconcileUnread(counts, page.unreadCount, ids), false, changed);
                const current = page.unreadRevision;
                unreadWindow = ids && Object.keys(ids).length && current !== undefined &&
                  Number.isSafeInteger(current) && current >= 0 ? { revision: current, ids } : undefined;
              }
              if (awaitingUnread.current) {
                awaitingUnread.current = false;
                setUnreadPending(false);
              }
              // Check the current alert window before replaying queued IDs.
              // A restored node may have reused a sequence number.
              const entries = alerts && reactionReads.ready() ? mail.nextReactionReads() : [];
              if (entries.length) {
                const result = await reactionReads.attempt(() => acknowledgeReactions(device, entries));
                if (!open()) return;
                if (result) {
                  mail.ackReactionReads(entries);
                  requested = true;
                }
              }
            }
            // Sync first so a lost reply can be acknowledged before a retry.
            // Only a fresh account snapshot retires queued edits. A newer
            // local toggle can arrive while this batch is on the wire.
            if (active && page.mutes && muteWrites.ready()) {
              const changes = mail.nextMuteChanges();
              if (changes.length) {
                const result = await muteWrites.attempt(() => updateMutes(device, changes));
                if (!open()) return;
                if (result?.accepted) requested = true;
              }
            }
            if (active && page.pins && pinWrites.ready()) {
              const changes = mail.nextPinChanges(page.canReorderPins === true);
              if (changes.length) {
                const result = await pinWrites.attempt(() => updatePins(device, changes));
                if (!open()) return;
                if (result?.accepted) requested = true;
              }
            }
            if (active && page.pinLayout && pinLayoutWrites.ready()) {
              const change = mail.nextPinLayoutChange();
              if (change) {
                const result = await pinLayoutWrites.attempt(() => updatePinLayout(device, change));
                if (!open()) return;
                if (result?.accepted) requested = true;
              }
            }
            if (active && page.news && newsWrites.ready()) {
              const change = mail.nextNewsChange(page.news.readThrough);
              if (change) {
                const result = await newsWrites.attempt(() => updateNews(device, change));
                if (!open()) return;
                if (result?.accepted) requested = true;
              }
            }
            if (active && page.forwarding && forwardingWrites.ready()) {
              const change = mail.nextForwardingChange();
              if (change) {
                const result = await forwardingWrites.attempt(() => updateForwarding(device, change));
                if (!open()) return;
                if (result?.accepted) requested = true;
              }
            }
            if (active && page.mediaQuality && qualityWrites.ready()) {
              const change = mail.nextMediaQualityChange();
              if (change) {
                const result = await qualityWrites.attempt(() => updateMediaQuality(device, change));
                if (!open()) return;
                if (result?.accepted) requested = true;
              }
            }
            // Only exchange draft text with a home node advertising support.
            // One page per pass lets receipts and queued sends interleave.
            if (active && page.draftRevision !== undefined && composerWrites.ready()) {
              const request = mail.nextComposerSync(page.draftRevision);
              if (request) {
                const result = await composerWrites.attempt(() => syncDrafts(device, request));
                if (!open()) return;
                if (result?.accepted) {
                  mail.applyComposerSync(request, result.value);
                  publishDrafts();
                  if (result.value.more || request.changes.length) requested = true;
                } else if (result && request.changes.length && [400, 413, 422].includes(result.status)) {
                  mail.keepDraftLocal(request.changes[0].seq);
                  requested = true;
                }
              }
            }
            // Sync before retrying so a lost response can be confirmed by
            // the owner's profile, without posting the edit a second time.
            if (active && page.bios && bioWrites.ready()) {
              const bio = mail.pendingBio();
              if (bio != null) {
                const result = await bioWrites.attempt(() => setProfileBio(device, bio));
                if (!open()) return;
                if (result) {
                  const current = mail.finishBio(device, bio, result.accepted);
                  if (current && !result.accepted) {
                    setData(mail.snapshot());
                    showAlert('Couldn’t save your bio', 'Review your bio in My Profile and try again.');
                  }
                  requested = true;
                }
              }
            }
            // A remote version (even a removal) supersedes setup. Read the
            // snapshot before every retry, including after a lost response.
            const self = device.account.id;
            if (active && page.photos && page.photos[self] === undefined && !portrait.current.editing && photoWrites.ready()) {
              const pending = mail.pendingProfilePhoto(device);
              if (pending) {
                const write = photoWrites.attempt(() => setPhoto(device, pending.photo, true));
                portrait.current.initial = write;
                const result = await write;
                if (!open()) return;
                portrait.current.initial = undefined;
                if (result) {
                  mail.finishProfilePhoto(self, pending.key, result.accepted ? pending.photo : null);
                  if (result.accepted) requested = true;
                  else {
                    setData(mail.snapshot());
                    showAlert('Couldn’t save your photo', 'You can add another photo in My Profile.');
                  }
                }
              }
            }
            void refreshPortraits(botVersion).catch(() => {});
            setNodeVersion(page.nodeVersion === undefined ? null :
              typeof page.nodeVersion === 'string' ? page.nodeVersion : undefined);
            setCanEnablePush(page.canEnablePush === true);
            setCanLoadWaveforms(page.supportsVoiceWaveforms === true);
            setCanPreviewFiles(page.canPreviewFiles === true);
            setCanPreviewPush(page.canPreviewPush === true && page.canEnablePush === true);
            setCanInviteGuest(page.canInviteGuest === true);
            setCanEdit(page.canEdit === true);
            setCanForward(page.canForward === true);
            setCanSyncNews(!!page.news);
            setCanSyncForwarding(!!page.forwarding);
            setCanSyncPinLayout(!!page.pinLayout);
            setCanSyncMediaQuality(!!page.mediaQuality);
            setCanDelete(page.canDelete === true);
            // Requests can change independently of the message cursor. Keep
            // them out of both the durable address book and the send queue.
            const next = { incoming: page.incoming ?? [], outgoing: page.outgoing ?? [],
              canRequestGroupContacts: page.canRequestGroupContacts === true };
            setPending(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
            // Group history can span several passes through the direct inbox.
            if (active && epoch === foreground && !groupState?.more) setSyncPhase('current');
            // On quiet links amortize the round trip over more queued sends.
            // Only the immediately following batch can use the longer slice.
            quietDrain = moreSends && active && startedOn === route && epoch === foreground &&
              !groupState?.more && priorGroupCursor === groupState?.cursor &&
              !page.messages.some(m => m.sender !== device.account.id);
            break;
          }
        }
        if (active) {
          // A tunnel can end without a path-change notification. First let
          // sync reconcile any lost replies, then release transport retries
          // once on recovery. Explicit node backpressure keeps its deadline.
          if (syncFailures && startedOn === route) {
            if (retrying) drafts.reconnect();
            if (retryUpload) uploads.reconnect();
          }
          processVoice?.();
          setConnection('online');
          retryingRead = false;
          syncFailures = 0;
          delay = 1200;
        }
      } catch (error) {
        if (!open() || error === handoff) return;
        // A foreground/path wake already queued a fresh sync. A late failure
        // from the old route can't speak for it. Revocation is authoritative.
        const revoked = error instanceof NodeError && error.status === 401;
        if (reading && !revoked && startedOn !== route) return;
        // Clear group activity on disconnect. A failed group request must
        // not cancel an independent direct typing lease during backoff.
        unreadWindow = undefined;
        clearPresence();
        transcriptWrites = false;
        captionWrites = multipleReactionWrites = false;
        if (revoked) {
          await revokeSession();
        } else {
          presence.enable(false);
          offline();
          live = false;
          route++;
          syncFailures++;
          // Recover a single dropped read within the title's grace period.
          // Stagger repeated retries and keep server backpressure intact.
          retryingRead = reading && !(error instanceof NodeError);
          if (retryingRead) {
            const base = syncFailures === 1 ? 250 : 1000 * 2 ** Math.min(3, syncFailures - 2);
            delay = Math.round(base * (0.9 + Math.random() * 0.2));
          } else {
            delay = Math.min(15_000, Math.max(1200, delay) * 2);
          }
          yieldMs = delay;
        }
      } finally {
        running = false;
        // A paused or interrupted sync can end between publication points.
        // Never flush after logout. Leave the flag set if local storage fails.
        try {
          publishHistory();
        } catch {
          clearPresence();
          offline();
        }
        // A healthy wait wakes on changes or after seven seconds. Keep a
        // watchdog for transport stalls and poll normally on older nodes.
        if (open() && retrying && !mail.pendingDraft(retrying)) {
          // Sync recovered a lost acknowledgement. A following draft
          // must not inherit this one's backoff or stale transfer status.
          clearRetry();
          if (mail.hasPendingDraft()) requested = true;
        }
        if (open() && clearSettledUpload()) uploadSettled = true;
        if (open() && active) {
          // A completed upload can unblock the next draft during sync. Drain
          // immediately before a stale cancel tap or the next timer tick.
          if (uploadSettled && !yieldMs && !uploading && drafts.ready() && mail.hasPendingDraft()) {
            void refresh();
          } else schedule(requested ? 0 : live && waiting ? 8000 : delay);
        }
        if (open() && !active && !uploading && sending.pending()) {
          // RN timers can stop with the UI. A native wake respects backoff,
          // yields after a full batch and goes quiet when the OS expires it.
          void sending.retry(Math.max(yieldMs, drafts.remaining(), uploads.remaining()), () => {
            if (!active && open()) void refresh();
          });
        }
      }
    }

    wake.current = mode => {
      // Opening desktop Settings can interrupt an idle seven-second wait.
      // Reuse ordinary sync, without disturbing backoff or queuing another read.
      if (mode === 'ifWaiting' && (!live || !waiting || running || Date.now() - sampledAt < 1200)) return;
      void refresh();
    };
    cancel.current = (owner, message) => {
      if (!open() || owner !== device || !mail.pendingDraft(message.id)) return;
      const key = transferKey('upload', message);
      transfers.cancelUpload(key, () => {
        mail.discardUpload(device, message);
        setData(mail.snapshot());
        void refresh();
      }, () => mail.stopRetryingUpload(message));
    };
    reconnectRef.current = source => resume(false, source);
    const unsubscribe = subscribeReconnect(networkChanged, setUnmetered);
    const subscription = AppState.addEventListener('change', state => {
      setForegroundForPreviews(state === 'active');
      if (state !== 'active') setSignIn(undefined);
      if (!waitForChanges) presence.focus(state === 'active');
      // Reapply even an unchanged revision after a delayed delivery. On Mac
      // the mailbox continues syncing while the window is in the background.
      if (waitForChanges && state !== 'active') return;
      setPushSnapshot(undefined);
      // On the next successful sync, repair even an unchanged icon count.
      // The chat rows keep their per-peer counts throughout.
      if (Platform.OS !== 'windows') setUnreadCount(undefined);
      const returning = !active && state === 'active';
      active = state === 'active';
      if (active) {
        retainingCall = false;
        calls?.foreground();
        if (backgrounded) {
          // Path events can be missed during suspension. A brief inactive
          // transition (e.g. opening Notification Center) keeps its read.
          interruptRead?.();
          setSyncPhase('checking');
        }
        backgrounded = false;
        if (sending.pending()) sending.start();
        resume(mobile && returning);
      }
      else {
        if (state === 'background') {
          backgrounded = true;
          transcriptWrites = false;
          retainingCall = Platform.OS === 'android' && calls?.pauseForPermission() === true;
          if (!retainingCall && calls) {
            // Preserve only an already established, natively leased call.
            retainingCall = true;
            retainingCall = calls.background();
          }
          if (!retainingCall) detachCalls();
        }
        lastWake = -Infinity;
        foreground++;
        hints.clear();
        clearPresence();
        clearTimeout(timer);
        if (sending.pending()) void refresh();
      }
    });
    void refresh();
    return () => {
      stopped = true;
      blockedBot.current = () => {};
      detachCalls();
      unsubscribe();
      reconnectRef.current = () => {};
      rename.current.revision++;
      sending.end();
      windowRef.current = undefined;
      downloads.clear();
      transfers.clear();
      clearTimeout(timer);
      hints.clear();
      cancelPresenceTimers();
      lastSeen.replace([]);
      presence.enable(false);
      subscription.remove();
    };
  }, [device, composerPreviews, endSession, waitForChanges, mobile, hasCallVideo, presence, lastSeen, transfers, downloads, publishUnread, publishDrafts, receiveUpdates, updateRevision, fetchBytes, recognizer]);

  const checkContact = useCallback((peer: string) => {
    if (session.current !== 'open') throw new Error('Pair this device again to send.');
    const contact = data.contacts.find(person => person.id === peer && !person.deleted);
    if (retired.current.has(peer) || !contact || liveBotUI.current?.forPeer(peer)?.appOnly) {
      throw new Error('Contact unavailable.');
    }
    return contact;
  }, [data.contacts]);

  const saveComposerDraft = useCallback((peer: string, draft: ComposerDraft) => {
    if (session.current !== 'open' || retired.current.has(peer)) return;
    if (mail.saveComposerDraft(peer, draft, composerPreviews.current(peer, draft.body)?.page === null)) {
      publishDrafts();
      wake.current();
    }
  }, [publishDrafts, composerPreviews]);

  const setNewsSubscribed = useCallback((subscribed: boolean) => {
    if (session.current !== 'open' || !mail.setNewsSubscribed(subscribed)) return;
    setData(mail.snapshot());
    wake.current();
  }, []);

  const readNews = useCallback((through: number) => {
    if (session.current !== 'open' || !mail.readNews(through)) return;
    setData(mail.snapshot());
    wake.current();
  }, []);

  const setHideSenderByDefault = useCallback((value: boolean) => {
    if (session.current !== 'open') return;
    mail.setHideSenderByDefault(value);
    setData(mail.snapshot());
    wake.current();
  }, []);

  const setVoiceTranscriptSharing = useCallback((enabled: boolean) => {
    if (session.current !== 'open') return;
    mail.setVoiceTranscriptSharing(enabled);
    setData(mail.snapshot());
    wake.current();
  }, []);

  const setMediaQuality = useCallback((key: keyof MediaQualityDefaults, quality: MediaQuality) => {
    if (session.current !== 'open') return;
    mail.setMediaQuality(key, quality);
    setData(previous => ({ ...previous, [key]: quality }));
    wake.current();
  }, []);
  const setPhotoQuality = useCallback((value: MediaQuality) => setMediaQuality('photoQuality', value), [setMediaQuality]);
  const setVideoQuality = useCallback((value: MediaQuality) => setMediaQuality('videoQuality', value), [setMediaQuality]);

  const setPinsAsRows = useCallback((value: boolean) => {
    if (session.current !== 'open' || !mail.setPinsAsRows(value)) return;
    setData(previous => ({ ...previous, pinsAsRows: value }));
    wake.current();
  }, []);

  const setMutedUntil = useCallback((peer: string, until: number) => {
    if (session.current !== 'open' || !mail.setMutedUntil(peer, until)) return;
    const mutedUntil = mail.mutedUntil();
    setData(previous => ({ ...previous, mutedUntil }));
    wake.current();
  }, []);

  const setPinned = useCallback((peer: string, pinned: boolean) => {
    if (session.current !== 'open') return;
    mail.setPinned(peer, pinned);
    setData(mail.snapshot());
    wake.current();
  }, []);

  const movePin = useCallback((peer: string, before: string | null) => {
    if (session.current !== 'open') return;
    mail.movePin(peer, before);
    setData(mail.snapshot());
    wake.current();
  }, []);

  const send = useCallback((peer: string, body: string, replyTo?: MessageRef, media?: ChatImage | ChatAttachment, mentions?: readonly Mention[], prepared?: PreparedPreview) => {
    const contact = checkContact(peer);
    if (media) mail.checkMediaRecipient(device, contact);
    if (replyTo && !data.canReply) throw new Error('Replies are unavailable on this node.');
    const paste = !media && prepared && composerPreviews.current(peer, body) === prepared ? prepared
      : !media && mail.draftPreviewDismissed(peer, body) ? { page: null } : undefined;
    const sent = queueSend(() => mail.enqueue(device, peer, body, replyTo, media, mentions, undefined, undefined, paste));
    if (paste && 'pending' in paste && paste.pending) void paste.pending.then(page => {
      if (session.current === 'open' && mail.finishPaste(sent, page)) {
        setData(mail.snapshot());
        wake.current();
      }
    }).catch(() => {});
    // The return value is the local flight, never the submission payload.
    if (paste && sent.body === body.trim()) {
      if (paste.page) return { ...sent, linkPreview: paste.page };
      if ('pending' in paste && paste.pending) return { ...sent, previewPending: true as const };
    }
    return sent;
  }, [device, checkContact, data.canReply, queueSend, composerPreviews]);

  const sendPhotos = useCallback((peer: string, body: string, replyTo: MessageRef | undefined, photos: ChatImage[], mentions?: readonly Mention[]) => {
    mail.checkMediaRecipient(device, checkContact(peer));
    if (replyTo && !data.canReply) throw new Error('Replies are unavailable on this node.');
    return queueSend(() => mail.enqueuePhotos(device, peer, body, replyTo, photos, mentions));
  }, [device, checkContact, data.canReply, queueSend]);

  const replayToken = useCallback((message: Message) => {
    try { return mail.replayToken(device.account.id, message); }
    catch { return undefined; } // A cache write failure must not block explicit playback.
  }, [device]);

  // Retiring an image or changing accounts replaces both the loader and
  // its in-memory sources. Late results stay with the previous loader.
  const { mediaCache, videoDurations } = useMemo(() => {
    const videoDurations = createVideoDurations(message => {
      if ((message.image?.size ?? 0) <= maxVideoBytes) return;
      const token = replayToken(message);
      return token ? mail.readVideoDuration(token) ?? undefined : undefined;
    });
    return { mediaCache: data.mediaCache, videoDurations };
  }, [data.mediaCache, replayToken]);

  const { loadImage, readCachedPhoto, photoSources } = useMemo(() => {
    function rememberTime(message: Message, source?: string) {
      if (!source || message.image?.kind !== 'video' || videoDurations.get(message)) return;
      void inlineVideoDuration(source).then(seconds => {
        if (seconds) videoDurations.set(message, seconds);
      });
    }
    return {
      photoSources: createPhotoSources(),
      async loadImage(message: Message, isActive?: () => boolean, refresh = false) {
        if (session.current !== 'open') throw new Error('Attachment unavailable.');
        const source = await mediaCache.loadImage(message, fetchBytes(message), refresh, { pending: downloads.pending, active: isActive });
        rememberTime(message, source);
        return source;
      },
      async readCachedPhoto(message: Message, active?: () => boolean) {
        const source = await mail.readCachedPhoto(message, () => session.current === 'open' && (!active || active()));
        rememberTime(message, source);
        return source;
      },
    };
  }, [fetchBytes, mediaCache, downloads, videoDurations]);

  const loadAttachment = useCallback(async (message: Message) => {
    if (session.current !== 'open') throw new Error('Attachment unavailable.');
    return mail.loadAttachment(message, fetchBytes(message), { pending: downloads.pending });
  }, [fetchBytes, downloads]);
  const readCachedVoice = useCallback((message: Message) =>
    mail.readCachedVoice(message, () => session.current === 'open'), []);
  const fetchWaveforms = foregroundForPreviews && canLoadWaveforms && connection === 'online' && !conservePrefetch;
  const loadVoiceWaveform = useCallback((message: Message, visible: () => boolean) => {
    const generation = transfers.generation;
    const active = () => session.current === 'open' && generation === transfers.generation && visible();
    return mail.loadVoiceWaveform(message, active, fetchWaveforms ? async available => {
      // Let short scrolls pass before reserving a preview slot.
      await new Promise(resolve => setTimeout(resolve, 120));
      if (!available()) throw new Error('Preview unavailable.');
      return downloads.run(galleryKey(message), () => {
        if (!available() || AppState.currentState === 'background') throw new Error('Preview unavailable.');
        return getVoiceWaveform(device, message);
      });
    } : undefined);
  }, [device, downloads, transfers, fetchWaveforms]);

  const previews = useMemo(() => createFilePreviewLoader((message, visible) => {
    const peer = peerId(message, device.account.id);
    const check = () => {
      if (!visible() || !mail.locate(peer, message)) {
        throw new Error('File unavailable.');
      }
    };
    return downloads.run(galleryKey(message), async () => {
      check();
      const preview = await getFilePreview(device, message);
      check();
      return preview;
    });
  }), [device, downloads]);
  const loadFilePreview = useCallback((message: Message, visible: () => boolean = () => true) => {
    const generation = transfers.generation;
    return previews(message, () => session.current === 'open' && generation === transfers.generation && visible());
  }, [previews, transfers]);

  const saveLargeFile = useCallback(async (message: Message, sink?: DownloadSink) => {
    const generation = transfers.generation;
    const peer = peerId(message, device.account.id);
    const check = () => {
      if (session.current !== 'open' || transfers.generation !== generation || !mail.locate(peer, message)) {
        throw new Error('File unavailable.');
      }
    };
    const key = transferKey('download', message);
    if (message.image && sink && (message.status === 'queued' || message.status === 'failed')) {
      return downloads.run(undefined, () => mail.readQueuedMedia(message, {
        active: () => session.current === 'open' && generation === transfers.generation && sink.active(),
        write: sink.write,
      }));
    }
    await downloads.run(undefined, () => transfers.track(key, observe => downloadFile(device, message, check, observe, sink)));
  }, [device, downloads, transfers]);

  const posters = useMemo(() => videoPosters(replayToken, mail.readVideoPoster, mail.cacheVideoPoster,
    mail.readVideoDuration, videoDurations.set,
    (message, generate) => downloads.run(galleryKey(message), () =>
      generate(offset => message.status === 'queued' || message.status === 'failed'
        ? mail.queuedVideoChunk(message, offset) : videoPreviewChunk(device, message, offset)))), [device, downloads, replayToken, videoDurations]);
  const cachedPostersOnly = conservePrefetch || connection === 'offline';
  const loadVideoPreview = useCallback((message: Message, visible: () => boolean) => {
    const generation = transfers.generation;
    return posters.load(message, () => session.current === 'open' && generation === transfers.generation && visible(), cachedPostersOnly);
  }, [posters, transfers, cachedPostersOnly]);

  // Playback outlives poster invalidation, but never a device session.
  const replayForSession = useCallback((message: Message) =>
    session.current === 'open' ? replayToken(message) : undefined, [replayToken]);
  const loadVideo = useMemo(() => {
    async function load(message: Message, sink: DownloadSink) {
      if (message.image?.kind !== 'video' || (message.image.size ?? 0) <= maxVideoBytes ||
          session.current !== 'open') throw new Error('Video unavailable.');
      await posters.download(message, sink, target => saveLargeFile(message, target));
    }
    load.replayToken = replayForSession;
    return load;
  }, [saveLargeFile, replayForSession, posters]);

  const deleteMessage = useCallback(async (message: Message, scope: DeleteScope) => {
    if (session.current !== 'open') throw new Error('This session has ended.');
    const peer = peerId(message, device.account.id);
    if (message.status === 'queued' || message.status === 'failed' || !mail.locate(peer, message)) {
      throw new Error('Message unavailable.');
    }
    if (scope === 'everyone' && isGroupId(peer) && message.sender !== device.account.id &&
        data.contacts.find(person => person.id === peer)?.group?.creator !== device.account.id) {
      throw new Error('Only the author or group creator can delete this message for everyone.');
    }
    try {
      await requestDeletion(device, message, peer === device.account.id ? 'me' : scope);
      if (session.current !== 'open') throw new Error('This session has ended.');
      mail.applyDeletion(device, message);
      setData(mail.snapshot());
      readRevision.current++;
      publishUnread(mail.unreadState(), true);
    } catch (error) {
      if (error instanceof NodeError) throw new Error('Couldn’t delete this message. Try again.');
      throw error;
    } finally {
      if (session.current === 'open') wake.current();
    }
  }, [device, data.contacts, publishUnread]);

  const sendForward = useCallback(async (request: ForwardRequest) => {
    if (session.current !== 'open' || retired.current.has(request.recipient)) throw new Error('Chat unavailable.');
    if (liveBotUI.current?.forPeer(request.recipient)?.appOnly) throw new ForwardRejected('This app can’t receive forwarded messages.');
    if (!isGroupId(request.recipient) && mail.directContact(request.recipient)?.bot) {
      throw new ForwardRejected('Bots can’t receive forwarded messages.');
    }
    try {
      await forwardMessage(device, request);
    } catch (error) {
      if (error instanceof NodeError) {
        if (error.status === 412) throw new ForwardRejected('This message changed or was deleted. Open the chat again.');
        if (error.status === 409 && !request.hideSender) {
          throw new ForwardRejected('Can’t include the sender right now. Try again later or choose Hide Sender.');
        }
        if (error.status === 422) throw new ForwardRejected('This chat can’t receive this attachment yet.');
        if (rejected(error)) throw new ForwardRejected('This message can’t be forwarded to that chat.');
      }
      throw new Error('Couldn’t confirm forwarding. Check your connection and retry.');
    } finally {
      if (session.current === 'open') wake.current();
    }
  }, [device]);

  // Keep the per-selection retry IDs for this session, and only bind the
  // live session checks when a forward is actually requested.
  const forward = useMemo<NonNullable<ChatsProps['forward']>>(() => {
    let deliver: ReturnType<typeof createForwarder> | undefined;
    return (messages, recipient, options) => {
      deliver ??= createForwarder(device.account.id, randomUUID, sendForward, mail.mediaAllowed);
      return deliver(messages, recipient, options);
    };
  }, [device.account.id, sendForward]);

  const saveEdit = useCallback(async (message: Message, text: string, mentions?: readonly Mention[], location = false) => {
    const body = editBody(device.account.id, message, text);
    checkContact(message.recipient);
    try {
      const ranges = mail.outgoingMentions(device.account.id, message.recipient, text, mentions);
      const result = await edit(device, message, body, ranges);
      if (session.current !== 'open') throw new Error('This session has ended.');
      mail.applyEdit(device, message, body, result.message);
      setData(mail.snapshot());
    } catch (error) {
      if (location) throw error;
      if (error instanceof NodeError && error.status === 409) {
        throw new Error('This message changed on another device. Reopen it to edit the latest version.');
      }
      if (error instanceof NodeError) throw new Error('Your node could not save this edit.');
      throw error;
    } finally {
      // Reconcile a conflict or a lost acknowledgement, including on idle Macs.
      if (session.current === 'open') wake.current();
    }
  }, [device, checkContact]);

  const editMessage = useCallback((message: Message, text: string, mentions?: readonly Mention[]) => {
    const plain = staticLocationBody(text.trim());
    return plain === text.trim() ? saveEdit(message, text, mentions) : saveEdit(message, plain);
  }, [saveEdit]);

  const react = useCallback((message: Message, emoji: string | null, target?: 'caption') => {
    const peer = peerId(message, device.account.id);
    checkContact(peer);
    const direct = isGroupId(peer) ? undefined : mail.directContact(peer);
    if (!canReactToMessage(direct, message, data, target)) throw new Error('Reactions are unavailable for this message.');
    if (!mail.queueReaction(device, peer, message, emoji, target)) {
      showReactionLimit();
      return;
    }
    setData(mail.snapshot());
    wake.current();
  }, [device, checkContact, data]);

  const removeLinkPreview = useCallback((message: Message) => {
    if (session.current !== 'open' || !data.canLinkPreview || !message.linkPreview ||
        message.sender !== device.account.id || retired.current.has(message.recipient)) return;
    mail.removeLinkPreview(device, message);
    setData(mail.snapshot());
    wake.current();
  }, [device, data.canLinkPreview]);

  const discardFailed = useCallback((message: Message) => {
    if (session.current !== 'open' || !mail.discardFailed(device, message)) return;
    if (message.image || message.attachment) transfers.cancelRetry(transferKey('upload', message));
    setData(mail.snapshot());
    wake.current();
  }, [device, transfers]);

  const retry = useCallback((id: string) => {
    if (session.current !== 'open') return;
    queueSend(() => mail.markFailed(id, false));
  }, [queueSend]);

  const markRead = useCallback((peer: string, ids: string[]) => {
    if (session.current !== 'open' || !mail.markRead(peer, ids)) return;
    readRevision.current++;
    // Electron also retires pending toasts on local reads. Keep their
    // identities aligned with the locally projected counts until sync.
    if (Platform.OS === 'windows') {
      const read = new Set(isGroupId(peer) ? ids.map(id => id.split('@', 1)[0]) : ids);
      setPushSnapshot(previous => {
        const recent = previous?.unreadIds?.[peer];
        if (!previous || !Array.isArray(recent) || !recent.some(id => read.has(id))) return previous;
        return { ...previous, unreadIds: { ...previous.unreadIds, [peer]: recent.filter(id => !read.has(id)) } };
      });
    }
    publishUnread(mail.unreadState(), true);
    wake.current();
  }, [publishUnread]);
  const setTyping = useCallback((peer: string, active: boolean) => {
    if (botIds.current.has(peer)) return;
    if (canGroups || !isGroupId(peer)) writeTyping.current(peer, active);
  }, [canGroups]);

  const [groupAppVisit, setGroupAppVisit] = useState<ChatsProps['groupAppVisit']>();
  const visitGroupApp = useCallback((group: string, bot: string, grant?: string) => {
    const peer = mail.snapshot().contacts.find(p => p.id === group);
    const seat = peer && groupAppSetup(peer, bot, device.account.id);
    const app = peer?.group?.members.find(p => p.id === bot)?.bot?.groupApp;
    if (session.current !== 'open' || !app || !seat || seat.enabled || (grant && grant !== seat.grant)) return;
    let pending = true;
    const until = Date.now() + 2500;
    setGroupAppVisit({ group, bot, revision: app.revision, viewId: app.viewId, consume() {
      if (!pending || Date.now() >= until) return false;
      pending = false;
      return true;
    } });
  }, [device]);

  const bots = useMemo<ChatsProps['bots']>(() => {
    if (connection === 'revoked') return;
    return {
      async editProfile(id, edit) {
        if (session.current !== 'open') throw new Error('This session has ended.');
        const version = editableBotVersion(mail.directContact(id));
        if (!version) throw new Error('This bot profile can’t be edited.');
        if (version !== edit.profileVersion) throw new Error(botProfileConflict);
        if (botWrites.current.has(id)) throw new Error('A change is already in progress.');
        botWrites.current.add(id);
        try {
          const confirmed = await editBotProfile(device, id, edit);
          if (session.current !== 'open') return;
          botRevision.current++;
          mail.saveBotProfile(device, id, edit, confirmed);
          setData(mail.snapshot());
        } catch (error) {
          if (rejected(error)) {
            if (error.status === 409) throw new Error(botProfileConflict);
            if ([403, 404].includes(error.status)) throw new Error('This bot profile can’t be edited.');
            throw new Error('Check the bot’s name, description and photo and try again.');
          }
          throw new Error('Couldn’t confirm the changes. Check your connection and try again.');
        } finally {
          botWrites.current.delete(id);
          if (session.current === 'open') wake.current();
        }
      },
      async block(id, blocked) {
        const person = mail.directContact(id);
        if (session.current !== 'open' || !person?.bot?.assigned || person.bot.status === 'removed') {
          throw new Error('Bot unavailable.');
        }
        if (botWrites.current.has(id)) throw new Error('A change is already in progress.');
        botWrites.current.add(id);
        try {
          const accessRevision = await blockBot(device, id, blocked);
          if (session.current !== 'open') return;
          botRevision.current++;
          mail.saveBotBlock(device, id, blocked, accessRevision);
          if (blocked) blockedBot.current(id);
          setData(mail.snapshot());
        } finally {
          botWrites.current.delete(id);
          if (session.current === 'open') wake.current();
        }
      },
      async setPosting(id, group, reviewed, enabled) {
        if (session.current !== 'open') throw new Error('This session has ended.');
        const target = mail.snapshot().contacts.find(p => p.id === group);
        const current = groupBotPosting(target, id, device.account.id);
        if (!current || current.grant !== reviewed.grant || current.destinationId !== reviewed.destinationId ||
            enabled !== (current.destinationId === null)) {
          throw new Error('The group permission changed. Review it again.');
        }
        if (botWrites.current.has(id)) throw new Error('A change is already in progress.');
        botWrites.current.add(id);
        try {
          // Never queue a permission change. After a lost response the
          // authoritative roster also tells us whether the change stuck.
          await setGroupBotPosting(device, id, group, current, enabled);
        } catch (error) {
          if (rejected(error)) {
            // Turning updates off never depends on another member being online.
            throw new Error(enabled && error.status === 409
              ? 'Review group access. Members’ and invitees’ nodes must be online and support updates.'
              : 'Check the current group permission and review this change again.');
          }
          throw new Error('Couldn’t confirm this change. Check your connection and review the permission again.');
        } finally {
          botWrites.current.delete(id);
          if (session.current === 'open') {
            wake.current();
            await refreshGroups.current().catch(() => {});
          }
        }
      },
      async setupGroupApp(reviewed) {
        if (session.current !== 'open') throw new GroupCreationError('This session has ended.');
        const { group, id } = reviewed;
        const target = mail.snapshot().contacts.find(p => p.id === group);
        const current = target && groupAppSetup(target, id, device.account.id);
        if (!current || current.grant !== reviewed.grant || current.groupApp !== reviewed.groupApp ||
            current.enabled !== reviewed.enabled || current.botAdditionRevision !== reviewed.botAdditionRevision) {
          throw new GroupCreationError('Group access changed. Review the app again.');
        }
        if (botWrites.current.has(id)) throw new GroupCreationError('A change is already in progress.');
        const naming = current.enabled && target?.group?.members.find(m => m.id === id)?.bot?.groupApp?.creation;
        if (naming ? typeof reviewed.initialName !== 'string' || initialNameError(reviewed.initialName) : reviewed.initialName !== undefined) {
          throw new GroupCreationError('Check the app name and review access again.');
        }
        const key = JSON.stringify([current, reviewed.initialName]);
        const requestId = botInvites.current.get(key) ?? randomUUID();
        botInvites.current.set(key, requestId);
        botWrites.current.add(id);
        try {
          await changeGroup(device, group, { action: 'setupGroupApp', id, requestId, grant: current.grant,
            botAdditionRevision: current.botAdditionRevision, groupApp: current.groupApp, enabled: current.enabled, initialName: reviewed.initialName });
          botInvites.current.delete(key);
          if (session.current === 'open') await refreshGroups.current().catch(() => {});
          if (current.enabled) visitGroupApp(group, id, current.grant);
        } catch (error) {
          const status = error instanceof NodeError ? error.status : undefined;
          if (rejected(error) || status === 412 || status === 428) botInvites.current.delete(key);
          if (session.current === 'open') void refreshGroups.current().catch(() => {});
          throw new GroupCreationError(status === 403 ? 'Only the group owner can manage this app.'
            : status === 409 ? 'Check the group’s tabs before setting up this app again.'
            : status === 412 ? 'Group access changed. Review the app again.'
            : status === 400 ? 'Update your node to manage this group app.'
            : 'Couldn’t confirm the app change. Check the group and your connection before trying again.');
        } finally {
          botWrites.current.delete(id);
          if (session.current === 'open') wake.current();
        }
      },
      async addToGroup(id, group, reviewed) {
        if (session.current !== 'open') throw new GroupCreationError('This session has ended.');
        const person = mail.directContact(id);
        const target = mail.snapshot().contacts.find(p => p.id === group);
        const accessRevision = data.contacts.find(p => p.id === id)?.bot?.accessRevision;
        const addition = target?.group?.botAdditionRevision;
        if (!accessRevision || person?.bot?.accessRevision !== accessRevision ||
            !target || !canAddBot(person, target, device.account.id) ||
            addition !== reviewed?.botAdditionRevision || (reviewed && !currentGroupBotChoice(person, reviewed.bot))) {
          throw new GroupCreationError('Check the contact and group. Access changed since your review.');
        }
        if (botWrites.current.has(id)) throw new GroupCreationError('A change is already in progress.');
        // Retry only on explicit confirmation of the same decision. A
        // different roster or posting choice needs a different receipt.
        const key = JSON.stringify([group, id, accessRevision, reviewed]);
        const requestId = botInvites.current.get(key) ?? randomUUID();
        botInvites.current.set(key, requestId);
        botWrites.current.add(id);
        try {
          await addGroupBot(device, id, group, requestId, accessRevision, reviewed);
          botInvites.current.delete(key);
          if (session.current === 'open') await refreshGroups.current().catch(() => {});
          if (reviewed?.bot.groupApp) visitGroupApp(group, id);
        } catch (error) {
          const status = error instanceof NodeError ? error.status : undefined;
          if (rejected(error) || status === 412 || status === 428) botInvites.current.delete(key);
          if (session.current === 'open' && status && [403, 409, 412, 428, 429].includes(status)) {
            // The contact and the roster sync independently of new messages.
            // Discard an older direct read and refresh both before re-review.
            botRevision.current++;
            void refreshGroups.current().catch(() => {});
          }
          throw new GroupCreationError(botInviteFailure(status, !!reviewed, !!editableBotVersion(person)));
        } finally {
          botWrites.current.delete(id);
          if (session.current === 'open') wake.current();
        }
      },
    };
  }, [device, connection, data.contacts, visitGroupApp]);

  const groups = useMemo<GroupActions | undefined>(() => {
    if (!canGroups || connection === 'revoked') return;
    async function commit<T>(write: () => Promise<T>) {
      if (session.current !== 'open') throw new Error('This session has ended.');
      try {
        const result = await write();
        // Make a new chat available before navigating. A failed refresh
        // must never invite a second creation after a successful write.
        await refreshGroups.current().catch(() => {});
        return result;
      } finally {
        if (session.current === 'open') wake.current();
      }
    }
    return {
      invitations: data.invitations,
      canCreateGroupPhoto,
      async create(members, title, photo, selection) {
        if (members.some(id => mail.directContact(id)?.bot)) throw new GroupCreationError('Review each bot or app before adding it.');
        const name = title?.trim();
        if (!members.length && !name) throw new Error('Name your group.');
        if (name && !validDisplayName(name)) throw new Error('Choose a shorter group name.');
        if (photo && !canCreateGroupPhoto) throw new Error('Update your node to create a group with a photo.');
        if (!selection) return commit(() => createGroup(device, members, name || undefined, photo));
        const { bots, requestId } = selection;
        if (!requestId || !bots.length || bots.length + members.length > 9 ||
            new Set([...members, ...bots.map(b => b.id)]).size !== members.length + bots.length ||
            bots.some(b => botWrites.current.has(b.id) || !currentGroupBotChoice(mail.directContact(b.id), b))) {
          throw new GroupCreationError('Check the selected members and review their access again.');
        }
        for (const { id } of bots) botWrites.current.add(id);
        try {
          const created = await commit(() => createGroup(device, members, name || undefined, photo, selection));
          const apps = bots.filter(b => b.groupApp);
          if (apps.length === 1) visitGroupApp(created.id, apps[0].id);
          return created;
        } catch (error) {
          if (rejected(error)) {
            throw new GroupCreationError(error.status === 409
              ? 'Check member access and make sure everyone’s node supports group bots.'
              : 'Check that your node is up to date and review access for each bot or app.');
          }
          throw new GroupCreationError('Couldn’t confirm creation. Check your chats or retry without changing the group.');
        } finally {
          for (const { id } of bots) botWrites.current.delete(id);
        }
      },
      respond: (group, accept) => commit(() => changeGroup(device, group, { action: 'respond', accept })),
      async useBotPhoto(group, id, botAdditionRevision, photoRevision) {
        const target = mail.snapshot().contacts.find(p => p.id === group);
        const room = target?.group;
        if (target?.deleted || !room || !room.members.some(p => p.id === device.account.id && !p.deleted && !p.bot) ||
            !botAdditionRevision || !photoRevision ||
            room.botAdditionRevision !== botAdditionRevision || room.photoRevision !== photoRevision ||
            !room.members.some(p => p.id === id && !p.deleted && p.bot?.canUseGroupPhoto === true)) {
          throw new GroupCreationError('The photo or group changed. Choose a current member’s photo.');
        }
        try {
          await commit(() => changeGroup(device, group, { action: 'useBotPhoto', id, botAdditionRevision, photoRevision }));
        } catch (error) {
          if (session.current === 'open') void refreshGroups.current().catch(() => {});
          throw new GroupCreationError(error instanceof NodeError && error.status === 403
            ? 'Only current group members can choose a photo.'
            : 'Couldn’t confirm the photo change. Check the current group photo before trying again.');
        }
      },
      setPhoto: (group, photo) => commit(() => changeGroup(device, group, { action: 'setPhoto', photo })),
      async rename(group, title) {
        const name = title.trim();
        if (!validDisplayName(name)) throw new Error('Enter a valid group name.');
        return commit(() => changeGroup(device, group, { action: 'rename', title: name }));
      },
      async add(group, members) {
        if (members.some(id => mail.directContact(id)?.bot)) throw new Error('Review each bot separately before adding it.');
        try {
          await commit(() => changeGroup(device, group, { action: 'add', members }));
        } catch (error) {
          if (error instanceof NodeError && error.status === 422) throw new GroupAttachmentError();
          throw error;
        }
      },
      remove: (group, member) => commit(() => changeGroup(device, group, { action: 'remove', member })),
      leave: group => commit(() => changeGroup(device, group, { action: 'leave' })),
    };
  }, [canGroups, canCreateGroupPhoto, connection, data.invitations, device, visitGroupApp]);

  const invitationControls = useMemo(() => ({
    listInvites: () => listInvites(device),
    async revokeInvite(id: string) {
      try {
        await revokeInvite(device, id);
      } finally {
        wake.current();
      }
    },
  }), [device]);

  const currentTransport = connection === 'online' && transport?.device === device ? transport : undefined;
  const path = conservePrefetch ? undefined : currentTransport?.path;
  const prioritizeMedia = useCallback((key: string, items: readonly Message[] = []) =>
    downloads.viewer.select(key, items, path, loadImage, downloads.spareCapacity,
      () => session.current === 'open' && AppState.currentState !== 'background'),
  [downloads, path, loadImage]);
  return {
    ...displayed, transfers, cancelUpload, groups, bots, connection, reconnect: retryConnection, retryingSend, prepareSend, send, sendPhotos, loadImage, readCachedPhoto, react, retry, discardFailed, endSession, typing, online, lastSeen, markRead, markReactionsSeen, setTyping,
    unreadByPeer: badges.unreadByPeer, botUI: visibleBotUI, groupAppVisit,
    calls: connection !== 'revoked' && calling?.device === device ? calling.actions : undefined,
    cameraQuality: connection !== 'revoked' && calling?.device === device && calling.actions.video ? cameraQuality : undefined,
    photoSources: connection === 'revoked' ? undefined : photoSources,
    arrivingUnread, ...(Platform.OS === 'macos' && { unreadPending }),
    checkingConnection: syncPhase === 'checking' && connection === 'online',
    nodePath: currentTransport?.path,
    ...(mobile && { conserveMobileData, setConserveMobileData, conservePrefetch }),
    refreshNodePath: waitForChanges ? refreshNodePath : undefined,
    relayed: syncPhase === 'current' && !!currentTransport?.warn,
    catchingUp: syncPhase === 'updating',
    typingMembers,
    sendShare(id, peer, text, media, file) {
      checkContact(peer);
      queueSend(() => mail.enqueueShare(device, id, peer, text, media, file));
    },
    adminSignIn: connection === 'online' && signIn?.device === device ? signIn.request : undefined,
    nodeVersion: connection === 'online' ? nodeVersion : undefined,
    webAdmin: connection === 'online' ? webAdmin(nodeRole) : undefined,
    nodeUpdates,
    setMutedUntil: data.mutedUntil && connection !== 'revoked' ? setMutedUntil : undefined,
    setPinned: connection === 'revoked' ? undefined : setPinned,
    setPinsAsRows: connection === 'revoked' ? undefined : setPinsAsRows,
    canSyncPinLayout,
    movePin: data.canReorderPins && connection !== 'revoked' ? movePin : undefined,
    setHideSenderByDefault: connection === 'revoked' ? undefined : setHideSenderByDefault,
    canSyncForwarding,
    // A cached subscription may have been revoked elsewhere since launch.
    news: canSyncNews && connection !== 'revoked' ? data.news : undefined,
    setNewsSubscribed: canSyncNews && connection !== 'revoked' ? setNewsSubscribed : undefined,
    readNews: canSyncNews && connection !== 'revoked' ? readNews : undefined,
    voiceTranscriptSharing: data.supportsVoiceTranscripts && connection !== 'revoked' ? data.voiceTranscriptSharing : undefined,
    setVoiceTranscriptSharing: data.supportsVoiceTranscripts && connection !== 'revoked' ? setVoiceTranscriptSharing : undefined,
    setPhotoQuality: connection === 'revoked' ? undefined : setPhotoQuality,
    setVideoQuality: connection === 'revoked' ? undefined : setVideoQuality,
    canSyncMediaQuality,
    saveComposerDraft: connection === 'revoked' ? undefined : saveComposerDraft,
    saveLargeFile: data.canSendLargeFiles && connection !== 'revoked' ? saveLargeFile : undefined,
    videoDurations: connection !== 'revoked' ? videoDurations : undefined,
    loadVideoPreview: connection !== 'revoked' ? loadVideoPreview : undefined,
    loadVideo: connection !== 'revoked' ? loadVideo : undefined,
    prioritizeMedia,
    loadAttachment, readCachedVoice, loadVoiceWaveform, sendAttachment: data.canSendAttachments && connection !== 'revoked' ? send : undefined,
    loadFilePreview: canPreviewFiles && connection !== 'revoked' ? loadFilePreview : undefined,
    editMessage: canEdit && connection !== 'revoked' ? editMessage : undefined,
    location: {
      beforeClose: onClosing,
      initial(peer, body, deadline) {
        checkContact(peer);
        return queueSend(() => mail.enqueue(device, peer, body, undefined, undefined, undefined, randomUUID(), deadline));
      },
      edit: (message, body) => saveEdit(message, body, undefined, true),
      cancel(draft) {
        if (mail.cancelLocationDraft(draft) && session.current === 'open') setData(mail.snapshot());
      },
    },
    forward: canForward && connection !== 'revoked' ? forward : undefined,
    deleteMessage: canDelete && connection !== 'revoked' ? deleteMessage : undefined,
    composerPreviews: connection !== 'revoked' ? composerPreviews : undefined,
    removeLinkPreview: data.canLinkPreview && connection !== 'revoked' ? removeLinkPreview : undefined,
    // Never ask for OS permission on a node without push. An existing
    // subscription must still be removable, even while the node is offline.
    incomingCalls: notifications?.incomingCalls,
    notifications: Platform.OS === 'android' && connection === 'online' && notifications && !canEnablePush
      ? { ...notifications, issue: 'node' }
      : Platform.OS === 'windows' || notifications?.enabled || (canEnablePush && connection === 'online') ? notifications : undefined,
    async updatePhoto(photo) {
      if (portrait.current.editing || session.current !== 'open') throw new Error('Photo unavailable.');
      portrait.current.editing = true;
      try {
        // Finish an in-flight signup write first. An explicit edit wins
        // even if the original write failed and its retry was scheduled.
        if (portrait.current.initial) await portrait.current.initial;
        if (session.current !== 'open') throw new Error('Account changed.');
        const pending = mail.pendingProfilePhoto(device);
        await setPhoto(device, photo);
        if (session.current !== 'open') return;
        if (pending) mail.finishProfilePhoto(device.account.id, pending.key, photo);
        wake.current();
      } finally {
        portrait.current.editing = false;
      }
    },
    async setBio(value) {
      if (session.current !== 'open') throw new Error('Sign in again to edit your bio.');
      mail.queueBio(device, value);
      setData(mail.snapshot());
      wake.current();
    },
    async updateName(value) {
      const name = value.trim();
      if (!validDisplayName(name)) throw new Error('Enter a valid display name.');
      if (session.current !== 'open') throw new Error('Sign in again to edit your name.');
      const state = rename.current;
      const upgrade = 'Update your node to 0.35.0 or later to edit your name.';
      if (state.supported === false) throw new Error(upgrade);
      if (state.saving) throw new Error('A name change is already in progress.');
      const revision = state.revision;
      state.saving = true;
      try {
        await setDisplayName(device, name);
        if (revision !== state.revision || session.current !== 'open') return;
        state.revision++;
        mail.saveName(device, name);
        setData(mail.snapshot());
      } catch (error) {
        if (error instanceof NodeError) {
          if (error.status === 409) throw new Error('That name is already in use on your node.');
          if (error.status === 400 || error.status === 404) {
            throw new Error(state.supported ? 'Enter a valid display name.' : upgrade);
          }
        }
        throw new Error('Couldn’t confirm your name change. Check your connection and try again.');
      } finally {
        state.saving = false;
        wake.current();
      }
    },
    people: canInviteGuest && connection !== 'revoked' ? {
      invite: () => invitePerson(device),
      cancel: invitation => cancelPersonInvite(device, invitation),
    } : undefined,
    requests: {
      ...requestState, ...contactControls,
      invite: () => inviteContact(device, data.account.name),
      inviteProtected: () => inviteProtected(device, data.account.name),
      ...invitationControls,
      async change(change) {
        try {
          await changeContact(device, change);
        } finally {
          wake.current();
        }
      },
    },
    setBusy,
  };
}
