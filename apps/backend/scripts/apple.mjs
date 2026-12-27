import { sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

function token({
  PEPPER_APP_STORE_CONNECT_API_KEY_PATH: keyPath,
  PEPPER_APP_STORE_CONNECT_API_KEY_ID: keyId,
  PEPPER_APP_STORE_CONNECT_ISSUER_ID: issuer,
}) {
  if (!keyPath || !keyId || !issuer) throw Error('Missing App Store Connect credentials');
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({ alg: 'ES256', kid: keyId, typ: 'JWT' }) + '.' +
    encode({ iss: issuer, aud: 'appstoreconnect-v1', iat: now, exp: now + 180 });
  const signature = sign('sha256', Buffer.from(payload), {
    key: readFileSync(keyPath), dsaEncoding: 'ieee-p1363',
  });
  return payload + '.' + signature.toString('base64url');
}

export async function verifyAppleApp(get, app) {
  if (!/^[1-9]\d*$/.test(app)) throw Error('Missing Pepper App Store ID');
  const { data } = await get('apps/' + app, { 'fields[apps]': 'bundleId' });
  if (data?.id !== app || data?.attributes?.bundleId !== 'com.friendlyventures.pepper') {
    throw Error('App Store Connect record does not match Pepper');
  }
}

export function publicGroup(attributes, link) {
  return attributes?.isInternalGroup === false && attributes.publicLinkEnabled === true &&
    (attributes.publicLinkId === link || attributes.publicLink === 'https://testflight.apple.com/join/' + link);
}

export async function appleClient(env) {
  const { PEPPER_APP_STORE_ID: app, PEPPER_TESTFLIGHT_LINK_ID: link } = env;
  const auth = token(env);
  async function request(path, params, method = 'GET', data) {
    const url = new URL(path, 'https://api.appstoreconnect.apple.com/v1/');
    if (url.origin !== 'https://api.appstoreconnect.apple.com') throw Error('Invalid Apple endpoint');
    if (params) url.search = new URLSearchParams(params);
    const res = await fetch(url, { method, body: data && JSON.stringify({ data }),
      headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!res.ok) {
      const { errors = [] } = await res.json();
      throw Error(method + ' ' + path + ' failed with HTTP ' + res.status + ' ' + errors.map(e => e.code).join(', '));
    }
    if (res.status !== 204) return res.json();
  }
  await verifyAppleApp(request, app);
  if (link && !/^[a-zA-Z0-9]{8}$/.test(link)) throw Error('Invalid Pepper TestFlight public link ID');
  return { app, link, request };
}

// Archive upload requires the right Apple record even before public testing starts.
if (import.meta.main) await appleClient(process.env);
