'use strict';

// Run manually on the signing Mac after review. CI never publishes a draft.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { version } = require('../package.json');
const tag = 'v' + version;
const target = 'friendlyventures/pepper-windows';
const verify = mode => execFileSync(process.execPath, [path.join(__dirname, 'verify-release.cjs'), mode], { stdio: 'inherit' });

if (process.argv.length !== 3 || process.argv[2] !== tag) throw new Error('Pass the exact reviewed release tag as the only argument');
const draft = execFileSync('gh', ['release', 'view', tag, '-R', target, '--json', 'isDraft', '--jq', '.isDraft'],
  { encoding: 'utf8' });
if (draft.trim() !== 'true') throw new Error('Expected a draft release');
verify('--draft');
execFileSync('gh', ['release', 'edit', tag, '-R', target, '--draft=false', '--latest'], { stdio: 'inherit' });
console.log('Published ' + tag + '. Scheduled release checks will retry verification if propagation is delayed.');
verify('--public');
execFileSync('gh', ['workflow', 'run', 'release-feed.yml', '-R', 'friendlyventures/pepper', '--ref', 'main', '-f', 'check_play=false'],
  { stdio: 'inherit' });
