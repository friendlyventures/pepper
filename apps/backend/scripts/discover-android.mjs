import { sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const oauth = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/androidpublisher';
const app = 'com.friendlyventures.pepper';
const internalTrack = 'internal';

async function token({ PEPPER_PLAY_READER_PATH }) {
  if (!PEPPER_PLAY_READER_PATH) throw Error('Google Play reader credentials are missing');
  let key;
  try {
    key = JSON.parse(readFileSync(PEPPER_PLAY_READER_PATH, 'utf8'));
  } catch {
    // A JSON parser error can quote the private key file.
    throw Error('Google Play reader credentials are unreadable');
  }
  if (key.type !== 'service_account' || !key.client_email || !key.private_key) {
    throw Error('Expected Google Play reader service account');
  }
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const jwt = encode({ alg: 'RS256', typ: 'JWT' }) + '.' +
    encode({ iss: key.client_email, scope, aud: oauth, iat: now, exp: now + 300 });
  const assertion = jwt + '.' + sign('RSA-SHA256', Buffer.from(jwt), key.private_key).toString('base64url');
  const response = await fetch(oauth, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw Error('Google Play authentication failed with HTTP ' + response.status);
  const { access_token } = await response.json();
  if (!access_token) throw Error('Google Play authentication returned no token');
  return access_token;
}

// Read the actual release lifecycle. An upload, committed edit or even an
// approved release awaiting publication cannot establish tester availability.
// https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases/list
export async function discoverAndroid(accessToken, request = fetch, expectedTrack = internalTrack) {
  const url = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + app +
    '/tracks/' + expectedTrack + '/releases';
  const response = await request(url, {
    headers: { Authorization: 'Bearer ' + accessToken },
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const reason = response.status === 403 && (await response.json().catch(() => null))?.error?.message;
    if (reason === 'Listing releases quota exceeded.') {
      throw Error('Google Play release listing quota exceeded (HTTP 403). Leave the last verified offer in place until the next scheduled check.');
    }
    throw Error('Google Play release discovery failed with HTTP ' + response.status);
  }
  const { releases = [], nextPageToken } = await response.json();
  if (!Array.isArray(releases) || nextPageToken) throw Error('Incomplete Google Play listing');
  const active = releases.filter(release => release.releaseLifecycleState === 'RELEASE_LIFECYCLE_STATE_PUBLISHED');
  if (!active.length) return {};
  // A second active release or artifact can mean different users see
  // different builds. A single shared offer would be misleading.
  const [{ track, activeArtifacts }] = active;
  if (track !== expectedTrack || active.length !== 1 || !Array.isArray(activeArtifacts) || activeArtifacts.length !== 1) {
    throw Error('Google Play did not identify one active release on ' + expectedTrack);
  }
  const { versionCode } = activeArtifacts[0];
  if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) {
    throw Error('Invalid Google Play version code');
  }
  return { android: versionCode };
}

// Re-read a lower published version before replacing a live offer. A
// missing, ambiguous or failed listing must never clear an existing feed.
export async function reconcilePlay(accessToken, request = fetch, testRelease = '') {
  // Play's read-only listing includes staged and halted releases as
  // PUBLISHED. Require a confirmed full rollout for this exact version.
  const pin = /^(alpha|beta):([1-9]\d{0,9})$/.exec(testRelease);
  if (testRelease !== '' && (!pin || Number(pin[2]) > 2_100_000_000)) {
    throw Error('Google Play test release must be alpha:VERSION_CODE or beta:VERSION_CODE');
  }
  const index = await request('https://updates.peppermessenger.com/releases', {
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!index.ok) throw Error('Google Play offer lookup failed');
  const { android: current } = await index.json();
  async function readTracks() {
    const offer = await discoverAndroid(accessToken, request, pin?.[1]);
    if (!pin) return { offer };
    if (offer.android !== Number(pin[2])) throw Error('Google Play did not confirm ' + testRelease);
    // Internal testers cannot install a closed or open release. Their
    // track can be withdrawn independently even if the pin hasn't moved.
    const { android: internal } = await discoverAndroid(accessToken, request);
    if (!internal || internal < offer.android) {
      throw Error('Google Play internal testers cannot get the proposed build yet');
    }
    return { offer, internal };
  }
  const { offer: result, internal } = await readTracks();
  if (current && !result.android) throw Error('Google Play did not confirm the current release. Check the internal track.');
  if (current > result.android) {
    const confirm = await readTracks();
    if (confirm.offer.android !== result.android || confirm.internal !== internal) {
      throw Error('Google Play returned inconsistent track versions');
    }
    result.withdraw = { android: current };
  }
  return result;
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await reconcilePlay(await token(process.env), fetch, process.env.PEPPER_PLAY_TEST_RELEASE)));
  } catch (error) {
    // Malformed key JSON or a failing network library may include secrets.
    console.error(error.message.startsWith('Google Play ') ? error.message : 'Failed to verify the Google Play release');
    process.exitCode = 1;
  }
}
