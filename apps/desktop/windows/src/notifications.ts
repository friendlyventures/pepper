import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import pepper from '../../../../packages/brand/pepper.json' with { type: 'json' };
import { avatarSwatch } from '../../../mobile/avatarTint.ts';
import { avatarUri } from '../../../mobile/avatarUri.ts';
import { matchesMediaUri, mediaLabel, type ChatsProps, type Device, type Message, type NotificationControl, type NotificationMode, type Person } from '../../../mobile/model.ts';
import type { NotificationReply, ReplyHandler } from '../../../mobile/notificationReply';
import type { AddressBook, PushSnapshot, ReactionAlert } from '../../../mobile/pushInbox';
import { notificationContent, reconcile, reconcileReactions, reconcileRequests, reconcileSnapshot, type RequestBaseline, type Baseline } from '../../shared/incoming.ts';
import { notificationChoice, notificationPolicy } from './notificationChoice.ts';
import { authorizedUpdate, reconcileUpdates, resolveUpdate, type UpdateState } from '../../shared/botAlerts.ts';
export { reconcile, reconcileReactions };

type Preview = { title: string; body: string; icon: Uint8Array };
type Snapshot = {
  preference: NotificationMode;
  appOnly?: string[];
  mutedApps?: string[];
  mutedPeers?: string[];
  counts: Record<string, number>;
  reactions: Record<string, number>;
  badge?: Uint8Array;
  replaced: string[];
  retained: string[];
};
type Destination = string | { requestSession: string } | { updateSession: string; id: string };
type Bridge = {
  updates: (snapshot: {
    session: string; preference: NotificationMode; active: string[];
    arrivals: { id: string; title?: string; body?: string }[];
  } | null) => Promise<void>;
  requests: (snapshot: {
    session: string; preference: NotificationMode; active: string[];
    arrivals: { id: string; title?: string; body?: string }[];
  } | null) => Promise<void>;
  sync: (snapshot: Snapshot | null) => Promise<void>;
  show: (message: { peer: string; preview?: Preview; replySession?: string } &
    ({ count: number } | { reaction: number })) => Promise<void>;
  onOpen: (listener: (destination: Destination) => void) => () => void;
  onReply: (listener: (response: NotificationReply & { session: string }) => Promise<boolean>) => () => void;
};
const bridge = () => (window as unknown as { pepper: { notifications: Bridge } }).pepper.notifications;
// A new pairing mounts a new inbox, including when the account is the same.
// Only this inbox can act on its requests. No contact or group ID is routed.
export function useNotificationOpen(chat: ChatsProps, open: (peer?: string, botView?: string) => void) {
  const { account, connection, checkingConnection, catchingUp, requests, groups, notifications } = chat;
  const session = useMemo(() => crypto.randomUUID(), [account.id]);
  const previous = useRef<RequestBaseline | undefined>(undefined);
  const updates = useRef<UpdateState | undefined>(undefined);
  const preference = !notifications?.enabled ? 'off' : notifications.previews ? 'preview' : 'generic';
  const visit = useRef(0);
  const checked = useEffectEvent((id: string, attempt: number, expires: number) => {
    if (attempt !== visit.current || Date.now() >= expires || preference === 'off' ||
        updates.current?.preference !== preference || connection === 'revoked' || connection === 'offline') return;
    const current = resolveUpdate(chat, updates.current, id);
    if (current) open(current.peer, current.view);
  });
  const receive = useEffectEvent((destination: Destination) => {
    const attempt = ++visit.current;
    if (typeof destination === 'string') open(destination);
    else if ('updateSession' in destination) {
      if (destination.updateSession !== session || preference === 'off' || connection === 'revoked' ||
          updates.current?.preference !== preference) return;
      const target = resolveUpdate(chat, updates.current, destination.id);
      if (!target || !notifications?.verifyBotAlert) return;
      const expires = Date.now() + 15_000;
      void notifications.verifyBotAlert(target.peer, target.view, target.notice).then(active => {
        if (active) checked(destination.id, attempt, expires);
      }).catch(() => {});
    } else if (destination.requestSession === session && preference !== 'off' && connection !== 'revoked') open();
  });
  const demo = connection === 'demo';
  useEffect(() => {
    if (demo) return;
    previous.current = undefined;
    updates.current = undefined;
    const unsubscribe = bridge().onOpen(destination => receive(destination));
    return () => {
      visit.current++;
      unsubscribe();
      void bridge().requests(null);
      void bridge().updates(null);
    };
  }, [session, demo]);
  useEffect(() => {
    if (demo) return;
    if (connection === 'revoked' || preference === 'off' || updates.current?.preference !== preference) {
      updates.current = undefined;
      void bridge().updates(null);
    }
    if (connection !== 'online' || checkingConnection || catchingUp || preference === 'off') {
      // An offline mute can still retire a visible toast. Don't advance
      // other conversations' revisions until the next complete sync.
      const state = updates.current;
      if (state && state.live.some(item => chat.mutedUntil?.[item.peer])) {
        state.live = state.live.filter(item => !chat.mutedUntil?.[item.peer]);
        void bridge().updates({ session, preference, active: state.live.map(t => t.handle), arrivals: [] });
      }
      return;
    }
    const previous = updates.current;
    const { next, arrivals } = reconcileUpdates(chat, preference, previous, () => crypto.randomUUID());
    updates.current = next;
    if (arrivals.length || next.live.length !== (previous?.live.length ?? 0)) {
      void bridge().updates({ session, preference, active: next.live.map(t => t.handle), arrivals });
    }
  }, [session, demo, connection, checkingConnection, catchingUp, preference, chat.botUI, chat.contacts, chat.mutedUntil]);
  useEffect(() => {
    if (demo) return;
    if (previous.current && preference !== previous.current.preference) {
      previous.current = undefined;
      void bridge().requests(null);
    }
    if (connection !== 'online' || checkingConnection || catchingUp || !requests) return;
    const result = reconcileRequests(previous.current, preference, requests.incoming, groups?.invitations ?? []);
    if (!result) return;
    previous.current = result.next;
    if (preference !== 'off') {
      void bridge().requests({ session, preference, active: [...result.next.ids], arrivals: result.arrivals });
    }
  }, [session, demo, connection, checkingConnection, catchingUp, preference, requests?.incoming, groups?.invitations]);
}

const key = 'pepper:notifications-changed';
function listen(listener: () => void) {
  window.addEventListener(key, listener);
  return () => window.removeEventListener(key, listener);
}

// Electron's Windows nativeImage expects premultiplied BGRA pixels.
function circle(size: number, draw: (ctx: CanvasRenderingContext2D) => void, photo?: HTMLImageElement) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  // Windows has one toast icon slot. Keep the sender as an inset and
  // send only the same fixed-size bitmap to the main process.
  if (photo) {
    const { naturalWidth: w, naturalHeight: h } = photo;
    const side = Math.min(w, h);
    ctx.roundRect(0, 0, 96, 96, 14);
    ctx.clip();
    ctx.drawImage(photo, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 96, 96);
    ctx.beginPath();
    ctx.arc(74, 74, 21, 0, 2 * Math.PI);
    ctx.fillStyle = 'white';
    ctx.fill();
    ctx.beginPath();
    ctx.translate(55, 55);
    ctx.scale(38 / 96, 38 / 96);
  }
  ctx.arc(size / 2, size / 2, size / 2, 0, 2 * Math.PI);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  draw(ctx);
  const pixels = ctx.getImageData(0, 0, size, size).data;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3] / 255;
    const r = pixels[i];
    pixels[i] = pixels[i + 2] * a;
    pixels[i + 1] *= a;
    pixels[i + 2] = r * a;
  }
  return new Uint8Array(pixels.buffer);
}

function badge(count: number) {
  return circle(32, ctx => {
    ctx.fillStyle = pepper.cayenne.primary;
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = pepper.cayenne.onPrimary;
    ctx.font = 'bold 21px "Segoe UI", sans-serif';
    ctx.fillText(count > 99 ? '99+' : String(count), 16, 16, 26);
  });
}

// A toast outlives the app's theme. Match the Apple and Android monograms.
async function portrait(person: Person, photo?: HTMLImageElement) {
  if (person.photo && person.photo.length <= 24576) {
    const image = new Image();
    image.src = avatarUri(person.photo);
    try {
      await image.decode();
      return circle(96, ctx => ctx.drawImage(image, 0, 0, 96, 96), photo);
    } catch { /* Use the monogram for unsupported photos. */ }
  }
  const swatch = pepper.cayenne[avatarSwatch(person.id)];
  const words = person.name.trim().split(/\s+/);
  const segments = new Intl.Segmenter();
  const initial = (word: string) => segments.segment(word).containing(0)?.segment ?? '';
  const initials = initial(words[0]) + (words.length > 1 ? initial(words.at(-1)!) : '');
  return circle(96, ctx => {
    ctx.fillStyle = swatch;
    ctx.fillRect(0, 0, 96, 96);
    ctx.fillStyle = pepper.cayenne.text;
    ctx.font = '600 37px "Segoe UI", sans-serif';
    ctx.fillText(initials.toUpperCase() || '?', 48, 48, 76);
  }, photo);
}

// usePush runs inside useMailbox. Bind the returned session loader before
// its passive effects so the toast and transcript share one cache and queue.
const readers = new WeakMap<Device, NonNullable<ChatsProps['loadImage']>>();
export function useNotificationPhotos(device: Device, read: ChatsProps['loadImage']) {
  useLayoutEffect(() => {
    if (!read) return;
    readers.set(device, read);
    return () => { readers.delete(device); };
  }, [device, read]);
}

let loading = 0;
export async function notificationPhoto(message: Message, read: ChatsProps['loadImage'], active: () => boolean) {
  const { image } = message;
  // Ordinary stills without a declared size are capped at 384 KiB by
  // mediaInfo. Don't fetch extended originals, motion or video for a toast.
  if (!read || !image || image.kind || image.motionSize || image.hdrSize || message.attachment ||
      message.notificationPreview || message.status !== 'received' || (image.size ?? 0) > 384 * 1024 ||
      image.width > 1600 || image.height > 1600 || loading >= 2 || !active()) return;
  let expired = false;
  const live = () => !expired && active();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(resolve => { timer = setTimeout(resolve, 850); });
  loading++;
  const load = async () => {
    const uri = await read(message, live);
    if (!live() || uri.length > 512 * 1024 + 'data:image/jpeg;base64,'.length || !matchesMediaUri(image, uri)) return;
    const photo = new Image();
    photo.src = uri;
    await photo.decode();
    if (live() && photo.naturalWidth && photo.naturalHeight) return photo;
  };
  try {
    return await Promise.race([timeout, load().finally(() => { loading--; })]);
  } catch {
    // A slow or unavailable photo must never suppress the alert.
    return;
  } finally {
    expired = true;
    clearTimeout(timer);
  }
}

async function preview(book: AddressBook, peer: string, reaction: ReactionAlert | undefined, source: Message | undefined,
  read: ChatsProps['loadImage'], active: () => boolean): Promise<Preview | undefined> {
  const content = notificationContent(book, peer, mediaLabel, reaction, source);
  if (!content) return;
  const photo = source && !reaction ? await notificationPhoto(source, read, active) : undefined;
  if (active()) return { title: content.title, body: content.body, icon: await portrait(content.sender, photo) };
}

const pending = new Map<string | number, symbol>();
export function revokePush() {
  pending.clear();
  return bridge().sync(null);
}

// Windows receives incoming messages directly over the live desktop session.
// Use the node's per-chat unread snapshot, since a read elsewhere doesn't
// advance the message cursor or change the local message's 'received' status.
export function usePush(device: Device, _busy: ChatsProps['setBusy'], _supported: boolean, total?: number,
  snapshot?: PushSnapshot, book?: AddressBook, counts?: Record<string, number>, reply?: ReplyHandler): NotificationControl {
  const choice = useMemo(() => notificationChoice(device.account.id), [device.account.id]);
  const { mode, offer } = notificationPolicy(useSyncExternalStore(listen, choice.read));
  function change(value: NotificationMode | 'later') {
    choice.save(value);
    window.dispatchEvent(new Event(key));
  }
  const previous = useRef<Baseline | null>(null);
  const inbox = snapshot?.device === device ? snapshot : undefined;
  const appOnly = book?.appOnly;
  const mutedApps = book?.mutedApps;
  const mutedUntil = book?.mutedUntil;
  const currentBook = useEffectEvent(() => book);
  // A live toast belongs to one pairing. Never send device credentials to
  // the toast process or let a delayed IPC delivery cross a login boundary.
  const session = useMemo(() => crypto.randomUUID(), [device.account.id, device.url, device.token]);
  const answer = useEffectEvent(async ({ session: source, ...response }: NotificationReply & { session: string }) => {
    if (currentBook()?.appOnly?.includes(response.peer) || source !== session || choice.read() !== 'preview' || !reply) return false;
    return reply(response);
  });
  useEffect(() => bridge().onReply(response => answer(response)), []);
  useEffect(() => () => {
    previous.current = null;
    void revokePush();
  }, [session]);
  useEffect(() => {
    const data = currentBook();
    const mutedPeers = Object.keys(mutedUntil ?? {});
    const hidden = new Set([...(appOnly ?? []), ...mutedPeers]);
    if (total === undefined || !counts || data?.account.id !== device.account.id ||
        Object.entries(counts).reduce((sum, [peer, n]) => hidden.has(peer) ? sum : sum + n, 0) !== total) return;
    const before = previous.current;
    const { latest, unreadIds, retained, replaced, arrivals, reports } = reconcileSnapshot(before, counts, data.messages, inbox);
    const { lastReaction, reactions, arrivals: reacted } = reconcileReactions(before, inbox?.reactionAlerts, data.account.id);
    const unreadRevision = inbox?.unreadRevision ?? (before?.counts === counts ? before.unreadRevision : undefined);
    previous.current = { counts, preference: mode, latest, unreadIds, lastReaction, reactions, unreadRevision };
    void bridge().sync({ counts, appOnly, mutedApps, mutedPeers, preference: mode, badge: total ? badge(total) : undefined, replaced, retained, reactions });
    const muted = new Set([...mutedPeers, ...(mutedApps ?? [])]);
    for (const key of pending.keys()) {
      if (before?.preference !== mode) pending.delete(key);
      else if (typeof key === 'number') {
        if (!Object.entries(reactions).some(([peer, entry]) => entry === key && !muted.has(peer))) pending.delete(key);
      } else if (muted.has(key) || inbox?.quietPeers?.includes(key) || replaced.includes(key) ||
          (before.counts[key] !== counts[key] && !retained.includes(key))) pending.delete(key);
    }
    // First sync establishes a baseline. Older unread messages count toward
    // the badge but shouldn't generate a burst of alerts on launch.
    if (!before || before.preference !== mode || mode === 'off') return;
    const notify = (peer: string, reaction?: ReactionAlert) => {
      const key = reaction?.entry ?? peer;
      const token = Symbol();
      pending.set(key, token);
      const active = () => pending.get(key) === token && mode === choice.read() && !currentBook()?.mutedUntil?.[peer];
      const current = latest.get(peer);
      // Group and direct messages from the same sender can reuse an ID.
      const source = mode === 'preview' && !reaction ? reports.get(peer) ?? (current && data.messages.find(m =>
        m.sender === current.sender && m.id === current.id && m.status === 'received' &&
        m.recipient === (peer === current.sender ? data.account.id : peer))) : undefined;
      // A delayed message can sort outside the summary. Fall back to a
      // generic alert rather than previewing a different, already read row.
      const first = unreadIds[peer]?.[0];
      const content = mode === 'preview' && (reaction || !first || source?.id === first)
        ? preview(data, peer, reaction, source, readers.get(device), active).catch(() => undefined)
        : Promise.resolve(undefined);
      void content.then(result => {
        if (!active() || !previous.current) return;
        pending.delete(key);
        // A read on another device may have changed the count while this
        // exact alert was waiting on its photo.
        const identity = reaction ? { reaction: reaction.entry } : { count: previous.current.counts[peer] };
        return bridge().show({ peer, ...identity, preview: result, replySession: result && reply && !currentBook()?.appOnly?.includes(peer) ? session : undefined });
      });
    };
    for (const peer of arrivals.filter(id => !muted.has(id)).slice(-16)) notify(peer);
    for (const reaction of reacted) if (!muted.has(reaction.peer)) notify(reaction.peer, reaction);
  }, [session, total, counts, appOnly, mutedApps, mutedUntil, mode, inbox]);
  async function verifyBotAlert(peer: string, id: string, notice?: { id: string; revision: number }) {
    const { requestBotUI } = await import('../../../mobile/nodeApi.ts');
    return authorizedUpdate(await requestBotUI(device, { action: 'sync', peer }), id, notice);
  }
  return { enabled: mode !== 'off', previews: mode === 'preview', supported: true, busy: false, verifyBotAlert,
    change, offer, dismiss: () => change('later') };
}
