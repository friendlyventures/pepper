import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(process.argv[2] || process.env.GITHUB_WORKSPACE || '.');
const source = path.join(workspace, 'apps/desktop/macos/macos');
const result = JSON.parse(readFileSync(0, 'utf8'));

if (!Array.isArray(result.analyzerWarnings)) {
  throw new Error('Xcode result is missing analyzerWarnings');
}

function firstPartyLocation(issue) {
  if (!issue.sourceURL) return '(location unavailable)';
  let file;
  try {
    file = fileURLToPath(issue.sourceURL);
  } catch {
    return '(invalid location)';
  }
  if (!file.startsWith(`${source}${path.sep}`)) return null;
  const relative = path.relative(source, file);
  if (relative.startsWith(`Pods${path.sep}`) || relative.startsWith(`build${path.sep}`)) {
    return null;
  }
  return relative;
}

const firstParty = result.analyzerWarnings.flatMap((issue) => {
  const location = firstPartyLocation(issue);
  return location === null ? [] : [`${location}: ${issue.message}`];
});

console.log(`Xcode analyzer: ${result.analyzerWarnings.length} findings, ${firstParty.length} in Pepper source`);
for (const finding of firstParty) console.error(finding);
if (firstParty.length > 0) process.exitCode = 1;
