// Post-deploy check only. CI validates the next site revision offline.
import assert from 'node:assert/strict';
import { readReleases } from '../../mobile/releases.ts';
import { releases } from '../src/changelogData.js';
import { changelogFeed } from '../src/changelogFeed.js';
import { availableDownloads, downloads } from '../src/publicConfig.js';
import { linuxPage } from '../src/linux.js';

async function read(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, url);
  return response.text();
}

const site = 'https://peppermessenger.com';
const [index, rss, page, apps, node, download] = await Promise.all([
  read('https://updates.peppermessenger.com/releases'),
  ...['/changelog.xml', '/changelog', '/changelog/apps', '/changelog/node', '/download'].map(path => read(site + path)),
]);
assert(rss.trim() === changelogFeed().trim(), 'Live RSS differs from this checkout');
const current = readReleases(JSON.parse(index));
assert(current?.node, 'No verified node version in the public release index');
for (const [platform, version] of Object.entries({
  node: current.node, ios: current.ios, android: current.android,
  mac: downloads.mac.version, windows: downloads.windows.version, linux: downloads.linux?.version,
})) {
  if (!version) continue;
  const item = releases.find(({ builds }) => {
    const label = builds[platform];
    return typeof version === 'number' ? label?.split(' ').at(-1) === String(version) : label === version;
  });
  assert(item, 'Missing changelog entry for ' + platform + ' ' + version);
  if (platform === 'mac' || platform === 'windows') assert(download.includes(downloads[platform].url), platform);
  if (platform === 'linux') {
    assert(download.includes('href="/get/linux"'), 'Missing Linux download link');
    const linux = await read(site + '/get/linux');
    assert(linux.includes(linuxPage(availableDownloads().linux)), 'Live Linux instructions differ from this checkout');
  }
}
for (const { id, builds } of releases) {
  const anchor = 'id="' + id + '"';
  assert(page.includes(anchor) && (builds.node ? node : apps).includes(anchor), 'Missing live entry: ' + id);
}
console.log('Verified the release index, desktop downloads, RSS and', releases.length, 'entries on', site + '/changelog');
