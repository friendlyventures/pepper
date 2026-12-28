import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appleClient } from './apple.mjs';
import { checkBuild } from './testflight-status.mjs';

const OPS_REPOSITORY = 'friendlyventures/pepper-ops';
const SOURCE_ID = 1514285265;

export function releaseMetadata(value, runId) {
  if (value?.schema !== 1 || value.source_repository_id !== SOURCE_ID ||
      !['friendlyventures/pepper-source', 'friendlyventures/pepper'].includes(value.source_repo) ||
      !/^[0-9a-f]{40}$/.test(value.source_sha ?? '') ||
      !/^[1-9]\d*$/.test(value.build_number ?? '') ||
      !/^[0-9a-f]{64}$/.test(value.notes_sha256 ?? '') ||
      !Number.isSafeInteger(value.run_id) || value.run_id !== runId) {
    throw Error('Invalid hosted iOS release metadata');
  }
  const build = Number(value.build_number);
  if (!Number.isSafeInteger(build)) throw Error('Invalid hosted iOS build number');
  return { ...value, build };
}

// Only successful uploads with immutable metadata enter the queue. The ops
// workflow run number is not the App Store build number.
export function queue(runs, current, jobs, metadataFor) {
  if (!Number.isSafeInteger(current) || current <= 0) throw Error('Missing verified public baseline');
  const releases = runs.filter(run => jobs(run.databaseId).some(job =>
    job.conclusion === 'success' && job.steps.some(step =>
      step.name === 'Sign and upload to TestFlight' && step.conclusion === 'success')))
    .map(run => releaseMetadata(metadataFor(run.databaseId), run.databaseId))
    .filter(release => release.build >= 13 && release.build > current)
    .sort((a, b) => a.build - b.build);
  if (releases.some((release, i) => i && release.build === releases[i - 1].build)) {
    throw Error('Duplicate hosted iOS build metadata');
  }
  return releases;
}

export function parseDownloadedMetadata(bytes) {
  if (bytes.length > 4096) throw Error('Oversized hosted iOS release metadata');
  return JSON.parse(bytes.toString('utf8'));
}

function readDownloadedMetadata(file) {
  const fd = openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(4097);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    return parseDownloadedMetadata(bytes.subarray(0, length));
  } finally {
    closeSync(fd);
  }
}

function downloadMetadata(runId) {
  const dir = mkdtempSync(join(tmpdir(), 'pepper-ios-release-'));
  try {
    execFileSync('gh', ['run', 'download', String(runId), '--repo', OPS_REPOSITORY,
      '--name', 'ios-release-metadata', '--dir', dir], { stdio: 'pipe' });
    const file = join(dir, 'ios-release-metadata.json');
    return readDownloadedMetadata(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function verifiedNotes(release, repository, encoded) {
  if (repository?.id !== SOURCE_ID || repository.owner?.id !== 159575147 ||
      repository.private !== false || repository.default_branch !== 'main' ||
      !['friendlyventures/pepper-source', 'friendlyventures/pepper'].includes(repository.full_name)) {
    throw Error('Pepper public source identity changed');
  }
  const bytes = Buffer.from(encoded.replace(/\s/g, ''), 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== release.notes_sha256) {
    throw Error('TestFlight notes differ from the verified upload');
  }
  return bytes.toString('utf8');
}

export async function nominate(numbers, check) {
  for (const number of numbers) {
    // Check once per pass. A pending review must not block publishing the
    // current internal offer or tie up the signing runner between checks.
    const result = await check(number);
    console.log('Pepper Public', number, result);
    if (result === 'ineligible') {
      console.warn('::warning::Skipping expired, rejected or invalid iOS build ' + number);
      continue;
    }
    if (result === 'processing') console.warn('::warning::Waiting for Apple to process build ' + number);
    if (result !== 'public') return number;
  }
}

if (import.meta.main) {
  const gh = (...args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8' }));
  const index = await fetch('https://updates.peppermessenger.com/releases', {
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!index.ok) throw Error('Cannot verify published TestFlight baseline');
  const { ios } = await index.json();
  const runs = gh('run', 'list', '--repo', OPS_REPOSITORY, '--workflow', 'ios.yml', '--branch', 'main', '--event', 'workflow_dispatch',
    '--status', 'success', '--limit', '100', '--json', 'databaseId');
  const releases = queue(runs, ios, id => gh('run', 'view', String(id), '--repo', OPS_REPOSITORY, '--json', 'jobs').jobs,
    downloadMetadata);
  if (releases.length) {
    const repository = gh('api', 'repositories/' + SOURCE_ID);
    const client = await appleClient(process.env);
    const notes = new Map();
    await nominate(releases.map(release => release.build), number => {
      if (!notes.has(number)) {
        const release = releases.find(candidate => candidate.build === number);
        const file = gh('api', 'repos/' + repository.full_name +
          '/contents/apps/mobile/TESTFLIGHT.md?ref=' + release.source_sha);
        notes.set(number, verifiedNotes(release, repository, file.content));
      }
      return checkBuild(client, String(number), { nominate: true, notes: notes.get(number) });
    });
  }
}
