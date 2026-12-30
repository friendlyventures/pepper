import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { downloads } from '../src/publicConfig.js';

const origin = 'https://peppermessenger.com';
const page = path => worker.fetch(new Request(origin + path), {});

test('Linux downloads use reviewed package and repository data only', async () => {
  const saved = downloads.linux;
  const release = {
    version: '1.1.1', glibc: '2.39', appImageSha256: 'a'.repeat(64), debSha256: 'b'.repeat(64),
    aptKeySha256: 'c'.repeat(64), nix: true,
  };
  try {
    for (const invalid of [null, { ...release, version: '1.1.1?x' }, { ...release, debSha256: '' }, { ...release, glibc: '' }]) {
      downloads.linux = invalid;
      assert.equal((await page('/get/linux')).status, 404);
      assert.doesNotMatch(await (await page('/download')).text(), /get\/linux/);
    }
    downloads.linux = { ...release, aptKeySha256: '$(echo unknown)', nix: false };
    const limited = await (await page('/get/linux')).text();
    assert.doesNotMatch(limited, /pepper\.sources|sudo|nix run|echo unknown/);
    assert.match(limited, /Download AppImage/);

    downloads.linux = release;
    for (const path of ['/download', '/invited']) {
      assert.match(await (await page(path)).text(), /id="linux" href="\/get\/linux"/);
    }
    const response = await page('/get/linux');
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    const html = await response.text();
    const base = 'https://github.com/friendlyventures/pepper-linux/releases/download/v1.1.1/';
    assert.ok(html.includes(base + 'Pepper-1.1.1-amd64.AppImage'));
    assert.ok(html.includes(base + 'pepper_1.1.1_amd64.deb'));
    assert.ok(html.includes('glibc 2.39'));
    assert.ok(html.includes(release.aptKeySha256 + '  $key" | sha256sum -c -'));
    assert.ok(html.includes('Signed-By: /etc/apt/keyrings/pepper-archive-keyring.gpg'));
    assert.match(html, /sudo apt-get install pepper-messenger\n/);
    assert.doesNotMatch(html, /sudo apt-get install pepper\s/);
    assert.ok(html.includes('nix run github:friendlyventures/pepper#pepper'));
    assert.equal((await page('/get/linux?distro=ubuntu')).status, 404);
  } finally {
    downloads.linux = saved;
  }
});

test('the homepage defers video loading and private links omit its assets and share image', async () => {
  const root = await page('/');
  assert.match(root.headers.get('content-security-policy'), /media-src 'self'/);
  const home = await root.text();
  assert.match(home, /property="og:image" content="https:\/\/peppermessenger\.com\/site\//);
  assert.match(home, /href="\/setup"/);
  assert.match(home, /href="\/download"/);
  assert.match(home, /href="#watch"/);
  assert.match(home, /id="watch"/);
  assert.match(home, /href="\/site\/overview\.mp4"/);
  assert.match(home, /<video[^>]+preload="none"/);
  assert.doesNotMatch(home, /<video[^>]+src=|<source |<script[^>]+src="https?:/);
  for (const path of ['/pair', '/invite', '/connect', '/bot', '/contact']) {
    const response = await page(path);
    assert.doesNotMatch(response.headers.get('content-security-policy'), /font-src|media-src/);
    assert.doesNotMatch(await response.text(), /og:image|(?:src|href)="\/site\//);
  }
});

test('the movie supports player probes and seeks across multiple asset chunks', async () => {
  const env = { SITE: { fetch(request) {
    assert.equal(request.url, origin + '/overview.mp4');
    const body = new ReadableStream({
      start(controller) {
        for (const s of ['01', '23', '45', '67', '89']) controller.enqueue(new TextEncoder().encode(s));
        controller.close();
      },
    });
    return new Response(body, { headers: { 'Content-Length': '10', 'Content-Type': 'video/mp4' } });
  } } };
  const url = origin + '/site/overview.mp4';
  const seek = range => worker.fetch(new Request(url, { headers: { Range: 'bytes=' + range } }), env);
  for (const [range, expected, content] of [
    ['0-1', '0-1', '01'], ['5-8', '5-8', '5678'], ['-2', '8-9', '89'], ['7-', '7-9', '789'],
  ]) {
    const response = await seek(range);
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('Content-Range'), 'bytes ' + expected + '/10');
    assert.equal(await response.text(), content);
  }
  assert.equal((await seek('10-')).status, 416);
  assert.equal((await worker.fetch(new Request(url + '?secret=1'), env)).status, 404);
  assert.equal((await worker.fetch(new Request(origin + '/overview.mp4'), env)).status, 404);
  assert.equal((await worker.fetch(new Request(url.replace('://', '://updates.')), env)).status, 404);
});
