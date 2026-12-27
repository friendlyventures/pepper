import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { appleClient } from './apple.mjs';
import { checkBuild } from './testflight-status.mjs';

// Only uploads explicitly released through the trusted iOS workflow count.
// Start with the first build carrying its own testing notes. Build 12 was
// already released to the public group before automatic nomination began.
export function queue(runs, current, jobs) {
  if (!Number.isSafeInteger(current) || current <= 0) throw Error('Missing verified public baseline');
  return runs.filter(run => run.number >= 13 && run.number > current &&
    jobs(run.databaseId).some(job => job.conclusion === 'success' && job.steps.some(step =>
      step.name === 'Sign and upload to TestFlight' && step.conclusion === 'success')))
    .map(run => run.number).sort((a, b) => a - b);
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
  const runs = gh('run', 'list', '--workflow', 'ios.yml', '--branch', 'main', '--event', 'workflow_dispatch',
    '--status', 'success', '--limit', '100', '--json', 'number,databaseId,headSha');
  const numbers = queue(runs, ios, id => gh('run', 'view', String(id), '--json', 'jobs').jobs);
  if (numbers.length) {
    const client = await appleClient(process.env);
    // A later release may have changed What to Test while Apple was processing this upload.
    const notes = new Map();
    const pending = await nominate(numbers, number => {
      if (!notes.has(number)) {
        const { headSha } = runs.find(run => run.number === number);
        const file = gh('api', 'repos/{owner}/{repo}/contents/apps/mobile/TESTFLIGHT.md?ref=' + headSha);
        notes.set(number, Buffer.from(file.content, 'base64').toString('utf8'));
      }
      return checkBuild(client, String(number), { nominate: true, notes: notes.get(number) });
    });
    const fresh = Number(process.env.NEW_UPLOAD);
    if (pending && pending <= fresh && numbers.includes(fresh) && process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, 'pending=true\n');
    }
  }
}
