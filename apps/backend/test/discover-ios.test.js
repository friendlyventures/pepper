import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyAppleApp } from '../scripts/apple.mjs';
import { discoverIOS as discover } from '../scripts/discover-ios.mjs';

const now = Date.parse('2026-12-24T12:00Z');
const internal = { isInternalGroup: true, hasAccessToAllBuilds: true };
const publicGroup = { isInternalGroup: false, publicLinkEnabled: true, publicLinkId: 'testLink' };

const app = '1111111111';
const discoverIOS = (request, ...args) => discover({ app, request, link: publicGroup.publicLinkId }, ...args);

test('only the configured Pepper App Store record is eligible for distribution', async () => {
  const lookup = bundleId => async path => {
    assert.equal(path, 'apps/' + app);
    return { data: { id: app, attributes: { bundleId } } };
  };
  await assert.rejects(verifyAppleApp(lookup('com.friendlyventures.pepper'), ''), /Missing/);
  await assert.rejects(verifyAppleApp(lookup('com.friendlyventures.other'), app), /does not match/);
  await verifyAppleApp(lookup('com.friendlyventures.pepper'), app);
  assert.deepEqual(await discover({ app, request: async () => builds([12]) }, now), {});
});

function exact(url, entries) {
  return builds(...entries.filter(([version]) => String(version) === url.searchParams.get('filter[version]')));
}

function builds(...entries) {
  const included = [];
  const data = entries.map(([version, options = {}], i) => {
    const { group = publicGroup, review = 'APPROVED', platform = 'IOS', testing = 'IN_BETA_TESTING',
      buildAudienceType = 'APP_STORE_ELIGIBLE', ...attributes } = options;
    function include(type, values) {
      const ref = { id: String(i), type };
      included.push({ ...ref, attributes: values });
      return ref;
    }
    return {
      attributes: { version: String(version), buildAudienceType, processingState: 'VALID',
        expired: false, expirationDate: '2027-01-01T12:00Z', ...attributes },
      relationships: {
        preReleaseVersion: { data: include('preReleaseVersions', { platform }) },
        buildBetaDetail: { data: include('buildBetaDetails', {
          internalBuildState: 'IN_BETA_TESTING', externalBuildState: testing,
        }) },
        betaAppReviewSubmission: { data: review === null ? null : include('betaAppReviewSubmissions', { betaReviewState: review }) },
        betaGroups: { data: [include('betaGroups', group)] },
      },
    };
  });
  return { data, included };
}

test('only a released, approved iOS build assigned to Pepper Public reaches public testers', async () => {
  const entries = [[149], [151, { testing: 'READY_FOR_BETA_SUBMISSION' }],
    [152, { review: 'WAITING_FOR_REVIEW' }], [153, { group: { ...publicGroup, publicLinkId: 'other' } }],
    [154, { group: { ...publicGroup, publicLinkEnabled: false } }], [155, { expired: true }],
    [156, { expirationDate: '2026-12-24T12:00Z' }], [157, { platform: 'MAC_OS' }],
    [158, { processingState: 'PROCESSING' }], [159, { group: internal }]];
  assert.deepEqual(await discoverIOS(async url => url.searchParams.has('filter[version]') ?
    exact(url, entries) : builds(...entries), now), { ios: 149 });
});

test('pending review is evidence of initial internal access, never a public offer or permanent internal-only build', async () => {
  const pending = { group: internal, testing: 'WAITING_FOR_BETA_REVIEW', review: 'WAITING_FOR_REVIEW',
    uploadedDate: new Date(now - 3600_000).toISOString() };
  const entries = [[7, { buildAudienceType: 'INTERNAL_ONLY', group: internal }], [4, pending],
    [5, { ...pending, group: publicGroup }], [6, { ...pending, review: 'REJECTED' }]];
  const get = async url => url.searchParams.has('filter[version]') ? exact(url, entries) : builds(...entries);
  assert.deepEqual(await discoverIOS(get, now), { iosInternal: [7], iosReview: '4:' + (now - 3600_000) + ':' + now });
  entries[1] = [4];
  assert.deepEqual(await discoverIOS(get, now), { iosInternal: [7], ios: 4 });
});

test('a later internal rollout can be installed while an older build is in external review', async () => {
  const uploadedDate = new Date(now - 3600_000).toISOString();
  const ready = { uploadedDate, testing: 'READY_FOR_BETA_SUBMISSION', group: internal, review: null };
  const entries = [[4, { ...ready, testing: 'WAITING_FOR_BETA_REVIEW', review: 'WAITING_FOR_REVIEW' }],
    [8, { buildAudienceType: 'INTERNAL_ONLY', group: internal }], [9, ready],
    [10, { ...ready, group: publicGroup }], [11, { ...ready, review: 'REJECTED' }],
    [12, { ...ready, processingState: 'PROCESSING' }]];
  const get = async url => url.searchParams.has('filter[version]') ? exact(url, entries) : builds(...entries);
  assert.deepEqual(await discoverIOS(get, now), { iosInternal: [8], iosReview: '9:' + (now - 3600_000) + ':' + now,
    iosEarlier: ['4:' + (now - 3600_000) + ':' + now] });
});

test('follow pagination and separate internal-only automatic distribution from public and ambiguous builds', async () => {
  const only = { buildAudienceType: 'INTERNAL_ONLY', group: internal };
  const first = [[151, only], [147], [154, only], [152, { ...only, group: publicGroup }],
    [153, { ...only, group: { ...internal, hasAccessToAllBuilds: false } }]];
  const second = [[140, only], [154], [149], [150, only]];
  const result = await discoverIOS(async url => {
    if (url.searchParams.has('filter[version]')) return exact(url, [...first, ...second]);
    if (url.searchParams.get('cursor') === '2') return builds(...second);
    return { ...builds(...first), links: { next: url.href + '&cursor=2' } };
  }, now);
  assert.deepEqual(result, { ios: 149, iosInternal: [150, 151] });
});

test('recheck missing builds individually without trusting the upload or falling back to an older offer', async () => {
  const queried = [];
  const lookup = async url => {
    const version = url.searchParams.get('filter[version]');
    if (!version) return { data: [{ attributes: { version: '128' } }] };
    queried.push(version);
    return exact(url, [[128], [149], [150, { review: 'WAITING_FOR_REVIEW' }]]);
  };
  assert.deepEqual(await discoverIOS(lookup, now, { latest: '150', current: 149 }), { ios: 149 });
  assert.deepEqual(queried, ['150', '149']);
  assert.deepEqual(await discoverIOS(lookup, now, { current: 150 }), {});
  assert.deepEqual(await discoverIOS(lookup, now, { latest: '149' }), { ios: 149 });
});

test('reject unexpected pagination before sending another authenticated request', async () => {
  let calls = 0;
  await assert.rejects(discoverIOS(async () => {
    calls++;
    return { ...builds([149]), links: { next: 'https://example.org/v1/builds' } };
  }, now), /pagination/);
  assert.equal(calls, 1);
});

test('only exact expiry or disabled public link withdraws the current build', async () => {
  const warnings = [];
  const check = (...entries) => discoverIOS(async url => exact(url, entries), now, {
    current: 150, warn: message => warnings.push(message),
  });
  assert.deepEqual(await check(), {});
  assert.deepEqual(await check([150, { expired: true }]), { withdraw: { ios: 150 } });
  assert.deepEqual(await check([150, { group: { ...publicGroup, publicLinkEnabled: false } }]),
    { withdraw: { ios: 150 } });
  assert.deepEqual(await check([150, { group: { ...publicGroup, publicLinkId: 'other' } }]), {});
  assert.deepEqual(await check([150]), { ios: 150 });
  assert.match(warnings[0], /expires in 8 days/);
});
