import { appleClient, publicGroup } from './apple.mjs';

const endpoint = 'https://api.appstoreconnect.apple.com/v1/builds';

function audience(build, included, now, link) {
  const { processingState, expired, expirationDate, buildAudienceType } = build.attributes;
  if (processingState !== 'VALID' || expired !== false || !(Date.parse(expirationDate) > now)) return;
  const attributes = ref => ref && included.get(ref.type + '/' + ref.id);
  const related = key => attributes(build.relationships[key]?.data);
  if (related('preReleaseVersion')?.platform !== 'IOS') return;
  const detail = related('buildBetaDetail');
  const groups = build.relationships.betaGroups?.data?.map(attributes) ?? [];
  const internal = detail?.internalBuildState === 'IN_BETA_TESTING' &&
    groups.some(g => g?.isInternalGroup === true && g.hasAccessToAllBuilds === true);
  if (internal && buildAudienceType === 'INTERNAL_ONLY') return 'iosInternal';
  // Apple can distribute to the automatic internal group before another
  // build clears review. Use only the short-lived offer for these builds,
  // since the same build number can later reach external testers.
  if (internal && buildAudienceType === 'APP_STORE_ELIGIBLE' && Date.parse(build.attributes.uploadedDate) < now) {
    const waiting = ['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW'].includes(detail.externalBuildState) &&
      ['WAITING_FOR_REVIEW', 'IN_REVIEW'].includes(related('betaAppReviewSubmission')?.betaReviewState);
    const unsubmitted = detail.externalBuildState === 'READY_FOR_BETA_SUBMISSION' &&
      build.relationships.betaAppReviewSubmission?.data === null && groups.every(g => g?.isInternalGroup === true);
    if (waiting || unsubmitted) return 'review';
  }
  if (buildAudienceType === 'APP_STORE_ELIGIBLE' && detail?.externalBuildState === 'IN_BETA_TESTING' &&
      related('betaAppReviewSubmission')?.betaReviewState === 'APPROVED' &&
      link && groups.some(g => publicGroup(g, link))) {
    return 'ios';
  }
}

const ios = app => ({ 'filter[app]': app, 'filter[preReleaseVersion.platform]': 'IOS' });
const isBuild = n => /^[1-9]\d*$/.test(n) && Number(n) <= 2_100_000_000;

// Bulk includes can omit group memberships. List only candidate numbers,
// then use the same exact-build query as the TestFlight status workflow.
async function listVersions(get, app) {
  const query = new URLSearchParams({
    ...ios(app), 'filter[processingState]': 'VALID', 'filter[expired]': 'false',
    'fields[builds]': 'version', limit: '200',
  });
  const visited = new Set();
  const versions = new Set();
  let next = endpoint + '?' + query;
  while (next) {
    const url = new URL(next);
    if (url.origin + url.pathname !== endpoint || url.searchParams.get('filter[app]') !== app ||
        visited.has(url.href)) throw Error('Invalid App Store Connect pagination');
    visited.add(url.href);
    const page = await get(url);
    for (const build of page.data) {
      const version = build.attributes.version;
      if (isBuild(version)) versions.add(Number(version));
    }
    next = page.links?.next;
  }
  return versions;
}

export async function discoverIOS({ request: get, app, link }, now = Date.now(), { latest, current, warn = () => {} } = {}) {
  const versions = await listVersions(get, app);
  // Neither a successful upload nor the existing index proves eligibility.
  // Both are hints for a direct lookup if Apple's listing is behind.
  for (const hint of [latest, current]) if (isBuild(hint)) versions.add(Number(hint));
  const result = {};
  for (const version of [...versions].sort((a, b) => b - a)) {
    if (version < current) break;
    const url = new URL(endpoint);
    url.search = new URLSearchParams({
      ...ios(app), 'filter[version]': String(version),
      include: 'buildBetaDetail,preReleaseVersion,betaGroups,betaAppReviewSubmission',
      'limit[betaGroups]': '50',
    });
    const { data, included = [] } = await get(url);
    // A reused version cannot prove internal-only eligibility.
    if (data.length !== 1 || data[0].attributes.version !== String(version)) continue;
    const records = new Map(included.map(r => [r.type + '/' + r.id, r.attributes]));
    const key = audience(data[0], records, now, link);
    if (key === 'review') {
      const window = [version, Date.parse(data[0].attributes.uploadedDate), now].join(':');
      if (!result.iosReview) result.iosReview = window;
      else if ((result.iosEarlier?.length ?? 0) < 15) (result.iosEarlier ??= []).push(window);
    }
    if (key === 'ios') {
      const days = Math.ceil((Date.parse(data[0].attributes.expirationDate) - now) / 86_400_000);
      if (days <= 14) warn('TestFlight build ' + version + ' expires in ' + days + ' days');
      result.ios = version;
      break;
    }
    // No build in a bulk listing or a missing group is inconclusive. Only
    // trust explicit expiration or a disabled public link on the exact build.
    if (version === current) {
      const { attributes, relationships } = data[0];
      const expired = attributes.expired === true || Date.parse(attributes.expirationDate) <= now;
      const disabled = relationships.betaGroups?.data?.some(ref => {
        const group = records.get(ref.type + '/' + ref.id);
        return group?.publicLinkId && group.publicLinkId === link && group.publicLinkEnabled === false;
      });
      if (expired || disabled) result.withdraw = { ios: version };
    }
    if (key === 'iosInternal') (result.iosInternal ??= []).push(version);
  }
  result.iosInternal?.reverse();
  return result;
}

async function publicBuild() {
  try {
    const response = await fetch('https://updates.peppermessenger.com/releases', {
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const { ios } = await response.json();
      if (isBuild(ios)) return Number(ios);
    }
  } catch { /* Discovery can proceed without the hint. */ }
}

if (import.meta.main) {
  const current = await publicBuild();
  const releases = await discoverIOS(await appleClient(process.env), Date.now(), {
    current, warn: message => console.error('::warning::' + message), latest: process.env.LATEST_IOS_BUILD,
  });
  if (current && !releases.ios && !releases.withdraw) {
    throw Error('TestFlight did not confirm public build ' + current + ' or newer. Check availability before withdrawing it.');
  }
  console.log(JSON.stringify(releases));
}
