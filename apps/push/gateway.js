import { utf8, hex, bytes, hash, random, valid, routeKey, seal, open } from './route.js';
import { validateCall, handleCall } from './calls.js';
import { deliver as apns } from './apns.js';
import { deliver as fcm } from './fcm.js';

const provider = platform => platform === 'android' ? fcm : apns;

const fresh = expires => Number.isSafeInteger(expires) && expires > Date.now() && expires < Date.now() + 90_000;
const lease = 30 * 86400_000;

// Canonical unpadded base64url of a nonce, sealed JSON (25–1500 bytes)
// and tag. Only the device can authenticate the contents.
function validPreview(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{71,2038}$/.test(value)) return false;
  switch (value.length % 4) {
    case 0: return true;
    case 2: return /[AQgw]$/.test(value);
    case 3: return /[AEIMQUYcgkosw048]$/.test(value);
    default: return false;
  }
}

// Only opaque, subscription-specific tags may accompany an encrypted preview.
const tag = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
function validInbox(inbox, control) {
  if (!inbox || typeof inbox !== 'object' || Object.keys(inbox).length !== (control ? 3 : 4)) return false;
  const { scope, revision, active, id } = inbox;
  if (!tag(scope) || !Number.isSafeInteger(revision) || revision < 0 ||
      !Array.isArray(active) || active.length > 16 || !active.every(tag) ||
      new Set(active).size !== active.length) return false;
  return control ? !Object.hasOwn(inbox, 'id') : tag(id) && active.includes(id);
}

async function ticketKey(env) {
  const root = await crypto.subtle.importKey('raw', routeKey(env), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: utf8('pepper/push/v1'), info: utf8('enrollment-ticket/hmac-sha256'),
  }, root, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']);
}

// A ticket consumes the node IP budget. Only a returned device challenge proves possession.
const ticketData = (claim, expires) => utf8('ticket-v1:' + expires + ':' + claim);
export async function issueTicket(env, body) {
  if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
      !Object.hasOwn(body, 'claim') || !valid(body.claim)) return 400;
  const key = await ticketKey(env);
  const expires = Date.now() + 60_000;
  const signature = hex(await crypto.subtle.sign('HMAC', key, ticketData(body.claim, expires)));
  return { signature, expires };
}

const shapes = {
  'challenge-android': ['fid','expires','signature'],
  challenge: ['token','expires','signature'],
  confirm: ['route','challenge'],
  revoke: ['route'],
  renew: ['route'],
  send: ['route','event','expires'],
};

// Validate at the edge before dispatching any calls to a Durable Object.
export async function validate(action, body, bearer, env) {
  if (action.startsWith('call-')) return validateCall(action, body, bearer, env);
  if (!Object.hasOwn(shapes, action) || !valid(bearer) || !body || typeof body !== 'object') return;
  const preview = action === 'send' && Object.hasOwn(body, 'preview');
  const badge = action === 'send' && Object.hasOwn(body, 'badge');
  const badgeOnly = action === 'send' && Object.hasOwn(body, 'badgeOnly');
  const inbox = action === 'send' && Object.hasOwn(body, 'inbox');
  // Request taps require the authenticated installation's opaque inbox scope.
  // Never let a node choose provider copy or send plaintext routing metadata.
  const kind = action === 'send' && Object.hasOwn(body, 'kind');
  if (kind && (body.kind !== 'request' || !inbox || badgeOnly)) return;
  if (preview && !validPreview(body.preview)) return;
  if (badge && (!Number.isInteger(body.badge) || body.badge < 0 || body.badge > 2147483647)) return;
  if (inbox && !validInbox(body.inbox, badgeOnly)) return;
  if (badgeOnly && ((!badge && !inbox) || preview || body.badgeOnly !== true)) return;
  if (Object.keys(body).length !== shapes[action].length + Number(preview) + Number(badge) + Number(badgeOnly) + Number(inbox) + Number(kind) ||
      !shapes[action].every(k => Object.hasOwn(body, k))) return;
  const credential = await hash(bearer);
  if (action === 'challenge' || action === 'challenge-android') {
    const android = action === 'challenge-android';
    const platform = android ? 'android' : 'ios';
    const { expires, signature } = body;
    const token = android ? body.fid : body.token;
    const format = android ? /^[cdef][A-Za-z0-9_-]{21}$/ : /^(?:[0-9a-f]{2}){16,256}$/;
    if (!fresh(expires) || !valid(signature) || typeof token !== 'string' || !format.test(token)) return;
    const claim = await hash((android ? 'android:' : '') + token + ':' + bearer);
    if (!await crypto.subtle.verify('HMAC', await ticketKey(env), bytes(signature), ticketData(claim, expires))) return;
    return { action: 'challenge', platform, credential, token, expires, route: await hash(platform + ':' + token) };
  }
  if (!valid(body.route)) return;
  if (action === 'send' && (!valid(body.event) || !fresh(body.expires))) return;
  if (action === 'confirm' && !valid(body.challenge)) return;
  return { ...body, action, credential };
}

// All read/modify/write sequences use synchronous SQLite-backed KV. Never hold
// a lock over provider I/O. A late response cannot affect a replacement route.
export async function handle(storage, env, request, hooks = {}) {
  if (request.action.startsWith('call-')) {
    const result = await handleCall(storage, env, request, hooks);
    if (result !== 410 && result !== 404) await schedule(storage);
    return result;
  }
  const { notify, waitUntil } = hooks;
  const { kv } = storage;
  const { action, token, route, credential, event, expires } = request;
  if (action === 'challenge') {
    const { iv, ciphertext } = await seal(env, route, token);
    const challenge = random();
    const digest = await hash(challenge);
    const now = Date.now();
    if (expires <= now) return 400;
    // Outlast every ticket, even if the first challenge succeeds immediately.
    if (kv.get('cooldown') > now) return 429;
    const previous = kv.get('attempts');
    const attempts = previous?.until > now ? previous : { count: 0, until: now + 15 * 60_000 };
    if (attempts.count >= 3) return 429;
    const deadline = now + 60_000;
    kv.put('attempts', { ...attempts, count: attempts.count + 1 });
    kv.put('cooldown', now + 90_000);
    kv.put('pending', { platform: request.platform, credential, digest, deadline, iv, ciphertext });
    await storage.setAlarm(now + 90_000);
    // Never expose provider results or wait for token lookup on the public response path.
    const delivery = (notify ?? provider(request.platform))(env, token, deadline, challenge).catch(() => {});
    if (waitUntil) waitUntil(delivery);
    else await delivery;
    return { route };
  }
  if (action === 'confirm') {
    const management = random();
    const trigger = random();
    const [digest, owner, sender] = await Promise.all([hash(request.challenge), hash(management), hash(trigger)]);
    const pending = kv.get('pending');
    if (!pending || pending.deadline <= Date.now() || pending.credential !== credential || pending.digest !== digest) return 403;
    kv.delete('pending');
    kv.delete('attempts');
    const { iv, ciphertext } = pending;
    kv.put('active', { platform: pending.platform, owner, sender, iv, ciphertext, until: Date.now() + lease, events: [] });
    await storage.setAlarm(Date.now() + 90_000);
    return { management, trigger };
  }
  const active = kv.get('active');
  if (!active || active.until <= Date.now()) return 410;
  if (action === 'revoke' || action === 'renew') {
    if (active.owner !== credential) return 410;
    if (action === 'revoke') kv.delete('active');
    else kv.put('active', { ...active, until: Date.now() + lease });
    return 204;
  }
  if (action !== 'send' || active.sender !== credential) return 410;
  const decrypted = await open(env, route, active);
  const current = kv.get('active');
  if (current?.sender !== credential || current.until <= Date.now()) return 410;
  const now = Date.now();
  if (expires <= now) return 204;
  current.events = current.events.filter(item => item.expires > now);
  if (current.events.some(item => item.event === event)) return 204;
  if (current.busyUntil > now) return 503;
  // The node refreshes the snapshot on retry. Distinct unread alerts may
  // legitimately share the same revision. Never persist the unread tags.
  const { inbox } = request;
  if (inbox && current.scope === inbox.scope && inbox.revision < current.revision) return 429;
  // Silent refreshes and alerts have independent budgets. A 204 retires the
  // job at the node, so even a legacy unbadged alert needs a retry on throttle.
  const throttle = request.badgeOnly ? 'nextBadge' : 'next';
  if (current[throttle] > now || current.providerRetryAt > now) return 429;
  // Cover both FCM authorization (3s) and delivery (4s). A late response
  // must not release a newer request's slot.
  const busyUntil = now + 10_000;
  kv.put('active', { ...current, busyUntil });
  // Signing and OAuth can yield to revocation, replacement or a new attempt.
  // Recheck synchronously immediately before submitting the device payload.
  const checkRoute = () => {
    const latest = kv.get('active');
    if (latest?.sender !== credential || latest.until <= Date.now()) return 410;
    if (latest.busyUntil !== busyUntil) return 503;
  };
  const response = await (notify ?? provider(active.platform))(
    env, decrypted, expires, undefined, { ...request, checkRoute },
  ).catch(() => 503);
  const result = response.status ?? response;
  const latest = kv.get('active');
  if (latest?.sender === credential && latest.busyUntil === busyUntil) {
    if (result === 410) kv.delete('active');
    else {
      if (response.retryAt) latest.providerRetryAt = Math.min(latest.until, response.retryAt);
      if (result === 204) {
        if (inbox) {
          latest.scope = inbox.scope;
          latest.revision = inbox.revision;
        }
        latest.events.push({ event, expires });
        latest[throttle] = Date.now() + 3000;
      }
      latest.busyUntil = 0;
      kv.put('active', latest);
    }
  }
  return result;
}

export async function expire(storage) {
  const { kv } = storage;
  const now = Date.now();
  if (kv.get('pending')?.deadline <= now) kv.delete('pending');
  const active = kv.get('active');
  if (active?.until <= now) kv.delete('active');
  else if (active) {
    if (active.binding?.expires <= now) delete active.binding;
    if (active.call?.until <= now) delete active.call;
    if (active.callEvents) active.callEvents = active.callEvents.filter(e => e.expires + 60_000 > now);
    kv.put('active', active);
  }
  if (kv.get('cooldown') <= now) kv.delete('cooldown');
  if (kv.get('attempts')?.until <= now) kv.delete('attempts');
  await schedule(storage);
}

async function schedule(storage) {
  const { kv } = storage;
  const active = kv.get('active');
  const due = Math.min(kv.get('cooldown') ?? Infinity, kv.get('attempts')?.until ?? Infinity,
    active?.until ?? Infinity, active?.binding?.expires ?? Infinity, active?.call?.until ?? Infinity,
    ...(active?.callEvents ?? []).map(e => e.expires + 60_000));
  if (Number.isFinite(due)) await storage.setAlarm(due);
}
