import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBuild } from '../scripts/testflight-status.mjs';
import { queue, nominate, parseDownloadedMetadata, releaseMetadata, verifiedNotes } from '../scripts/nominate-ios.mjs';
import { createHash } from 'node:crypto';

test('only successful, signed uploads enter the queue, in order, once eligible', () => {
  const runs = [15, 14, 13, 12, 9].map(build => ({ number: build + 100, databaseId: build + 1000 }));
  const jobs = id => [{ conclusion: 'success', steps: [
    { name: 'Sign and upload to TestFlight', conclusion: id === 1014 ? 'skipped' : 'success' },
  ] }];
  const metadata = id => ({ schema: 1, source_repository_id: 1514285265,
    source_repo: 'friendlyventures/pepper-source', source_sha: 'a'.repeat(40),
    build_number: String(id - 1000), run_id: id, notes_sha256: 'b'.repeat(64) });
  assert.deepEqual(queue(runs, 4, jobs, metadata).map(release => release.build), [13, 15]);
  assert.deepEqual(queue(runs, 13, jobs, metadata).map(release => release.build), [15]);
  assert.throws(() => queue(runs, 4, jobs, id => ({ ...metadata(id), run_id: id + 1 })),
    /Invalid hosted iOS release metadata/);
});

test('hosted iOS metadata is parsed only within its byte limit', () => {
  assert.deepEqual(parseDownloadedMetadata(Buffer.from('{"schema":1}')), { schema: 1 });
  assert.throws(() => parseDownloadedMetadata(Buffer.alloc(4097)), /Oversized hosted iOS release metadata/);
});

test('hosted nomination uses an immutable public source commit and exact upload notes', () => {
  const notes = 'Test a new conversation.\n';
  const metadata = releaseMetadata({ schema: 1, source_repository_id: 1514285265,
    source_repo: 'friendlyventures/pepper', source_sha: 'a'.repeat(40), build_number: '420',
    run_id: 345, notes_sha256: createHash('sha256').update(notes).digest('hex') }, 345);
  const repository = { id: 1514285265, owner: { id: 159575147 }, private: false,
    default_branch: 'main', full_name: 'friendlyventures/pepper' };
  assert.equal(metadata.build, 420);
  assert.equal(verifiedNotes(metadata, repository, Buffer.from(notes).toString('base64')), notes);
  assert.throws(() => verifiedNotes(metadata, repository, Buffer.from('different').toString('base64')),
    /notes differ/);
  assert.throws(() => verifiedNotes(metadata, { ...repository, id: 1 }, Buffer.from(notes).toString('base64')),
    /source identity changed/);
});

test('yield the runner during processing and review, then skip a rejected build', async () => {
  const seen = [];
  const check = async n => {
    seen.push(n);
    return ['processing', 'busy', 'review', 'ineligible', 'review', 'public'][seen.length - 1];
  };
  const run = () => nominate([12, 13], check);
  assert.equal(await run(), 12);
  assert.deepEqual(seen, [12]);
  assert.equal(await run(), 12);
  assert.equal(await run(), 12);
  assert.equal(await run(), 13);
  assert.equal(await nominate([13], check), undefined);
  assert.deepEqual(seen, [12, 12, 12, 12, 13, 13]);
});

function apple({ assigned = false, other = false, waiting = false, pending = false } = {}) {
  const writes = [];
  const group = { id: 'public', type: 'betaGroups', attributes: {
    isInternalGroup: false, publicLinkEnabled: true, publicLinkId: 'testLink',
  } };
  const groups = [{ type: 'betaGroups', id: 'internal', attributes: { isInternalGroup: true, hasAccessToAllBuilds: true } }];
  if (assigned) groups.push(group);
  if (other) groups.push({ type: 'betaGroups', id: 'other', attributes: { isInternalGroup: false } });
  const release = { id: 'v', type: 'preReleaseVersions', attributes: { platform: 'IOS' } };
  const detail = { id: 'd', type: 'buildBetaDetails', attributes: { internalBuildState: 'IN_BETA_TESTING',
    externalBuildState: waiting ? 'WAITING_FOR_BETA_REVIEW' : 'READY_FOR_BETA_SUBMISSION',
    autoNotifyEnabled: waiting } };
  async function request(path, query, method, data) {
    if (method) {
      writes.push([path, data]);
      return { data: { attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } } };
    }
    if (path === 'builds' && query['filter[version]']) {
      return { data: [{ id: 'b', attributes: { version: '12', processingState: 'VALID',
        expired: false, buildAudienceType: 'APP_STORE_ELIGIBLE' },
        relationships: { buildBetaDetail: { data: detail }, preReleaseVersion: { data: release },
          betaGroups: { data: groups } } }], included: [release, detail, ...groups] };
    }
    if (path === 'apps/a/betaGroups') return { data: [group] };
    if (path === 'builds') return { data: pending ? [{}] : [] };
    if (path.endsWith('/betaBuildLocalizations')) return { data: [] };
    throw Error(path);
  }
  return { writes, submit: () => checkBuild({ app: 'a', link: 'testLink', request }, '12',
    { nominate: true, notes: 'Test a new conversation.' }) };
}

test('attach only Pepper Public, enable notification, and submit once', async () => {
  const a = apple();
  assert.equal(await a.submit(), 'review');
  assert.deepEqual(a.writes.map(([path]) => path), ['betaBuildLocalizations', 'buildBetaDetails/d',
    'builds/b/relationships/betaGroups', 'betaAppReviewSubmissions']);
  assert.deepEqual(a.writes[2][1], [{ type: 'betaGroups', id: 'public' }]);
  const retry = apple({ assigned: true, waiting: true });
  assert.equal(await retry.submit(), 'review');
  assert.deepEqual(retry.writes, []);
});

test('never change another audience or an occupied review slot', async () => {
  const other = apple({ other: true });
  await assert.rejects(other.submit(), /Unexpected group/);
  assert.deepEqual(other.writes, []);
  const busy = apple({ pending: true });
  assert.equal(await busy.submit(), 'busy');
  assert.deepEqual(busy.writes, []);
});
