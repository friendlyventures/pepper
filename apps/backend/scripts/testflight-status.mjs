import { appleClient, publicGroup } from './apple.mjs';

export async function checkBuild({ app, link, request }, BUILD, { nominate = false, notes } = {}) {
  if (!/^[1-9]\d*$/.test(BUILD)) throw Error('Expected a build number');
  if (!link && nominate) throw Error('Missing Pepper TestFlight public link ID');
  const ios = { 'filter[app]': app, 'filter[preReleaseVersion.platform]': 'IOS' };
  const { data, included = [] } = await request('builds', { ...ios, 'filter[version]': BUILD,
    include: 'buildBetaDetail,preReleaseVersion,betaGroups,betaAppReviewSubmission', 'limit[betaGroups]': '50' });
  if (!data.length) {
    const uploads = await request('apps/' + app + '/buildUploads', {
      'filter[cfBundleVersion]': BUILD, 'filter[platform]': 'IOS', limit: '5',
    });
    for (const upload of uploads.data) {
      const { state, cfBundleVersion } = upload.attributes;
      console.log('Upload', cfBundleVersion, state?.state ?? state);
      for (const error of state?.errors ?? []) console.log(error.code);
      if (['FAILED', 'INVALID'].includes(state?.state ?? state)) throw Error('Apple rejected the upload');
    }
    return 'processing';
  }
  if (data.length !== 1) throw Error('Ambiguous build number');
  const [build] = data;
  const related = rel => {
    const ref = build.relationships[rel]?.data;
    return included.find(r => r.type === ref?.type && r.id === ref.id);
  };
  const release = related('preReleaseVersion');
  if (release?.attributes.platform !== 'IOS') throw Error('Expected an iOS build');
  const { version, processingState, expired, buildAudienceType } = build.attributes;
  const detail = related('buildBetaDetail');
  const { internalBuildState: state, externalBuildState: external, autoNotifyEnabled } = detail?.attributes ?? {};
  console.log('Pepper iOS', version, processingState, state, expired ? 'expired' : 'unexpired');
  const matchesLink = ({ attributes }) => !!link && publicGroup(attributes, link);
  const groups = included.filter(r => r.type === 'betaGroups');
  const audience = groups.find(matchesLink)?.attributes;
  if (audience) console.log('Public link enabled. Tester limit:',
    audience.publicLinkLimitEnabled ? audience.publicLinkLimit : 'no custom limit');
  const assigned = groups.some(matchesLink);
  const review = related('betaAppReviewSubmission')?.attributes.betaReviewState;
  console.log('External', buildAudienceType, external, 'review', review ?? 'none', 'Pepper Public', assigned,
    'auto-notify', autoNotifyEnabled);
  if (version !== BUILD) throw Error('Build number mismatch');
  if (nominate && (expired || processingState === 'INVALID' || processingState === 'FAILED' ||
      review === 'REJECTED' || external === 'BETA_REJECTED')) return 'ineligible';
  if (processingState === 'PROCESSING' || (processingState === 'VALID' && expired === false &&
      ['PROCESSING', 'READY_FOR_BETA_TESTING'].includes(state))) return 'processing';
  if (processingState !== 'VALID' || expired !== false || state !== 'IN_BETA_TESTING') {
    throw Error('Internal testing availability unconfirmed');
  }
  if (!nominate) return 'checked';
  if (buildAudienceType !== 'APP_STORE_ELIGIBLE') throw Error('Internal-only build');
  if (!groups.some(g => g.attributes.isInternalGroup && g.attributes.hasAccessToAllBuilds)) {
    throw Error('Automatic internal group unavailable');
  }
  const waiting = assigned && ['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW'].includes(external);
  if (waiting && autoNotifyEnabled) return 'review';
  if (assigned && external === 'IN_BETA_TESTING' && review === 'APPROVED') return 'public';
  if (!waiting && (!['READY_FOR_BETA_SUBMISSION', 'BETA_APPROVED', 'READY_FOR_BETA_TESTING', 'IN_BETA_TESTING'].includes(external) ||
      (review && review !== 'APPROVED'))) throw Error('Build is not ready for distribution');
  // Auto-notify applies to the entire build. Never change another external group's distribution.
  const membership = build.relationships.betaGroups;
  if (membership?.data?.length !== groups.length || membership.meta?.paging?.total > groups.length ||
      groups.some(g => !g.attributes.isInternalGroup && !matchesLink(g))) throw Error('Unexpected group membership');
  const matches = (await request('apps/' + app + '/betaGroups', { limit: '200' })).data.filter(matchesLink);
  if (matches.length !== 1) throw Error('Expected the existing Pepper Public group');
  const submit = external === 'READY_FOR_BETA_SUBMISSION';
  const relationships = { build: { data: { type: 'builds', id: build.id } } };
  if (submit) {
    const pending = await request('builds', { ...ios, 'filter[preReleaseVersion]': release.id,
      'filter[betaAppReviewSubmission.betaReviewState]': 'WAITING_FOR_REVIEW,IN_REVIEW' });
    if (pending.data.length) return 'busy';
    const whatsNew = notes?.trim();
    if (!whatsNew || whatsNew.length > 4000) throw Error('Supply What to Test (1–4000 characters)');
    const { data } = await request('builds/' + build.id + '/betaBuildLocalizations', { limit: '200' });
    const english = data.find(l => l.attributes.locale === 'en-US');
    const type = 'betaBuildLocalizations';
    if (!english) {
      await request(type, {}, 'POST', { type, attributes: { locale: 'en-US', whatsNew }, relationships });
    } else if (english.attributes.whatsNew !== whatsNew) {
      await request(type + '/' + english.id, {}, 'PATCH', { type, id: english.id, attributes: { whatsNew } });
    }
  }
  if (!autoNotifyEnabled && external !== 'IN_BETA_TESTING') {
    await request('buildBetaDetails/' + detail.id, {}, 'PATCH',
      { type: 'buildBetaDetails', id: detail.id, attributes: { autoNotifyEnabled: true } });
  }
  if (!assigned) {
    await request('builds/' + build.id + '/relationships/betaGroups', {}, 'POST',
      [{ type: 'betaGroups', id: matches[0].id }]);
    console.log('Added build to Pepper Public');
  }
  if (submit) {
    const result = await request('betaAppReviewSubmissions', {}, 'POST', { type: 'betaAppReviewSubmissions', relationships });
    console.log('Submitted for external review', result.data.attributes.betaReviewState);
    return 'review';
  }
  return waiting ? 'review' : 'assigned';
}

if (import.meta.main) {
  const result = await checkBuild(await appleClient(process.env), process.env.BUILD, {
    nominate: process.env.SUBMIT_PUBLIC === 'true', notes: process.env.WHATS_NEW,
  });
  if (result === 'processing') throw Error('Requested iOS build missing or still processing');
  if (result === 'ineligible') throw Error('Cannot submit expired, rejected or invalid build');
  if (result === 'busy') throw Error('Another review is active for this version. Retry after approval.');
}
