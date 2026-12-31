import { requireOptionalNativeModule } from 'expo';
import { ringEnrollment, supportsRinging, type Registration, type RingEngine, type RingRecord } from './ringEnrollment';
import * as Crypto from 'expo-crypto';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { showAlert } from './showAlert';

import * as provider from './pushProvider';
import { restoreForReply, snapshot as mailboxSnapshot } from './mailbox';
import { sendNotificationReply, type NativeReply, type ReplyHandler } from './notificationReply';
import type { ChatsProps, Device, NotificationControl, NotificationMode } from './model';
import { disablePush, registerRing, NodeError, pushTicket, resolveBotAlert, setPushBadge, subscribePush } from './nodeApi';
import { readInbox, readPendingMessages, sameAvatars, selectAvatars, type AddressBook, type Inbox, type PendingPush, type PushSnapshot } from './pushInbox';
import { deferAutomaticUpdate } from './updateLifecycle';

const gateway = 'https://push.peppermessenger.com/v1/';
const android = Platform.OS === 'android';
const mac = String(Platform.OS) === 'macos';
const key = 'pepper.push.' + Platform.OS;
// This choice survives logout on this installation. A delivery route, its
// credentials and the key used to decrypt previews must never survive it.
const choiceKey = (device: Device) => 'pepper.preview.' + device.account.id;
function remember(device: Device, mode: NotificationMode | 'later') {
  SecureStore.setItem(choiceKey(device), mode, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}
function choice(device: Device) {
  const value = SecureStore.getItem(choiceKey(device));
  // Older builds stored '1' for every answer, including Off and Not now.
  return value === 'preview' || value === 'generic' || value === 'off' || value === 'later' ? value : undefined;
}
const routeFor = (token: string) => hash((android ? 'android:' : 'ios:') + token);
const hash = (value: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value);
const valid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

type Subscription = {
  route: string;
  management: string;
  pairing: string;
  renewed: number;
  trigger?: string;
  previews?: boolean;
  badge?: boolean;
  scope?: string;
  clearPending?: boolean;
  disabling?: boolean;
};

function read(): Subscription | null {
  return JSON.parse(SecureStore.getItem(key) ?? 'null');
}

function save(subscription: Subscription) {
  SecureStore.setItem(key, JSON.stringify(subscription), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

// Serialize token rotation, opt-out and account changes across screen remounts.
// User actions handle errors inside their task. Background reconciliation
// is best effort and must not reject or poison the next queued task.
let chain = Promise.resolve();
// Invalidate repair work immediately, even if the opt-out itself is queued.
let revision = 0;
function run(task: () => Promise<void>) {
  const next = chain.then(task);
  chain = next.catch(() => {});
  return next;
}

async function post(path: string, credential: string, body: object) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(gateway + path, {
      method: 'POST', signal: controller.signal, redirect: 'error',
      headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok && response.status !== 410) throw new Error('Push service unavailable');
    return response;
  } finally {
    clearTimeout(timer);
  }
}

async function deadline<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Notification setup timed out')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function randomKey() {
  return Array.from(await Crypto.getRandomBytesAsync(32), b => b.toString(16).padStart(2, '0')).join('');
}

const native = mac ? undefined : requireOptionalNativeModule<Partial<RingEngine>>('PepperIroh') ?? undefined;
const system = supportsRinging(native, !android) ? native : undefined;
const ringKey = 'pepper.ring.v1.' + Platform.OS;
function ringRecord(): RingRecord | undefined {
  const stored = SecureStore.getItem(ringKey);
  return stored ? JSON.parse(stored) : undefined;
}
const ringing = system && ringEnrollment({
  engine: system, apple: !android, randomKey, post, read: ringRecord, subscription: read,
  write: record => SecureStore.setItem(ringKey, JSON.stringify(record ?? null), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  }),
});

// A preference may survive signing out of this account. A route, secret or
// permission to enroll must never transfer to a different pairing.
const ringChoice = (device: Device) => 'pepper.ring.choice.' + device.account.id;
function ringPreference(device: Device, pairing?: string) {
  const choice = SecureStore.getItem(ringChoice(device));
  if (choice) return choice !== 'off';
  // Older clients left an empty string after disabling and an ungranted
  // record while cleanup was outstanding. Never turn either back on.
  const prior = SecureStore.getItem(ringKey);
  if (prior === '') return false;
  const stored = ringRecord();
  return !stored || stored.pairing !== pairing || !!stored.grant;
}

function rememberRinging(device: Device, wanted: boolean) {
  SecureStore.setItem(ringChoice(device), wanted ? 'on' : 'off', {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

const retryKey = (device: Device) => 'pepper.ring.retry.' + device.account.id;
function deferRepair(device: Device, ms: number) {
  SecureStore.setItem(retryKey(device), String(Date.now() + ms), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

// Keep platform errors and identifiers out of Settings.
const wakeDetails = new Map<string, string>([
  ['posted', 'Android posted the last call alert.'],
  ['answered', 'The last call alert was answered.'],
  ['expired', 'The last alert arrived after the call expired.'],
  ['busy', 'Another call was already in progress.'],
  ['received', 'The last alert reached this phone.'],
  ['resolving', 'The last alert reached this phone.'],
  ['unavailable', 'Android couldn’t show the last call alert.'],
  ['failed', 'Pepper couldn’t confirm the last call in time.'],
  ['stopped', 'The last call stopped ringing.'],
]);

function useIncomingCalls(device: Device, available: boolean, messages: boolean, inCall: boolean) {
  const [wanted, setWanted] = useState(() => !!ringing && ringPreference(device));
  const [enabled, setEnabled] = useState(() => !!(ringing && wanted && SecureStore.getItem(ringChoice(device)) &&
    ringRecord()?.grant && !read()?.disabling && ringRecord()?.pairing === read()?.pairing));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const [installed, setInstalled] = useState(() => ringRecord()?.installedAt);
  const [check, setCheck] = useState(0);
  const [diagnostic, setDiagnostic] = useState<{ device: Device; text?: string }>();
  useEffect(() => {
    if (!android || !system || !enabled || !available) return;
    let live = true;
    const readStatus = async () => {
      const pairing = await hash(device.token);
      const status = JSON.parse(await system.ringStatus());
      if (!live || status?.pairing !== pairing || ringRecord()?.pairing !== pairing) return;
      const text = status.available === false ? 'Check microphone and call notification permissions in Android settings.'
        : wakeDetails.get(status.lastWake);
      setDiagnostic({ device, text });
    };
    void readStatus().catch(() => {});
    return () => { live = false; };
  }, [available, device, check, enabled, installed]);
  const update = useCallback((action: 'enable' | 'disable' | 'refresh') => {
    if (!ringing || (action === 'enable' && active.current)) return;
    if (action === 'refresh' && (active.current || !ringRecord())) return;
    const start = revision;
    const current = () => start === revision && AppState.currentState === 'active';
    const local = action === 'disable' ? ringing.clearLocal() : undefined;
    void local?.catch(() => {});
    if (action !== 'refresh') {
      active.current = true;
      setBusy(true);
    }
    void run(async () => {
      let pairing: string | undefined;
      try {
        await local;
        pairing = await hash(device.token);
        const account = {
          url: device.url, pairing, current,
          register: (command: Registration) => registerRing(device, command),
        };
        // A queued refresh can outlive a sign-out and a subsequent pairing.
        if (action === 'refresh' && ringRecord()?.pairing !== account.pairing) return;
        if (action === 'disable') await ringing.remove(account);
        else if (current()) {
          const prior = ringRecord();
          if (action === 'enable' && prior && (!prior.grant || prior.pairing !== account.pairing ||
              prior.route !== read()?.route || prior.grant.expires <= Date.now())) await ringing.remove(account);
          if (current() && ringPreference(device, pairing)) await ringing.sync(account, action === 'enable');
          else if (current() && ringRecord()) await ringing.remove(account);
        }
        setError(undefined);
      } catch {
        if (action === 'enable' && current()) deferRepair(device, 120_000);
        setError(action === 'enable' ? 'Couldn’t enable calls. Check permissions and keep Pepper open during setup.'
          : 'Couldn’t confirm the change with your node. Pepper will retry when you reconnect.');
      } finally {
        if (action !== 'refresh') {
          active.current = false;
          setBusy(false);
        }
        if (current()) {
          const stored = ringRecord();
          setEnabled(!!stored?.grant && stored.pairing === pairing);
          setInstalled(stored && stored.pairing === pairing ? stored.installedAt : undefined);
        }
      }
    });
  }, [device]);
  const refresh = useCallback(() => {
    if (!ringing || AppState.currentState !== 'active') return;
    if (!ringRecord()?.grant) setEnabled(false);
    setCheck(value => value + 1);
    update('refresh');
  }, [update]);
  useEffect(() => {
    if (!system) return;
    const listener = system.addListener('onRingChange', event => {
      if (event.tokenChanged) update('disable');
    });
    return () => listener.remove();
  }, [update]);
  useEffect(() => {
    if (!available || !ringing) return;
    const previous = ringRecord();
    // Both stored records can belong to an earlier login after offline
    // logout. Only this device's token identifies the current pairing.
    if (previous && !SecureStore.getItem(ringChoice(device))) {
      const start = revision;
      void run(async () => {
        if (previous.pairing !== await hash(device.token) || start !== revision ||
            SecureStore.getItem(ringChoice(device))) return;
        const keep = !!previous.grant;
        rememberRinging(device, keep);
        setWanted(keep);
      });
    }
    // Attribute the old anonymous removal marker once, before a new
    // account can inherit it. No new choice creates this marker.
    if (SecureStore.getItem(ringKey) === '' && !wanted) {
      rememberRinging(device, false);
      SecureStore.setItem(ringKey, 'null', { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    }
    const task = setTimeout(refresh, 0);
    return () => clearTimeout(task);
  }, [available, refresh, device, wanted]);
  // A call can be the first time the user grants microphone access. Recheck
  // on return, after a call, and on message route changes. No prompt or timer.
  // A failed install backs off across remounts. A manual retry stays immediate.
  useEffect(() => {
    if (!ringing || !available || !messages || !wanted || enabled || busy || inCall) return;
    const permitted = () => {
      const saved = SecureStore.getItem(ringChoice(device));
      const prior = SecureStore.getItem(ringKey);
      return (saved === 'on' || (!saved && prior == null)) && !ringRecord() &&
        prior !== '' && !(Number(SecureStore.getItem(retryKey(device))) > Date.now());
    };
    if (!permitted()) return;
    const mic = requireOptionalNativeModule<{
      getMicrophonePermissionsAsync(): Promise<{ granted: boolean }>;
    }>('ExpoCamera');
    if (!mic?.getMicrophonePermissionsAsync) return;
    const start = revision;
    let live = true;
    void run(async () => {
      const pairing = await hash(device.token);
      const eligible = () => {
        const push = read();
        return live && !active.current && start === revision && AppState.currentState === 'active' &&
          push?.pairing === pairing && !push.disabling && permitted() && choice(device) !== 'off';
      };
      if (!eligible() || !(await provider.permissions(false)).granted ||
          !(await mic.getMicrophonePermissionsAsync()).granted || !eligible()) return;
      rememberRinging(device, true);
      deferRepair(device, 120_000);
      update('enable');
    });
    return () => { live = false; };
  }, [available, messages, wanted, enabled, busy, device, update, inCall, check]);
  const control = ringing && (available || enabled || error) ? {
    diagnostic: enabled && available && diagnostic?.device === device ? diagnostic.text : undefined,
    wanted, enabled, ready: available && messages, busy, error, change(next: boolean) {
      if (busy || active.current || (next && !available)) return;
      rememberRinging(device, next);
      setWanted(next);
      if (!next) {
        setEnabled(false);
        if (ringRecord()) update('disable');
        else setError(undefined);
      } else if (messages) update('enable');
    },
  } : undefined;
  function missing(requestedAt: number) {
    // An in-flight page from before registration cannot revoke a fresh grant.
    if (!enabled || active.current || AppState.currentState !== 'active') return;
    const prior = ringRecord();
    if (prior?.grant && (prior.installedAt ?? 0) < requestedAt) update('disable');
  }
  function afterMessages(pairing: string) {
    if (!available || !wanted || !ringing || !ringPreference(device, pairing) || active.current) return;
    rememberRinging(device, true);
    update('enable');
  }
  return { control, refresh, missing, afterMessages, installed };
}

// Never put identity in the wake payload. The local phone resolves the
// authenticated caller only after its scoped invitation has been verified.
function callerDirectory(contacts: AddressBook['contacts'], self: string, scope?: string) {
  const encoder = new TextEncoder();
  const entries: string[] = [];
  const seen = new Set<string>();
  let size = 2;
  for (const contact of contacts) {
    const { id: peer, name } = contact;
    if (peer === self || !valid(peer) || seen.has(peer) || contact.deleted || contact.saved ||
        contact.bot || contact.group || !name?.trim() || encoder.encode(name).length > 256) continue;
    const entry = JSON.stringify({ peer, name, scope: android && scope && /^[a-f0-9]{32}$/.test(scope) ? scope : undefined });
    size += encoder.encode(entry).length + 1;
    if (size > 1024 * 1024) break;
    seen.add(peer);
    entries.push(entry);
    if (entries.length === 4096) break;
  }
  return '[' + entries.join(',') + ']';
}

async function clearPrivateState(reset: boolean) {
  const registered = ringRecord();
  if (registered?.grant && system?.ringDirectory) {
    // Erase names before attempting a remote preview downgrade, even offline.
    try {
      if (!await system.ringDirectory(registered.pairing, '[]')) await ringing?.clearLocal();
    } catch { await ringing?.clearLocal(); }
  }
  await provider.setKey(null);
  if (provider.supportsInbox) {
    await provider.setAvatars('{}');
    if (reset) await provider.reconcileInbox('{}');
  }
}

// Only an authenticated registration response may bind a new scope. A late
// sync from before a route change cannot take over the new registration.
async function pinInbox(value?: Inbox) {
  const inbox = readInbox(value);
  if (!inbox) throw new Error('Missing notification scope');
  await provider.reconcileInbox(JSON.stringify(inbox));
  return inbox.scope;
}

// Clear locally before contacting the node. An offline or stale node can
// only produce a generic alert once the device has discarded its key.
async function configure(device: Device, subscription: Subscription, previews: boolean, inbox: boolean, current = () => true) {
  const { route, trigger } = subscription;
  if (!previews) {
    await clearPrivateState(false);
    save({ ...subscription, previews: false, clearPending: true });
  }
  if (!trigger) throw new Error();
  const previewKey = previews ? await randomKey() : undefined;
  if (!current()) throw new Error('Push setup cancelled');
  // When repairing a confirmed missing route for an existing preview
  // subscription, the old key has no sender. Install the replacement first:
  // if the subscribe reply is lost, a later badge check can recover the
  // scope but never the key. New opt-ins still wait for acceptance.
  if (previewKey && subscription.previews) {
    await provider.setKey(previewKey);
    if (!current()) throw new Error('Push setup cancelled');
  }
  const result = await subscribePush(device, route, trigger, previewKey, subscription.badge, inbox || undefined);
  // Once accepted, finish installing the matching key even if we lost
  // focus mid-request. A queued opt-out will then remove it locally.
  if (!result.ok) throw new Error('Push setup cancelled');
  if (previewKey && !subscription.previews) await provider.setKey(previewKey);
  const scope = inbox ? await pinInbox(result.inbox) : subscription.scope;
  save({ ...subscription, scope, previews, clearPending: false });
}

async function enroll(device: Device, token: string, pairing: string, previews: boolean, inbox: boolean, badge?: boolean, current = () => true) {
  const proof = await randomKey();
  const { expires, signature } = await pushTicket(device, await hash((android ? 'android:' : '') + token + ':' + proof));
  if (!valid(signature) || !Number.isSafeInteger(expires) || AppState.currentState !== 'active' || !current()) throw new Error();

  let receive: (value: string) => void;
  const challenge = new Promise<string>(resolve => { receive = resolve; });
  const listener = provider.onChallenge(value => {
    if (valid(value)) receive(value);
  });
  try {
    const started = android
      ? await post('challenge-android', proof, { fid: token, expires, signature })
      : await post('challenge', proof, { token, expires, signature });
    const { route } = await started.json();
    if (route !== await routeFor(token)) throw new Error();
    const code = await deadline(challenge, 20_000);
    if (!current()) return;
    const response = await post('confirm', proof, { route, challenge: code });
    const { management, trigger } = await response.json();
    if (!valid(management) || !valid(trigger)) throw new Error();
    try {
      await configure(device, { route, management, trigger, pairing, badge, renewed: Date.now() }, previews, inbox, current);
    } catch (error) {
      await clearPrivateState(true).catch(() => {});
      await post('revoke', management, { route }).catch(() => {});
      await SecureStore.deleteItemAsync(key);
      throw error;
    }
  } finally {
    listener.remove();
  }
}

async function stopLocal(subscription: Subscription | null) {
  // Keep a tombstone to retry revocation if the gateway is unavailable.
  if (subscription) save({ ...subscription, disabling: true });
  await ringing?.clearLocal();
  await Promise.all([provider.setBadge(0).catch(() => {}), clearPrivateState(true)]);
}

async function stopRemote(subscription: Subscription) {
  await deadline(provider.unregister(), 5000).catch(() => {});
  await post('revoke', subscription.management, { route: subscription.route });
  await SecureStore.deleteItemAsync(key);
}

async function stop(subscription: Subscription) {
  await stopLocal(subscription);
  await stopRemote(subscription);
}

export function revokePush() {
  revision++;
  const cleared = ringing?.clearLocal();
  // Sign-out waits for the local erase, never for a gateway round trip.
  const local = run(async () => {
    const subscription = read();
    if (subscription || provider.configured) await stopLocal(subscription);
  });
  void run(async () => {
    await local;
    const subscription = read();
    if (subscription?.disabling) await stopRemote(subscription);
  });
  return Promise.all([local, cleared]).then(() => {});
}

async function reconcile(device: Device, { requested, rotated, hasCounts, onPermission, inbox, restore, current = () => true }: {
  requested?: boolean; rotated?: string; hasCounts?: boolean; onPermission: (granted: boolean) => void; inbox: boolean;
  restore?: boolean; current?: () => boolean;
}) {
  const manual = requested !== undefined;
  const pairing = await hash(device.token);
  if (!current()) return;
  let existing = read();
  const mode = choice(device);
  if (existing && (existing.disabling || existing.pairing !== pairing)) {
    await stop(existing);
    existing = null;
  }
  if (!manual && existing && mode === 'off') return stop(existing);
  if (requested === false && (existing || mode === 'preview')) {
    // Respect a downgrade even if its network request fails offline.
    remember(device, 'generic');
  } else if (existing && !mode) {
    // An active subscription matching this session is evidence of the
    // previous choice. Never infer consent from another pairing or OS access.
    remember(device, existing.previews && !existing.clearPending ? 'preview' : 'generic');
  }
  const restoring = restore && !existing && (mode === 'preview' || mode === 'generic');
  if (!existing && !manual && !restoring) {
    if (provider.supportsInbox) await clearPrivateState(true);
    // A new Android install has no channel or permission yet. Only clear
    // a previous denial here, never mistake a fresh install for a block.
    if (android && (await provider.permissions(false)).granted) onPermission(true);
    return;
  }
  const upgrade = !android && hasCounts && existing?.badge === undefined;
  const permissions = await provider.permissions(!!(manual && (!existing || upgrade)));
  if (!current()) return;
  onPermission(permissions.granted);
  if (!permissions.granted) {
    if (existing) {
      void disablePush(device).catch(() => {});
      await stop(existing);
    }
    if (manual) showAlert('Notifications are off', 'Allow notifications for Pepper in device settings.', [
      { text: 'Cancel' }, { text: 'Settings', onPress: () => void Linking.openSettings() },
    ]);
    return;
  }
  const badge = restoring || hasCounts || existing?.badge !== undefined ? permissions.badge : undefined;
  const previews = requested ?? (restoring ? mode === 'preview' : mode !== 'generic' && !!existing?.previews);
  if (existing && (existing.clearPending || (existing.previews && !previews))) {
    await configure(device, existing, false, inbox);
    existing = read();
  }
  // Revoking a previous pairing also unregisters the token. Get a current
  // one when restoring instead of trusting a rotation event queued earlier.
  const token = (!restoring && rotated) || await deadline(provider.register(), 20_000);
  if (!current()) return;
  if (typeof token !== 'string') throw new Error();
  if (existing) {
    if (existing.route === await routeFor(token)) {
      if (previews && !existing.previews) {
        // TestFlight 50 didn't retain a trigger. Prove possession again once.
        if (!existing.trigger) return enroll(device, token, pairing, true, inbox, badge);
        return configure(device, { ...existing, badge }, true, inbox);
      }
      if (Date.now() - existing.renewed < 86400_000) return;
      const result = await post('renew', existing.management, { route: existing.route });
      if (result.ok) {
        save({ ...existing, renewed: Date.now() });
        return;
      }
    } else {
      await post('revoke', existing.management, { route: existing.route });
    }
    await ringing?.clearLocal();
    await clearPrivateState(true);
    await SecureStore.deleteItemAsync(key);
  }
  await enroll(device, token, pairing, previews, inbox, badge, current);
}

// On nodes with unread counts, updating the badge preference also confirms
// the authenticated device has a route. Only a missing route returns 400.
async function checkRoute(device: Device, live: () => boolean, inbox: boolean) {
  const subscription = read();
  if (!subscription || subscription.disabling || subscription.clearPending ||
      subscription.pairing !== await hash(device.token)) return;
  const { granted, badge } = await provider.permissions(false);
  // A Mac can lose its node route while the window is in the background.
  // Reuse only an existing, opted-in route with unchanged preferences.
  const passive = mac && inbox && !!subscription.scope && !!subscription.trigger &&
    subscription.badge === badge && choice(device) === (subscription.previews ? 'preview' : 'generic');
  const foreground = () => live() && AppState.currentState === 'active';
  const current = () => foreground() || (passive && live());
  if (!granted || !current()) return;
  let result;
  try {
    // Give the native request its 12s deadline plus the usual bridge
    // grace period. A dropped callback must not hold opt-out in the queue.
    result = await deadline(setPushBadge(device, badge, inbox || undefined), 17_000);
    if (!result?.ok) return;
  } catch (error) {
    if (!current()) return;
    // A timeout is not evidence of a missing subscription. Retry the
    // authenticated check, never the subscription itself.
    if (!(error instanceof NodeError) || error.status >= 500 || [0, 408, 429].includes(error.status)) throw error;
    if (error.status !== 400) return;
  }
  if (result) {
    if (!current()) return;
    const scope = inbox ? await pinInbox(result.inbox) : subscription.scope;
    // Let the existing iOS permission upgrade still request badges once.
    const preference = android || subscription.badge !== undefined ? badge : undefined;
    if (subscription.badge !== preference || subscription.scope !== scope) save({ ...subscription, badge: preference, scope });
    return true;
  }

  const { route, management, pairing, previews = false } = subscription;
  const token = await deadline(provider.register(), 20_000);
  if (typeof token !== 'string' || route !== await routeFor(token) || !current()) return;
  const renewed = await post('renew', management, { route });
  if (!current()) return;
  if (renewed.ok && subscription.trigger) {
    // The gateway is healthy. Restore only the node side, with a fresh
    // preview key if needed. A healthy route never rotates keys or jobs.
    await configure(device, { ...subscription, badge, renewed: Date.now() }, previews, inbox, current);
    return true;
  } else if (foreground()) {
    // An expired route needs a visible possession challenge. Wait for the
    // next foreground sync if the Mac is inactive.
    await enroll(device, token, pairing, previews, inbox, badge, foreground);
    return foreground();
  }
}

// The native notification service derives the target from the decrypted
// conversation ID. Resolve it against this pairing, never the visible chat
// or the author of a group message.
let mounted: { device: Device; contacts: () => AddressBook['contacts']; reply: ReplyHandler } | undefined;
export async function submitBackgroundReply(action: NativeReply): Promise<boolean> {
  if (!valid(action?.target)) return false;
  const start = revision;
  const session = mounted;
  const subscription = read();
  if (!subscription?.scope || !subscription.previews || subscription.disabling || subscription.clearPending) return false;
  const device = session?.device ?? await restoreForReply();
  if (!device || await hash(device.token) !== subscription.pairing) return false;
  const contacts = (session?.contacts() ?? mailboxSnapshot().contacts).filter(contact => !contact.deleted && !contact.saved);
  const targets = await Promise.all(contacts.map(contact => hash(subscription.scope + contact.id)));
  const peer = contacts[targets.indexOf(action.target)]?.id;
  const current = read();
  if (!peer || start !== revision || current?.scope !== subscription.scope || current.pairing !== subscription.pairing ||
      !current.previews || current.disabling || current.clearPending) return false;
  const reply = { id: action.id, peer, text: action.text };
  if (session && session !== mounted) return false;
  if (mounted) return mounted.device.token === device.token && mounted.reply(reply);
  // Android may start just the headless task, without mounting any screens.
  return sendNotificationReply(device, reply);
}

export function usePush(device: Device, setBusy: ChatsProps['setBusy'], supported: boolean, unreadCount?: number,
  snapshot?: PushSnapshot, book?: AddressBook, _unreadByPeer?: Record<string, number>, reply?: ReplyHandler,
  wake?: () => void, canRing = false, inCall = false): NotificationControl | undefined {
  const [enabled, setEnabled] = useState(() => {
    const current = read();
    return !!current && !current.disabling;
  });
  const [previews, setPreviews] = useState(() => enabled && !!read()?.previews);
  const [scope, setScope] = useState(() => read()?.scope);
  const canSync = provider.supportsInbox && snapshot?.device === device;
  const canSyncNow = useEffectEvent(() => canSync);
  const [mode, setMode] = useState(() => choice(device));
  const [busy, setWorking] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [repairFailed, setRepairFailed] = useState(false);

  const incoming = useIncomingCalls(device, canRing && provider.configured, enabled && !busy && !blocked && !repairFailed, inCall);
  const refreshRings = incoming.refresh;

  // Do not queue the local read behind push enrollment or a slow network.
  // Native checks the active inbox and key. Recheck the live pairing on both
  // sides of the bridge and let only the newest in-flight request publish.
  const [pending, setPending] = useState<{ device: Device; scope: string; revision: number; rows: PendingPush[] }>();
  const request = useRef<object | null>(null);
  const pull = useEffectEvent(() => {
    const ticket = request.current = {};
    if (!provider.configured || !enabled || !previews || !scope || busy) return;
    const start = revision;
    const validSession = (pairing: string) => {
      if (ticket !== request.current || revision !== start) return false;
      const current = read();
      return current?.scope === scope && current.pairing === pairing &&
        current.previews && !current.disabling && !current.clearPending;
    };
    void hash(device.token).then(async pairing => {
      const raw = validSession(pairing) ? await provider.pendingMessages(scope) : [];
      if (ticket !== request.current) return;
      if (!validSession(pairing)) return setPending(undefined);
      const rows = readPendingMessages(raw, scope, Date.now());
      setPending(rows.length ? { device, scope, revision: start, rows } : undefined);
    }).catch(() => {
      if (ticket === request.current) setPending(undefined);
    });
  });
  const pendingMessages = enabled && previews && !busy && pending?.device === device &&
    pending.scope === scope && pending.revision === revision ? pending.rows : undefined;
  useEffect(() => {
    if (!pendingMessages) return;
    const next = Math.min(...pendingMessages.map(row => row.expiresAt));
    const timer = setTimeout(() => setPending(previous => {
      if (previous?.rows !== pendingMessages) return previous;
      const rows = previous.rows.filter(row => row.expiresAt > Date.now());
      return rows.length ? { ...previous, rows } : undefined;
    }), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [pendingMessages]);

  function onPermission(granted: boolean) {
    setBlocked(!granted);
  }

  const refresh = useCallback(() => {
    const subscription = read();
    setMode(choice(device));
    setScope(subscription?.scope);
    setPreviews(!!subscription?.previews && !subscription.disabling);
    setEnabled(!!subscription && !subscription.disabling);
  }, [device]);

  // A notification can wake the app before it becomes active or before
  // sync adds a new contact/group to the local archive. Hold only the last
  // tap, briefly, so reconnecting later can't unexpectedly change chats.
  const pendingTap = useRef<{ tag: unknown; revision: number; expires: number; resolving?: boolean } | null>(null);
  const visit = useRef(0);
  const tapTargets = useEffectEvent(() => book?.account.id === device.account.id
    ? book.contacts.filter(person => !person.deleted && !person.saved) : []);
  const openPending = useEffectEvent(async () => {
    const tap = pendingTap.current;
    if (!tap || (!mac && AppState.currentState !== 'active')) return;
    if (tap.revision !== revision || Date.now() >= tap.expires) {
      pendingTap.current = null;
      return;
    }
    // Requests share one destination, including with previews disabled.
    // Never use notification contents to identify or approve anyone.
    if (tap.tag && typeof tap.tag === 'object' && 'kind' in tap.tag && tap.tag.kind === 'request') {
      const pairing = await hash(device.token).catch(() => undefined);
      if (pendingTap.current !== tap || (!mac && AppState.currentState !== 'active')) return;
      pendingTap.current = null;
      const current = read();
      if (tap.revision !== revision || Date.now() >= tap.expires || !pairing ||
          current?.pairing !== pairing || current.disabling || choice(device) === 'off' || !current.scope ||
          !('scope' in tap.tag) || tap.tag.scope !== current.scope) return;
      // A review screen keeps the chat and search intact, even in a collapsed sidebar.
      router.navigate({ pathname: '/requests', params: { requestVisit: String(++visit.current) } });
      return;
    }
    if (!valid(tap.tag)) {
      // Generic notifications contain no address. Never guess a recipient.
      pendingTap.current = null;
      if (router.canDismiss()) router.dismissAll();
      return;
    }
    const subscription = read();
    if (!subscription?.previews || subscription.disabling || subscription.clearPending) {
      pendingTap.current = null;
      return;
    }
    const scope = subscription.scope;
    if (!scope) return;
    // A bot locator is the subscription scope + alert ID, never a proposed
    // recipient. The node checks current membership and mute/read state.
    if (tap.tag.startsWith(scope)) {
      if (tap.resolving) return;
      tap.resolving = true;
      const pairing = await hash(device.token).catch(() => undefined);
      const result = pairing && pairing === subscription.pairing && pendingTap.current === tap
        ? await resolveBotAlert(device, tap.tag).catch(() => undefined) : undefined;
      tap.resolving = false;
      if (pendingTap.current !== tap || (!mac && AppState.currentState !== 'active')) return;
      const current = read();
      if (tap.revision !== revision || Date.now() >= tap.expires || current?.scope !== scope ||
          !pairing || current.pairing !== pairing || !current.previews || current.disabling || current.clearPending) {
        pendingTap.current = null;
        return;
      }
      const target = result?.target;
      if (!target || typeof target.id !== 'string') {
        pendingTap.current = null;
        showAlert('Update unavailable', result ? 'This alert is no longer active.' : 'Reconnect to check for updates.');
        return;
      }
      if (!tapTargets().some(person => person.id === target.peer && (person.group || person.bot && !person.bot.blocked))) return;
      pendingTap.current = null;
      router.navigate({ pathname: '/conversation', params: {
        peer: target.peer, botView: target.id, notificationVisit: String(++visit.current),
      } });
      return;
    }
    // Hash chat IDs only. A group member is never a tap target merely
    // because they authored the message or reaction.
    const contacts = tapTargets();
    const [pairing, ...handles] = await Promise.all([hash(device.token), ...contacts.map(contact => hash(scope + contact.id))])
      .catch(() => []);
    if (pendingTap.current !== tap || (!mac && AppState.currentState !== 'active')) return;
    const current = read();
    if (tap.revision !== revision || Date.now() >= tap.expires || current?.scope !== scope ||
        !pairing || current.pairing !== pairing || !current.previews || current.disabling || current.clearPending) {
      pendingTap.current = null;
      return;
    }
    const target = contacts[handles.indexOf(tap.tag)];
    if (!target) return;
    pendingTap.current = null;
    if (tapTargets().some(person => person.id === target.id)) {
      // A second notification can reopen the same mounted route. Signal a
      // fresh visit without putting notification contents into navigation.
      router.navigate({ pathname: '/conversation', params: { peer: target.id, notificationVisit: String(++visit.current) } });
    }
  });

  useEffect(() => { void openPending(); }, [book?.contacts, scope]);

  const canRestore = useEffectEvent(() => supported);
  const retryOnConnect = useRef<() => void>(() => {});
  const retryRegistration = useRef<() => void>(() => {});
  useEffect(() => {
    if (!provider.configured) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 120_000;
    function deferRestore() {
      const start = revision;
      const saved = choice(device);
      if (!live || !canRestore() || (saved !== 'preview' && saved !== 'generic')) return;
      // The gateway has a 90-second cooldown after issuing a challenge.
      clearTimeout(retry);
      retry = setTimeout(() => {
        if (live && start === revision && canRestore()) sync();
      }, delay);
      delay = Math.min(delay * 2, 15 * 60_000);
    }
    function sync(rotated?: string) {
      if (AppState.currentState !== 'active') return;
      const start = revision;
      const current = () => live && start === revision && AppState.currentState === 'active';
      void run(async () => {
        // A register() call may itself publish a token rotation. Don't let
        // that event loop around the retry delay after a failed challenge.
        if (!current() || (rotated && retry && !read())) return;
        const restore = canRestore();
        try {
          await reconcile(device, { rotated, onPermission, inbox: canSyncNow(), restore, current });
          clearTimeout(retry);
          retry = undefined;
          delay = 120_000;
          if (current() && read()) setRepairFailed(false);
        } catch {
          const saved = choice(device);
          if (!current() || !restore || (saved !== 'preview' && saved !== 'generic')) return;
          setRepairFailed(true);
          deferRestore();
        } finally {
          if (live) {
            refresh();
            refreshRings();
          }
        }
      });
    }
    const state = AppState.addEventListener('change', value => {
      if (value === 'active') {
        pull();
        void openPending();
        sync();
      }
    });
    const taps = provider.onOpen(tag => {
      if (!live) return;
      deferAutomaticUpdate();
      pull();
      wake?.();
      pendingTap.current = { tag, revision, expires: Date.now() + 15_000 };
      return openPending();
    });
    // Subscribe to taps first. A cold Mac launch can deliver a pending tap
    // as soon as the bridge starts observing its first event.
    const messages = provider.onMessages(() => {
      if (!live) return;
      pull();
      wake?.();
    });
    const tokens = provider.onRotation(sync);
    retryOnConnect.current = sync;
    retryRegistration.current = deferRestore;
    sync();
    return () => {
      live = false;
      clearTimeout(retry);
      pendingTap.current = null;
      state.remove();
      tokens.remove();
      taps.remove();
      messages.remove();
    };
  }, [device, wake, refresh, refreshRings]);

  // The first authenticated sync can arrive well after foregrounding.
  const wasSupported = useRef(supported);
  useEffect(() => {
    if (supported && !wasSupported.current && (mode === 'preview' || mode === 'generic')) retryOnConnect.current();
    wasSupported.current = supported;
  }, [supported, mode]);

  useEffect(() => {
    pull();
    return () => { request.current = null; };
  }, [device, enabled, previews, scope, busy]);

  const contacts = useEffectEvent(() => book?.contacts ?? []);
  useEffect(() => {
    if (!provider.configured || !reply) return;
    mounted = { device, contacts, reply };
    const listener = provider.onReply(submitBackgroundReply);
    return () => {
      mounted = undefined;
      listener.remove();
    };
  }, [device, reply]);

  // Existing subscriptions opt in through the authenticated badge action
  // once, without a new push challenge or replacing their preview key.
  // Android also checks badge preferences on connect. Keep that distinct
  // from losing the inbox later in the same connected session.
  const missingInbox = canSync && (!scope || snapshot.inbox?.scope !== scope);
  const probe = provider.configured && enabled && (missingInbox || (android && supported && unreadCount !== undefined));
  useEffect(() => {
    if (!probe) return;
    const atStart = revision;
    let live = true;
    let checked = false;
    let queued = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 120_000;
    const current = () => live && atStart === revision && (mac || AppState.currentState === 'active');
    function check() {
      if (!current() || checked || queued) return;
      queued = true;
      clearTimeout(retry);
      void run(async () => {
        try {
          if (!current()) return;
          checked = !!await checkRoute(device, current, canSync);
          if (current() && checked) setRepairFailed(false);
        } catch (error) {
          if (!current()) return;
          setRepairFailed(true);
          if (error instanceof NodeError && (error.status === 401 || error.status === 403)) return;
          // A failed challenge replacement clears the obsolete credentials.
          // This effect then unmounts, so let the session own that retry.
          if (!read()) return retryRegistration.current();
          retry = setTimeout(check, delay);
          delay = Math.min(delay * 2, 15 * 60_000);
        } finally {
          queued = false;
          if (live) refresh();
        }
      });
    }
    // The first snapshot can arrive before activation. It can remain
    // unchanged indefinitely while the node has no registration.
    const state = AppState.addEventListener('change', value => {
      if (value === 'active') check();
    });
    check();
    return () => {
      live = false;
      clearTimeout(retry);
      state.remove();
    };
  }, [device, probe, missingInbox, canSync, refresh]);

  // Native code also compares against revisions it has received directly
  // from APNs/FCM. Equal revisions repair alerts delivered late while asleep.
  useEffect(() => {
    if (!canSync || !enabled || !scope || snapshot?.inbox?.scope !== scope) return;
    const inbox = snapshot.inbox;
    const atStart = revision;
    let live = true;
    void run(async () => {
      const pairing = await hash(device.token);
      const subscription = read();
      if (!live || revision !== atStart || subscription?.pairing !== pairing ||
          subscription.disabling || subscription.scope !== scope) return;
      // Apple can receive an older badge-only push after this sync. The
      // active tag list also contains reactions, so carry the actual total.
      await provider.reconcileInbox(JSON.stringify(android ? inbox : { ...inbox, unreadCount }));
      if (live && revision === atStart) pull();
    });
    return () => { live = false; };
  }, [canSync, enabled, device, scope, snapshot, unreadCount]);

  const directory = useRef<{ pairing: string; installed?: number; json: string } | undefined>(undefined);
  const registration = incoming.installed;
  const canIdentify = !!incoming.control?.enabled && enabled && previews && mode === 'preview';
  useEffect(() => {
    if (!system?.ringDirectory || !canIdentify) {
      directory.current = undefined;
      return;
    }
    if (book?.account.id !== device.account.id || !canSync) return;
    const json = callerDirectory(book.contacts, device.account.id,
      scope === snapshot.inbox?.scope ? scope : undefined);
    const start = revision;
    let live = true;
    void run(async () => {
      const pairing = await hash(device.token);
      const sub = read();
      const registered = ringRecord();
      if (!live || start !== revision || sub?.pairing !== pairing || sub.disabling ||
          !sub.previews || sub.clearPending || sub.scope !== scope || choice(device) !== 'preview' ||
          !registered?.grant || registered.pairing !== pairing || registered.route !== sub.route ||
          registered.installedAt !== registration || !ringPreference(device, pairing)) return;
      const last = directory.current;
      if (last?.pairing === pairing && last.installed === registration && last.json === json) return;
      if (await system.ringDirectory!(pairing, json) && live)
        directory.current = { pairing, installed: registration, json };
    });
    return () => { live = false; };
  }, [device, canIdentify, registration, scope, canSync, snapshot?.inbox?.scope, book?.contacts, book?.account.id]);

  // The bounded cache goes only to the local native provider. Reuse it
  // across foreground repairs until photos, consent or the scope change.
  const cached = useRef<{ scope: string; photos: Map<string, string> } | null>(null);
  const sharePhotos = canSync && (!snapshot.inbox || scope === snapshot.inbox.scope);
  useEffect(() => {
    if (!enabled || !scope || !previews || book?.account.id !== device.account.id) {
      cached.current = null;
      return;
    }
    if (!sharePhotos) return;
    const photos = selectAvatars(book);
    if (cached.current?.scope === scope && sameAvatars(cached.current.photos, photos)) return;
    const atStart = revision;
    let live = true;
    void run(async () => {
      const pairing = await hash(device.token);
      const subscription = read();
      if (!live || revision !== atStart || subscription?.pairing !== pairing || !subscription.previews ||
          subscription.disabling || subscription.clearPending || subscription.scope !== scope) return;
      await provider.setAvatars(JSON.stringify(Object.fromEntries(photos)));
      if (live) cached.current = { scope, photos };
    });
    return () => { live = false; };
  }, [device, scope, enabled, previews, sharePhotos, book]);

  // The authenticated sync total is authoritative. Never increment from a
  // notification, or turn a notification tap/dismissal into a read receipt.
  // The mailbox publishes a fresh snapshot on resume and on inbox changes.
  // Both can repair an APNs write even when the total itself didn't change.
  useEffect(() => {
    if (!provider.configured || !enabled || unreadCount === undefined) return;
    const atStart = revision;
    let live = true;
    const current = () => live && revision === atStart && (mac || AppState.currentState === 'active');
    void run(async () => {
      if (!current()) return;
      const subscription = read();
      if (!subscription || subscription.disabling || subscription.pairing !== await hash(device.token) || !current()) return;
      // The Mac keeps syncing while inactive. Update the Dock, but defer
      // permission prompts and preference changes until the app is active.
      const upgrade = !android && subscription.badge === undefined && AppState.currentState === 'active';
      const { badge } = await provider.permissions(upgrade);
      if (!current()) return;
      if (badge || unreadCount === 0) await provider.setBadge(unreadCount).catch(() => {});
      if (!android && current() && AppState.currentState === 'active' &&
          subscription.badge !== badge && (await setPushBadge(device, badge)).ok) {
        save({ ...subscription, badge });
      }
    });
    return () => { live = false; };
  }, [device, enabled, unreadCount, snapshot]);

  function dismiss() {
    remember(device, 'later');
    setMode('later');
  }

  function change(mode: NotificationMode, includeCalls = false) {
    if (busy || (mode === 'preview' && !supported)) return;
    const start = ++revision;
    setPending(undefined);
    if (mode === 'off') {
      remember(device, mode);
      void ringing?.clearLocal().catch(() => {});
    }
    setWorking(true);
    setBusy(true);
    void run(async () => {
      try {
        if (mode !== 'off') {
          await reconcile(device, { requested: mode === 'preview', hasCounts: unreadCount !== undefined, onPermission, inbox: canSync });
          const saved = read();
          if (saved && !saved.disabling && revision === start) {
            remember(device, mode);
            // Only an explicit notification setup action can start the OS flow.
            // Never prompt on restore, a preview change or an automatic sync.
            if (includeCalls && !enabled && AppState.currentState === 'active' &&
                saved.pairing === await hash(device.token) && revision === start) incoming.afterMessages(saved.pairing);
          }
        }
        else {
          const subscription = read();
          void disablePush(device).catch(() => {});
          if (subscription) await stop(subscription);
          else await clearPrivateState(true);
        }
        setRepairFailed(false);
      } catch (error) {
        if (mode === 'generic' && read()?.clearPending) showAlert('Previews hidden', 'We’ll update your node when you reconnect.');
        else if (mode === 'off') showAlert('Couldn’t confirm removal', 'We’ll retry when you return. A queued notification may still appear.');
        else if (error instanceof NodeError) showAlert('Notifications unavailable', 'Check your connection and make sure your node is running the latest version (0.18.0 or later).');
        else showAlert('Couldn’t enable notifications', 'Keep Pepper open during setup. Try again in two minutes.');
      } finally {
        setWorking(false);
        setBusy(false);
        refresh();
        refreshRings();
      }
    });
  }
  // Keep Off selectable while an opted-in device is waiting to reconnect.
  const restoring = !enabled && (mode === 'preview' || mode === 'generic');
  return provider.configured || android ? {
    incomingCalls: incoming.control,
    missingRing: incoming.control?.enabled ? incoming.missing : undefined,
    enabled: enabled || restoring, previews: restoring ? mode === 'preview' : previews,
    pendingMessages, supported, busy, offer: provider.configured && supported && !mode && !enabled, change, dismiss,
    issue: !provider.configured ? 'build' : blocked ? 'blocked' : repairFailed ? 'repair' : undefined,
  } : undefined;
}
