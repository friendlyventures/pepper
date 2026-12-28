import { createRemoteJWKSet, jwtVerify } from 'jose';
import { appStoreHeader, isStableStoreVersion, nodeUpdate, playStableHeader, readReleases, reviewWindow } from '../../mobile/releases.ts';

const issuer = 'https://token.actions.githubusercontent.com';
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
const ref = 'refs/heads/main';
const publishers = new Map([
  ['1511855758', { name: 'friendlyventures/pepper', visibility: ['private'] }],
  ['1514332952', { name: 'friendlyventures/pepper-ops', visibility: ['private'], environment: 'feed' }],
]);

// Only the ID configured on the Worker can advance the release offers.
// No bucket token on the runner, and no write access to signed OTA bundles.
async function authorized(request, repositoryId, keySet) {
  const publisher = publishers.get(repositoryId);
  if (!publisher) return false;
  const token = request.headers.get('authorization')?.match(/^Bearer ([\w.-]+)$/)?.[1];
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, keySet, {
      issuer, algorithms: ['RS256'], audience: 'https://updates.peppermessenger.com/releases',
      requiredClaims: ['exp', 'iat'], maxTokenAge: '5 min',
    });
    return payload.repository_id === repositoryId && payload.repository_owner_id === '159575147' &&
      payload.repository === publisher.name && publisher.visibility.includes(payload.repository_visibility) &&
      (!publisher.environment || payload.environment === publisher.environment) &&
      payload.ref === ref && payload.workflow_ref === publisher.name + '/.github/workflows/release-feed.yml@' + ref &&
      ['workflow_dispatch', 'workflow_run', 'schedule'].includes(payload.event_name);
  } catch {
    return false;
  }
}

export function advance(current, verified) {
  const next = { ...current };
  for (const platform of ['ios', 'android']) {
    if (verified[platform] > (current[platform] ?? 0)) next[platform] = verified[platform];
  }
  if (verified.node && (!current.node || nodeUpdate(verified, current.node))) next.node = verified.node;
  if (verified.iosInternal?.length) {
    const builds = new Set([...(current.iosInternal ?? []), ...verified.iosInternal]);
    next.iosInternal = [...builds].sort((a, b) => a - b);
  }
  return next;
}

// Each check is evidence for people who installed before external testing
// began. Never infer a current update offer from this history.
export function testFlightHistory(metadata, incoming, earlier = []) {
  const saved = typeof metadata?.iosHistory === 'string' ? metadata.iosHistory.split(',') : [];
  const windows = new Map();
  for (const value of [metadata?.iosReview, incoming, ...earlier, ...saved]) {
    const window = typeof value === 'string' && reviewWindow(value);
    if (window && window.checked > (windows.get(window.version)?.checked ?? 0)) {
      windows.set(window.version, { ...window, value });
    }
  }
  return [...windows.values()].sort((a, b) => b.version - a.version)
    .slice(0, 16).map(window => window.value).join(',');
}

// Keep store versions out of the strict build-number index and its TestFlight
// metadata. A stable promotion must change the bytes protected by its own ETag.
const storeKey = 'stable-releases.json';
const storeHeaders = { iosStable: appStoreHeader, androidStable: playStableHeader };

function validStores(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, version]) => Object.hasOwn(storeHeaders, key) && isStableStoreVersion(version));
}

export async function stableStoreHeaders(bucket) {
  const object = await bucket.get(storeKey);
  const stores = await object?.json();
  if (!validStores(stores)) return {};
  return Object.fromEntries(Object.entries(stores).map(([key, version]) => [storeHeaders[key], version]));
}

async function promoteStores(bucket, offers) {
  if (!validStores(offers)) return new Response(null, { status: 400 });
  const object = await bucket.get(storeKey);
  const current = object ? await object.json().catch(() => null) : {};
  if (!validStores(current)) return new Response(null, { status: 503 });
  const changes = Object.entries(offers);
  if (changes.some(([key, version]) => current[key] && version.localeCompare(current[key], 'en', { numeric: true }) < 0)) {
    return new Response(null, { status: 409 });
  }
  if (changes.every(([key, version]) => current[key] === version)) return Response.json(current);
  const next = { ...current, ...offers };
  const saved = await bucket.put(storeKey, JSON.stringify(next), {
    onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'application/json' },
  });
  if (!saved) return new Response(null, { status: 409 });
  const live = await bucket.get(storeKey);
  const stored = await live?.json().catch(() => null);
  if (!validStores(stored)) return new Response(null, { status: 503 });
  if (live.etag !== saved.etag || Object.keys(storeHeaders).some(key => stored[key] !== next[key])) {
    return new Response(null, { status: 409 });
  }
  return Response.json(stored);
}

export async function promoteReleases(request, bucket, repositoryId, keySet = keys) {
  if (!await authorized(request, repositoryId, keySet)) return new Response(null, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return new Response(null, { status: 400 });
  if (Object.keys(storeHeaders).some(key => Object.hasOwn(body, key))) return promoteStores(bucket, body);
  const { withdraw = {}, iosReview, iosEarlier = [], ...offers } = body;
  if (iosReview !== undefined && (typeof iosReview !== 'string' || !reviewWindow(iosReview))) return new Response(null, { status: 400 });
  if (!Array.isArray(iosEarlier) || iosEarlier.length > 15 ||
      iosEarlier.some(value => typeof value !== 'string' || !reviewWindow(value) ||
        !(reviewWindow(value).version < reviewWindow(iosReview)?.version))) return new Response(null, { status: 400 });
  const verified = readReleases(offers);
  const removed = readReleases(withdraw);
  if (!verified || !removed || removed.iosInternal !== undefined ||
      (!iosReview && ![...Object.values(verified), ...Object.values(removed)].some(v => Array.isArray(v) ? v.length : v !== undefined))) {
    return new Response(null, { status: 400 });
  }
  const object = await bucket.get('releases.json');
  const current = object && readReleases(await object.json().catch(() => null));
  if (!current) return new Response(null, { status: 503 });
  // A provider can withdraw an exact offer. Never clear a newer publication
  // made between discovery and this write, even if both jobs have valid OIDC.
  const baseline = { ...current };
  for (const channel of Object.keys(withdraw)) {
    if (current[channel] === undefined && verified[channel] === undefined) continue;
    if (current[channel] !== removed[channel]) return new Response(null, { status: 409 });
    delete baseline[channel];
  }
  const next = advance(baseline, verified);
  const json = JSON.stringify(next);
  const customMetadata = { ...object.customMetadata };
  // Include the previous single header before replacing it or clearing it on approval.
  const history = testFlightHistory(customMetadata, iosReview, iosEarlier);
  if (history) customMetadata.iosHistory = history;
  const previous = reviewWindow(customMetadata.iosReview);
  const incoming = reviewWindow(iosReview);
  if (incoming && (!previous || incoming.version > previous.version ||
      (incoming.version === previous.version && incoming.checked > previous.checked))) {
    customMetadata.iosReview = iosReview;
  }
  const review = reviewWindow(customMetadata.iosReview);
  if (review && review.version <= next.ios) delete customMetadata.iosReview;
  if (json !== JSON.stringify(current) || customMetadata.iosReview !== object.customMetadata?.iosReview ||
      customMetadata.iosHistory !== object.customMetadata?.iosHistory) {
    const saved = await bucket.put('releases.json', json, {
      customMetadata,
      onlyIf: { etagMatches: object.etag }, httpMetadata: { contentType: 'application/json' },
    });
    if (!saved) return new Response(null, { status: 409 });
  }
  return Response.json(next);
}
