import assert from 'node:assert/strict';
import test from 'node:test';
import { releases } from '../src/changelogData.js';
import { availableDownloads, downloads } from '../src/publicConfig.js';
import { publicSite } from '../src/site.js';

const origin = 'https://peppermessenger.com';
const get = path => publicSite(new Request(origin + path));

test('published entries have stable links, dates, platform scope and current desktop builds', () => {
  const ids = new Set();
  let previous = '9999-12-31';
  for (const { id, date, builds, changes } of releases) {
    assert.match(id, /^[a-z][a-z0-9-]*$/);
    assert(!ids.has(id), 'Duplicate changelog link: ' + id);
    ids.add(id);
    assert.equal(new Date(date).toISOString().slice(0, 10), date);
    assert(date <= previous, 'Changelog out of order: ' + id);
    previous = date;
    assert(Object.keys(builds).length > 0);
    if (builds.node) assert.deepEqual(Object.keys(builds), ['node']);
    for (const [key, version] of Object.entries(builds)) {
      assert(['mac', 'windows', 'linux', 'ios', 'android', 'node'].includes(key), key);
      assert(version.trim().length > 0);
    }
    assert(changes.length && changes.every(line => line.trim()), id);
  }
  if (downloads.linux) assert(availableDownloads().linux, 'Missing Linux downloads for the published release');
  for (const key of ['mac', 'windows', 'linux']) {
    if (key === 'linux' && !downloads.linux) continue;
    assert(releases.some(item => item.builds[key] === downloads[key].version),
      'Add the release notes for ' + key + ' ' + downloads[key].version);
  }
});

test('the archive and filters retain permalinks without store access', async () => {
  const [all, apps, node, old] = await Promise.all(
    ['/changelog', '/changelog/apps', '/changelog/node', '/release-notes'].map(async path => {
      const response = await get(path);
      assert.equal(response.status, 200, path);
      return response.text();
    }));
  for (const { id, builds } of releases) {
    const target = 'id="' + id + '"';
    assert(all.includes(target) && old.includes(target), id);
    assert.equal(node.includes(target), Boolean(builds.node), id);
    assert.equal(apps.includes(target), !builds.node, id);
  }
  assert.equal((await get('/changelog/unknown')).status, 404);
});

test('RSS items link to the release, including when multiple builds ship on one day', async () => {
  const response = await get('/changelog.xml');
  assert.match(response.headers.get('content-type'), /^application\/rss\+xml/);
  const xml = await response.text();
  const guids = [...xml.matchAll(/<guid>([^<]+)<\/guid>/g)].map(match => match[1]);
  assert.deepEqual(guids, releases.slice(0, 50).map(({ id }) => origin + '/changelog#' + id));
});
