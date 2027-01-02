import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import worker from '../src/index.js';
import { downloads } from '../src/publicConfig.js';

const origin = 'https://peppermessenger.com';
const page = path => worker.fetch(new Request(origin + path), {});
const media = { SITE: { fetch(request) {
  const path = new URL(request.url).pathname;
  return new Response(readFileSync(new URL('../site-media' + path, import.meta.url)));
} } };

test('Apps and Bots links resolve across the guides without exposing private bot links', async () => {
  const docs = new Map();
  for (const path of ['/apps', '/bots', '/bots/start', '/bots/apps', '/bots/reference']) {
    const response = await page(path);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.doesNotMatch(html, /src="\/contact.js"/);
    assert.doesNotMatch(html, /Scout|Pine Loop|Bridge Trail|trail-guide\.zip/i);
    docs.set(path, html);
    assert.equal((await page(path + '/')).headers.get('location'), origin + path);
    assert.equal((await page(path + '?token=example')).status, 404);
  }
  for (const [path, html] of docs) {
    for (const [, href] of html.matchAll(/<a [^>]*href="([^"]+)"/g)) {
      const target = new URL(href, origin + path);
      if (target.origin !== origin || !(target.pathname === '/apps' || target.pathname.startsWith('/bots')) || !target.hash) continue;
      assert.ok(docs.get(target.pathname)?.includes(`id="${target.hash.slice(1)}"`), href);
    }
  }
  const privateLink = await (await page('/bot')).text();
  assert.match(privateLink, /noindex,nofollow/);
  assert.doesNotMatch(privateLink, /\/site\/bots\.js/);
});

test('each gallery loads only its own demos, keeping private links isolated', async () => {
  const guide = await (await page('/bots/start')).text();
  const privateLink = await (await page('/bot')).text();
  const demos = { '/apps': ['showcase'], '/bots': ['parcel', 'tally', 'ha'] };
  for (const [path, examples] of Object.entries(demos)) {
    const response = await page(path);
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    const html = await response.text();
    const assets = new Set([...html.matchAll(/(?:src|href)="(\/site\/[\w.-]+)"/g)].map(m => m[1]));
    for (const asset of assets) {
      const result = await worker.fetch(new Request(origin + asset), media);
      assert.equal(result.status, 200, asset);
      assert.ok((await result.arrayBuffer()).byteLength > 0, asset);
      assert.ok(!privateLink.includes(asset), asset);
      if (!asset.startsWith('/site/bots.')) assert.ok(!guide.includes(asset), asset);
    }
    for (const name of Object.values(demos).flat()) {
      assert.equal(assets.has('/site/' + name + '.js'), examples.includes(name));
      assert.equal(assets.has('/site/' + name + '.css'), examples.includes(name));
    }
  }
});

test('the SDK guide links to the public examples and leaves the interactive demo off the documentation pages', async () => {
  const guide = await (await page('/bots/apps')).text();
  const reference = await (await page('/bots/reference')).text();
  const source = 'https://github.com/friendlyventures/pepper/blob/main/';
  for (const file of ['studio.py', 'pepper_ui.py', 'bot.py']) {
    assert.ok((guide + reference).includes(source + 'examples/bots/python/' + file), file);
  }
  for (const name of ['gear', 'gear-pack', 'home', 'home-active']) {
    assert.ok((guide + reference).includes(source + 'docs/bots/v1/fixtures/' + name + '.json'), name);
  }
  assert.match(reference, /id="pack"/);
  assert.match(reference, /ui\.packs\.v1/);
  assert.ok(!guide.includes('/site/bushel.js'));
  assert.ok(!reference.includes('/site/bushel.js'));
});

test('the downloadable Basket script matches the source readers can review before running', async () => {
  assert.equal((await page('/bots/scout.py')).status, 200);
  const response = await page('/bots/basket.py');
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const guide = await (await page('/bots/apps')).text();
  const [, sample] = guide.match(/<code class="language-python">([\s\S]*?)<\/code>/);
  const escaped = (await response.text()).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const unstyled = sample.replaceAll('<span class="lit">', '').replaceAll('<span class="str">', '')
    .replaceAll('<span class="key">', '').replaceAll('</span>', '');
  assert.equal(escaped, unstyled + '\n');
});

test('site pages advertise the Pepper mark and direct favicon probes return cacheable icons', async () => {
  for (const path of ['/', '/get/linux', '/pair']) {
    const html = await (await page(path)).text();
    assert.match(html, /rel="icon" href="\/favicon\.ico"/);
    assert.match(html, /rel="icon" href="\/mark\.svg"/);
    assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
  }
  for (const [path, type] of [['/favicon.ico', 'image/x-icon'], ['/apple-touch-icon.png', 'image/png'], ['/mark.svg', 'image/svg+xml']]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await worker.fetch(new Request(origin + path, { method }), media);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type').split(';')[0], type);
      assert.match(response.headers.get('cache-control'), /public, max-age=[1-9]/);
      if (method === 'HEAD') assert.equal(response.body, null);
      else assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
  }
});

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

test('capabilities and starter guides precede the showcase, with seekable local tours', async () => {
  const home = await (await page('/')).text();
  assert.ok(home.indexOf('id="tour"') < home.indexOf('id="discover"'));
  assert.match(home, /Shared <em>apps<\/em>/);
  assert.match(home, /Interactive <em>bots<\/em>/);
  assert.match(home, /class="groceries"/);
  assert.match(home, /id="ha"/);
  assert.match(home, /aria-pressed="true">Text message/);
  assert.doesNotMatch(home, /class="try-view"|\/site\/(?:try|showcase|parcel|tally)\.js/);
  for (const asset of ['ha.css', 'ha.js', 'bushel.js', 'examples.css']) {
    assert.ok(home.includes('/site/' + asset), asset);
  }
  for (const [path, names] of [['/apps', ['bushel', 'rss']], ['/bots', ['parcel', 'tally', 'home']]]) {
    const response = await page(path);
    assert.match(response.headers.get('content-security-policy'), /media-src 'self'/);
    const html = await response.text();
    if (path === '/bots') assert.match(html, /aria-pressed="true">Voice memo/);
    const demo = html.match(/class="walk-pair">([\s\S]*?)<\/output>/)[1];
    const json = demo.match(/<code class="language-json">([\s\S]*?)<\/code>/)[1];
    const view = JSON.parse(json.replace(/<[^>]*>/g, ''));
    assert.equal(view.surface, path === '/apps' ? 'tab' : 'message');
    assert.deepEqual(view.blocks.filter(b => b.type === 'button').map(b => b.actionId),
      [...demo.matchAll(/data-action="([^"]+)"/g)].map(m => m[1]));
    const steps = ['class="capabilities"', 'id="example"', 'class="how"', 'id="showcase"', 'id="playground"', 'class="tour-link"'];
    assert.ok(steps.every((step, i) => html.includes(step) && (!i || html.indexOf(step) > html.indexOf(steps[i-1]))));
    assert.deepEqual([...html.matchAll(/data-tour="(\w+)"/g)].map(m => m[1]), names);
    for (const name of names) {
      const url = '/site/tour-' + name;
      const bytes = readFileSync(new URL('../site-media/tour-' + name + '.mp4', import.meta.url));
      const site = { SITE: { fetch: () => new Response(bytes, {headers: {'Content-Length': bytes.length}}) } };
      const poster = await worker.fetch(new Request(origin + url + '.webp'), media);
      assert.equal(poster.status, 200);
      const policy = poster.headers.get('content-security-policy');
      assert.doesNotMatch(policy, /media-src/);
      const full = await worker.fetch(new Request(origin + url + '.mp4'), site);
      assert.equal(full.status, 200);
      assert.equal(full.headers.get('content-security-policy'), policy + "; media-src 'self'");
      const part = await worker.fetch(new Request(origin + url + '.mp4', { headers: { Range: 'bytes=4-7' } }), site);
      assert.equal(part.status, 206);
      assert.equal(part.headers.get('content-security-policy'), full.headers.get('content-security-policy'));
      assert.equal(await part.text(), 'ftyp');
      assert.equal(part.headers.get('content-range'), 'bytes 4-7/' + bytes.length);
    }
  }
  assert.doesNotMatch((await page('/bots/start')).headers.get('content-security-policy'), /media-src/);
});
