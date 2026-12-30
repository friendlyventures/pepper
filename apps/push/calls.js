// Call credentials live inside the confirmed message installation. Replacing,
// revoking or expiring that installation removes all call authority with it.
import { appId, boundedProof, verifyApp } from './attest.js';
import { hash, random, valid, seal, open } from './route.js';
import { deliverCall as apple } from './apns.js';
import { deliverCall as google } from './fcm.js';

// Home and device both enforce a hard 30-day ceiling on the absolute
// deadline. Leave room for the same clock difference allowed between homes.
const skew = 5000;
const lease = 30 * 86400_000 - skew;
const lifetime = 30_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fields = {
  'call-bind': ['route'],
  'call-enroll': ['route'],
  'call-unbind': ['route'],
  'call-revoke': ['route', 'callRoute'],
  'call-renew': ['route', 'callRoute'],
  'call-send': ['route', 'callRoute', 'action', 'event', 'expires'],
};

export async function validateCall(action, body, bearer, env) {
  if (env.PEPPER_CALL_RINGS !== '1' || !Object.hasOwn(fields, action) ||
      !valid(bearer) || !body || typeof body !== 'object' || !valid(body.route)) return;
  const ios = action === 'call-enroll' && Object.hasOwn(body, 'voip');
  const keys = ios ? ['route', 'voip', 'proof'] : fields[action];
  if (ios && (Object.hasOwn(body, 'keyId') || Object.hasOwn(body, 'attestation'))) {
    if (!boundedProof(body)) return;
    keys.push('keyId', 'attestation');
  }
  if (Object.keys(body).length !== keys.length || !keys.every(k => Object.hasOwn(body, k))) return;
  if (keys.includes('callRoute') && !valid(body.callRoute)) return;
  if (ios && (!valid(body.proof) || typeof body.voip !== 'string' ||
      !/^(?:[a-f0-9]{2}){16,256}$/.test(body.voip))) return;
  if (action === 'call-send' && (
    typeof body.event !== 'string' || !uuid.test(body.event) ||
    (body.action !== 'ring' && body.action !== 'stop') ||
    !Number.isSafeInteger(body.expires) || body.expires <= 0 || body.expires > Date.now() + lifetime + skew
  )) return;
  return { ...body, op: body.action, action, credential: await hash(bearer) };
}

// A production rollout and the supervised test are mutually exclusive.
// Missing prefix, changed mode or malformed flags also invalidate old grants.
function pins(env) {
  if (env.PEPPER_CALL_APP_ATTEST === undefined && env.PEPPER_CALL_APP_ID_PREFIX === undefined &&
      typeof env.PEPPER_CALL_VOIP_PAIRS === 'string') {
    return env.PEPPER_CALL_VOIP_PAIRS.split(',').filter(valid);
  }
  return [];
}

function approved(env, call) {
  return call.app ? call.app === appId(env) : pins(env).includes(call.pair);
}

function read(kv, req) {
  const active = kv.get('active');
  if (!active || active.until <= Date.now()) return;
  if (req.action === 'call-send') {
    if (active.call?.sender !== req.credential) return;
  } else if (active.owner !== req.credential) return;
  if (req.callRoute && active.call?.callRoute !== req.callRoute) return;
  return active;
}

function consume(active, key, max, interval) {
  const now = Date.now();
  const times = (active[key] ?? []).filter(t => t > now - interval);
  if (times.length >= max) return false;
  active[key] = [...times, now];
  return true;
}

async function bind(kv, env, req, active, notify) {
  if (active.platform !== 'ios' || (!appId(env) && !pins(env).length)) return 410;
  if (!consume(active, 'bindAttempts', 3, 15 * 60_000)) return 429;
  const { route } = req;
  const revision = random();
  active.callRevision = revision;
  delete active.binding;
  kv.put('active', active);
  const nonce = random();
  const [token, sealed] = await Promise.all([
    open(env, route, active), seal(env, 'call-bind:' + route, nonce),
  ]);
  const latest = read(kv, req);
  if (latest?.callRevision !== revision) return 410;
  const expires = Math.min(latest.until, Date.now() + 60_000);
  latest.binding = { ...sealed, expires };
  kv.put('active', latest);
  const current = () => read(kv, req)?.callRevision === revision;
  return (notify ?? apple)(env, token, { callChallenge: nonce, expires }, current);
}

async function enroll(kv, env, req, active) {
  const ios = active.platform === 'ios';
  if (ios !== !!req.voip) return 403;
  const { route, voip, proof } = req;
  const binding = active.binding;
  if (ios && (!binding || binding.expires <= Date.now())) return 403;
  if (!consume(active, 'callAttempts', 6, 15 * 60_000)) return 429;
  // Consume before any await. Rotation and explicit opt-out win over late work.
  const revision = random();
  active.callRevision = revision;
  delete active.binding;
  kv.put('active', active);
  const callRoute = random();
  const trigger = random();
  const call = { callRoute, sender: await hash(trigger) };
  if (ios) {
    const nonce = await open(env, 'call-bind:' + route, binding);
    const expected = await hash('pepper/call-bind/1:' + route + ':' + nonce + ':' + voip);
    if (proof !== expected || await hash('ios:' + voip) === route) return 403;
    if (appId(env)) {
      if (!await verifyApp(env, req, nonce)) return 403;
      call.app = appId(env);
    } else {
      call.pair = await hash('pepper/call-pair/1:' + route + ':' + voip);
      if (req.attestation || !approved(env, call)) return 403;
    }
    call.token = await seal(env, 'call-voip:' + route + ':' + callRoute, voip);
    if (binding.expires <= Date.now()) return 403;
  }
  const latest = read(kv, req);
  if (latest?.callRevision !== revision) return 410;
  call.until = Math.min(latest.until, Date.now() + lease);
  latest.call = call;
  kv.put('active', latest);
  return { callRoute, trigger, expires: call.until };
}

export async function handleCall(storage, env, request, { notifyCall } = {}) {
  if (env.PEPPER_CALL_RINGS !== '1') return 404;
  const { kv } = storage;
  const active = read(kv, request);
  if (!active) return 410;
  switch (request.action) {
    case 'call-bind':
      return bind(kv, env, request, active, notifyCall);
    case 'call-enroll':
      return enroll(kv, env, request, active);
    case 'call-revoke':
    case 'call-unbind':
      active.callRevision = random();
      delete active.binding;
      delete active.call;
      kv.put('active', active);
      return 204;
    case 'call-renew':
    case 'call-send':
      if (!active.call || active.call.until <= Date.now() ||
          (active.platform === 'ios' && !approved(env, active.call))) return 410;
      if (request.action === 'call-send') return dispatch(kv, env, request, active, notifyCall);
      active.call.until = Math.min(active.until, Date.now() + lease);
      kv.put('active', active);
      return { expires: active.call.until };
    default:
      return 400;
  }
}

// Reserve before provider I/O. Preserve recent tombstones across call-trigger
// rotation and never reopen a stopped event, even after a late provider error.
async function dispatch(kv, env, req, active, notify) {
  const { route, callRoute, op, event, expires } = req;
  const now = Date.now();
  if (expires <= now) return 204;
  const ios = active.platform === 'ios';
  const stop = op === 'stop';
  active.callEvents = (active.callEvents ?? []).filter(e => e.expires + 60_000 > now);
  let entry = active.callEvents.find(e => e.event === event);
  if (!entry) {
    if (active.callEvents.length >= 32) return 429;
    entry = { event, expires, callRoute };
    active.callEvents.push(entry);
  }
  if (entry.expires !== expires || entry.callRoute !== callRoute) return 400;
  if (!stop && entry.stopped) return 204;
  if (entry[op]?.done) return 204;
  // A slightly fast home must retry with the original deadline. Never
  // dispatch early or spend a provider attempt. Record stops immediately.
  if (!stop && expires > now + lifetime) return 503;
  if (stop) {
    entry.stopped = true;
    // Apple requires cancellation over the call connection. Android needs a
    // stop only if we handed a ring to FCM (including an ambiguous timeout).
    kv.put('active', active);
    if (ios || !entry.handedOff) return 204;
  }
  const prior = entry[op];
  if (prior?.busy > now) return 503;
  if ((prior?.attempts ?? 0) >= 3 ||
      !consume(active, stop ? 'callStops' : 'callRings', 12, 60_000)) return 429;
  const attempt = (prior?.attempts ?? 0) + 1;
  entry[op] = { attempts: attempt, busy: now + 8000 };
  kv.put('active', active);

  // Check again after decryption and provider authorization. No awaited work
  // between the final check and fetch. A pending cancellation supersedes a ring.
  const current = () => {
    const latest = read(kv, req);
    if (!latest || latest.call.until <= Date.now() || expires <= Date.now() ||
        (ios && !approved(env, latest.call))) return false;
    const e = latest.callEvents.find(item => item.event === event);
    if (!e || e[op]?.attempts !== attempt || (!stop && e.stopped)) return false;
    if (!stop) {
      e.handedOff = true;
      kv.put('active', latest);
    }
    return true;
  };
  let status;
  try {
    const target = ios ? await open(env, 'call-voip:' + route + ':' + callRoute, active.call.token)
      : await open(env, route, active);
    const packet = { event, action: op, expires };
    if (notify) status = current() ? await notify(env, target, packet) : 204;
    else status = await (ios ? apple : google)(env, target, packet, current);
  } catch {
    status = 503;
  }
  const latest = read(kv, req);
  if (!latest) return 410;
  const e = latest.callEvents.find(item => item.event === event);
  if (e?.[op]?.attempts !== attempt) return 204;
  if (status === 410) delete latest.call;
  else {
    e[op].busy = 0;
    e[op].done = status === 204;
  }
  kv.put('active', latest);
  return status;
}
