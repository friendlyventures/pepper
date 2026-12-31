import { providerKey } from './provider-key.js';

// Only the gateway can select the project or construct a notification.
const endpoint = 'https://oauth2.googleapis.com/token';
const project = 'fv-pepper-push';
const target = 'https://fcm.googleapis.com/v1/projects/' + project + '/messages:send';
const utf8 = value => new TextEncoder().encode(value);
const encode = value => btoa(String.fromCharCode(...value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const part = value => encode(utf8(JSON.stringify(value)));
let cached;

// Don't accept a service account with cross-project send permissions.
export const signingKey = providerKey(env => {
  const email = env.PEPPER_FCM_EMAIL;
  return typeof email === 'string' && /^[a-z][a-z0-9-]+@/.test(email) &&
    email.slice(email.indexOf('@') + 1) === project + '.iam.gserviceaccount.com' && env.PEPPER_FCM_KEY;
}, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' });

async function accessToken(env, send) {
  const key = await signingKey(env);
  const now = Math.floor(Date.now() / 1000);
  if (cached?.email === env.PEPPER_FCM_EMAIL && cached?.expires > now + 120) return cached.token;
  const input = part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({
    iss: env.PEPPER_FCM_EMAIL, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: endpoint, iat: now, exp: now + 3600,
  });
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(input));
  const response = await send(endpoint, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(3000),
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: input + '.' + encode(new Uint8Array(signature)),
    }),
  });
  if (!response.ok) throw Error('Firebase authorization failed');
  const { access_token: token, expires_in: lifetime } = await response.json();
  if (!token) throw Error('Missing Firebase authorization');
  cached = { token, expires: now + Number(lifetime), email: env.PEPPER_FCM_EMAIL };
  return token;
}

export async function deliver(env, fid, expires, challenge, { preview, badge, badgeOnly, inbox, kind, checkRoute } = {}, send = fetch) {
  const token = await accessToken(env, send);
  const failure = checkRoute?.();
  if (failure) return failure;
  const remaining = expires - Date.now();
  if (remaining <= 0) return 204;
  const android = { priority: 'HIGH', ttl: Math.floor(remaining / 1000) + 's' };
  if (!inbox) android.collapse_key = 'messages';
  const data = { kind: badgeOnly ? 'badge' : kind === 'request' ? 'request' : 'message' };
  if (badge !== undefined) data.badge = String(badge);
  if (inbox) data.inbox = JSON.stringify(inbox);
  // Only upgraded subscriptions carry inbox. Their native service posts
  // each alert, including generic ones. Older apps need FCM auto-display.
  const message = challenge ? {
    fid, data: { challenge }, android: { priority: 'NORMAL', ttl: '0s' },
  } : badgeOnly ? {
    fid, data, android: { ...android, priority: 'NORMAL', collapse_key: 'badge' },
  } : preview || inbox ? {
    fid, data: { ...data, preview }, android,
  } : {
    fid, notification: { title: 'Pepper', body: 'New message' }, data,
    android: {
      ...android,
      notification: { channel_id: 'messages', icon: 'ic_stat_message', tag: 'messages', sound: 'default', notification_count: badge },
    },
  };
  const response = await send(target, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(4000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  const result = await status(response);
  if (!challenge && result === 503 && (response.status === 429 || response.status === 503)) {
    // FCM asks senders to honor Retry-After and wait at least a minute on
    // quota errors without a usable header. The node still owns job expiry.
    const value = response.headers.get('retry-after');
    const now = Date.now();
    const retryAt = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
    if (Number.isSafeInteger(retryAt) && retryAt >= now) return { status: 429, retryAt };
    if (response.status === 429) return { status: 429, retryAt: now + 60_000 };
  }
  return result;
}

async function status(response) {
  if (response.ok) return 204;
  if (response.status === 401) cached = undefined;
  const { error } = await response.json().catch(() => ({}));
  if (error?.details?.some(d => d['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError'
      && d.errorCode === 'UNREGISTERED')) return 410;
  return 503;
}

// No auto-display or collapse. Preserve the event and its original deadline
// even when acquiring a provider access token takes several seconds.
export async function deliverCall(env, fid, { event, action, expires }, current, send = fetch) {
  const token = await accessToken(env, send);
  const remaining = expires - Date.now();
  if (remaining <= 0 || !current()) return 204;
  const message = {
    fid,
    data: { kind: 'call', action, event, expires: String(expires) },
    android: {
      priority: action === 'ring' ? 'HIGH' : 'NORMAL',
      ttl: Math.min(30, Math.floor(remaining / 1000)) + 's',
    },
  };
  return status(await send(target, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(4000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  }));
}
