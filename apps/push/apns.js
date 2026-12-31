import { providerKey } from './provider-key.js';

// Production Apple topic only. The public API cannot supply a provider URL,
// arbitrary alert text, headers, expiration policy, or custom notification data.
const topic = 'com.friendlyventures.pepper';
const encode = data => btoa(String.fromCharCode(...data)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
const utf8 = text => new TextEncoder().encode(text);
const part = obj => encode(utf8(JSON.stringify(obj)));
let cached;

export const signingKey = providerKey(env =>
  /^[A-Z0-9]{10}$/.test(env.PEPPER_APNS_KEY_ID) && env.PEPPER_APNS_KEY,
  { name: 'ECDSA', namedCurve: 'P-256' });

async function jwt(env) {
  const key = await signingKey(env);
  const now = Math.floor(Date.now() / 1000);
  if (cached?.kid === env.PEPPER_APNS_KEY_ID && cached.issued > now - 2400) return cached.token;
  const unsigned = part({ alg: 'ES256', kid: env.PEPPER_APNS_KEY_ID }) + '.' + part({ iss: 'W2M45J7495', iat: now });
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned));
  const token = unsigned + '.' + encode(new Uint8Array(signature));
  cached = { kid: env.PEPPER_APNS_KEY_ID, token, issued: now };
  return token;
}

export async function deliver(env, token, expires, challenge, { preview, badge, badgeOnly, inbox, kind, checkRoute } = {}, send = fetch) {
  const authorization = await jwt(env);
  const failure = checkRoute?.();
  if (failure) return failure;
  if (Date.now() >= expires) return 204;
  // Apple treats any badge change, including zero, as an alert push.
  // A silent control without a badge is a background push at priority 5.
  const request = kind === 'request';
  const background = badgeOnly && badge === undefined;
  const response = await send('https://api.push.apple.com/3/device/' + token, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(4000),
    headers: {
      authorization: 'bearer ' + authorization,
      'content-type': 'application/json',
      'apns-topic': topic,
      'apns-push-type': background ? 'background' : 'alert',
      'apns-priority': background ? '5' : '10',
      'apns-expiration': challenge ? '0' : String(Math.floor(expires / 1000)),
      'apns-collapse-id': challenge ? 'verification' : badgeOnly ? 'badge' : inbox?.id ?? 'messages',
    },
    body: JSON.stringify(challenge
      ? { aps: { alert: 'Confirming notifications' }, body: { challenge } }
      : badgeOnly ? { aps: { badge, 'content-available': inbox ? 1 : undefined }, inbox }
      : preview || inbox ? {
        aps: { alert: { title: 'Pepper', body: request ? 'New request or invitation' : 'New message' }, sound: 'default', 'mutable-content': 1, badge },
        body: { kind: request ? 'request' : 'message' }, preview, inbox,
      } : { aps: { alert: 'New message', sound: 'default', badge }, body: { kind: 'message' } }),
  });
  return status(response);
}

async function status(response) {
  if (response.ok) return 204;
  const reason = (await response.json().catch(() => ({}))).reason;
  if (response.status === 410 || reason === 'BadDeviceToken') return 410;
  if (reason === 'ExpiredProviderToken') cached = undefined;
  return 503;
}

// Only a real invitation may use PushKit. Binding challenges always use the
// confirmed ordinary APNs token. Cancellation happens on the home connection.
export async function deliverCall(env, token, packet, current, send = fetch) {
  const challenge = packet.callChallenge;
  if (!challenge && packet.action !== 'ring') return 400;
  const authorization = await jwt(env);
  if (Date.now() >= packet.expires || !current()) return 204;
  const aps = { 'content-available': 1 };
  const body = challenge ? { aps, callChallenge: challenge } : {
    aps, kind: 'call', action: 'ring', event: packet.event, expires: String(packet.expires),
  };
  return status(await send('https://api.push.apple.com/3/device/' + token, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(4000),
    headers: {
      authorization: 'bearer ' + authorization,
      'content-type': 'application/json',
      'apns-topic': challenge ? topic : topic + '.voip',
      'apns-push-type': challenge ? 'background' : 'voip',
      'apns-priority': challenge ? '5' : '10',
      'apns-expiration': '0',
    },
    body: JSON.stringify(body),
  }));
}
