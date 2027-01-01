import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { contactLink, parseInvitation } from '../../mobile/contactLink.ts';
import { nodeLink, parseNodeLink, connectLink } from '../../mobile/nodeLink.ts';
import worker from '../src/index.js';
import { downloads } from '../src/publicConfig.js';

const origin = 'https://peppermessenger.com';
const id = 'ab'.repeat(32);
const code = 'a_-'.repeat(14) + 'A';
const name = 'Jo + Alex & #node= 👏';
const contact = contactLink({ id, name }, code);
const invite = nodeLink({ id, code });
const connect = connectLink(id);
const pair = origin + '/pair#link=' + id;
const bot = origin + '/bot#' + 'D'.repeat(256) + '.' + 'S'.repeat(86);
const fetchSite = (url, method = 'GET') => worker.fetch(new Request(url, { method }), {});
const storePage = async (path, index, group = 'Abcd1234') => {
  const response = await worker.fetch(new Request(origin + path), {
    PEPPER_TESTFLIGHT_LINK_ID: group,
    UPDATES: { get: async key => key === 'releases.json' ? { json: async () => index } : null },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  return response.text();
};

test('bare-domain navigation upgrades to the Pepper site without reflecting credentials', async () => {
  const http = 'http://peppermessenger.com';
  for (const path of ['/', '/setup/install?host=remote', '/contact', '//other.example']) {
    const response = await fetchSite(http + path + '#private');
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), origin + path);
  }
  assert.equal((await fetchSite(http + '/contact?code=private')).status, 404);
  assert.equal((await fetchSite('http://updates.peppermessenger.com/releases')).status, 404);
});

test('private pages never reflect fragments, advertise secrets or accept query input', async () => {
  for (const link of [contact, invite, connect, pair, bot]) {
    const base = link.split('#')[0];
    const response = await fetchSite(link);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const preview = await response.text();
    assert.match(preview, /Pepper · Private link/);
    assert.doesNotMatch(preview, /<(script|img|link) [^>]*(src|href)="https?:\/\//);
    assert.equal(preview, await (await fetchSite(base)).text());
    assert.equal((await fetchSite(link.replace('#', '?'))).status, 404);
    assert.equal((await fetchSite(base, 'POST')).status, 405);
    assert.equal((await fetchSite(base, 'HEAD')).body, null);
  }
});

test('browser handoff round-trips app links, clears history and invalidates previous actions', async () => {
  const script = await (await fetchSite(origin + '/contact.js')).text();
  const elements = {};
  const document = {
    getElementById(id) {
      return elements[id] ??= { removeAttribute(key) { delete this[key]; } };
    },
  };
  let render, copied;
  const location = new URL(pair);
  runInNewContext(script, {
    document, location, TextEncoder, URLSearchParams,
    navigator: { clipboard: { writeText(value) { copied = value; } } },
    history: { replaceState: (_, __, path) => { location.href = new URL(path, origin).href; } },
    addEventListener(type, fn) { if (type === 'hashchange') render = fn; },
  });
  assert.equal(location.hash, '');
  assert.equal(elements.open.href, 'pepper://pair?link=' + id);
  assert.equal(elements.copy.onclick, null);

  const locked = contact + '&protected=1';
  for (const url of [invite, connect, contact, locked, bot]) {
    location.href = url;
    render();
    assert.equal(location.hash, '');
    assert.equal(elements.invalid.hidden, true);
    assert.equal(elements.host.hidden, url !== contact && url !== locked);
    await elements.copy.onclick();
    assert.equal(copied, url);
    if (url === contact) {
      assert.match(elements.advice.textContent, /fresh one from Pepper/);
      assert.equal(elements.name.textContent, name);
      assert.deepEqual(parseInvitation(elements.open.href), { id, name, code });
      assert.equal(parseNodeLink(elements.open.href), null);
    } else if (url === locked) {
      assert.match(elements.advice.textContent, /six-digit invite code/);
      assert.deepEqual(parseInvitation(elements.open.href), { id, name, code, protected: true });
    } else if (url === bot) {
      assert.equal(elements.open.href, undefined);
      assert.equal(elements.install.hidden, true);
    } else {
      assert.deepEqual(parseNodeLink(elements.open.href), url === invite ? { id, code } : { id });
      assert.equal(parseInvitation(elements.open.href), null);
    }
  }
  for (const bad of [locked + '&protected=1', locked + '&pin=123456', pair + '&extra=1', contact + '&link=' + id, contact.replace('Jo', '%FE'),
    contact.replace('Jo', '%E2%80%AE'), invite.split('&')[0], invite.replace('/invite', '/connect'),
    connect.replace('/connect', '/invite'), pair.replace('/pair', '/contact'), bot + '#', contact + '&node=' + id]) {
    location.href = contact;
    render();
    location.href = bad;
    render();
    assert.equal(elements.invalid.hidden, false);
    assert.equal(elements.open.href, undefined);
    assert.equal(elements.name.textContent, '');
    assert.equal(elements.copy.onclick, null);
  }
});

test('public guides preserve the selected host and never probe private setup', async () => {
  for (const path of ['/','/how','/why','/invited','/download','/get/iphone','/get/android','/get/mac','/get/windows',
    '/support.html','/privacy.html','/setup','/setup/chat']) {
    assert.equal((await fetchSite(origin + path)).status, 200, path);
  }
  for (const path of ['/setup', '/setup/host', '/setup/install', '/setup/pair', '/setup/chat']) {
    const remote = await fetchSite(origin + path + '?host=remote');
    assert.match(remote.headers.get('content-security-policy'), /default-src 'none'/);
    const tunnel = 'ssh -N -L 127.0.0.1:8782:127.0.0.1:8782 user@server';
    const panel = html => html.match(/<details\b[^>]*>.*?<\/details>/gs)?.find(block => block.includes(tunnel));
    assert.match(panel(await remote.text()), /^<details open>/, path);
    const local = await (await fetchSite(origin + path)).text();
    assert.match(panel(local), /^<details>/, path);
  }
  for (const path of ['/get/constructor','/setup/fake','/setup?host=other','/updates','/gifs','/releases']) {
    assert.equal((await fetchSite(origin + path)).status, 404, path);
  }
  assert.equal((await fetchSite('https://updates.peppermessenger.com/contact')).status, 404);
});

test('self-host examples keep setup private and share one persistent archive', async () => {
  for (const path of ['/how', '/setup']) {
    const html = await (await fetchSite(origin + path)).text();
    assert.match(html, /<input[^>]*id="compose"[^>]*checked/);
    const snippets = [...html.matchAll(/<code[^>]*>([^<]+)<\/code>\s*<button[^>]*data-copy/g)].map(m => m[1]);
    const compose = snippets.find(s => s.includes('services:'));
    const run = snippets.find(s => s.startsWith('docker run '));
    assert.match(compose, /image: ghcr\.io\/friendlyventures\/pepper-node:latest/);
    assert.doesNotMatch(compose, /\$/);
    assert.match(compose, /x-yeet-udp-leases: true/);
    assert.deepEqual([...compose.matchAll(/environment:\n((?: {6}[^\n]+\n)+)/g)].map(m => m[1].trim()),
      ['PEPPER_PREVIEW_SOCKET: /run/pepper-preview/preview.sock']);
    const preview = compose.split('\n  preview:\n')[1].split('\nvolumes:')[0];
    assert.match(preview, /network_mode: none/);
    assert.match(preview, /read_only: true/);
    assert.doesNotMatch(preview, /pepper-archive|ports:|environment:/);
    assert.match(compose, /127\.0\.0\.1:8782:8782/);
    assert.match(compose, /- pepper-archive:\/data/);
    assert.ok(snippets.includes('docker compose up -d'));
    assert.match(run, /-p 127\.0\.0\.1:8782:8782/);
    assert.match(run, /-v pepper-node_pepper-archive:\/data/);
    assert.doesNotMatch(run.replaceAll('\\\n', ''), /\n/, 'each shell line must continue the same command');
  }
});

test('TestFlight opens only with a verified external release and a pinned group, including after withdrawal', async () => {
  const join = 'https://testflight.apple.com/join/Abcd1234';
  for (const path of ['/get/iphone', '/download', '/invited']) {
    for (const index of [{ iosInternal: [4] }, { ios: '4' }, { ios: 4, url: join }, null]) {
      assert.doesNotMatch(await storePage(path, index), /testflight\.apple\.com/);
    }
    for (const group of ['', 'Abcd1234?redirect=elsewhere']) {
      assert.doesNotMatch(await storePage(path, { ios: 4 }, group), /testflight\.apple\.com/);
    }
    const eligible = await storePage(path, { ios: 4, iosInternal: [5] });
    assert.ok(eligible.includes('href="' + join + '"'));
    assert.match(eligible, /TestFlight beta · Build 4/);
    const withdrawn = await storePage(path, { android: 2 });
    assert.doesNotMatch(withdrawn, /testflight\.apple\.com/);
  }
  assert.match(await storePage('/get/iphone', {}), /Public testing isn’t available/);
  assert.match(await storePage('/download', { iosInternal: [7, 8] }), /id="ios"[^]*?Open TestFlight, select Pepper and tap Update/);
  assert.match(await storePage('/download', null), /Pepper-Setup-/);
});

test('the Android beta requires an invited Play account and never serves an unreviewed destination', async () => {
  const android = downloads.android;
  const optIn = 'https://play.google.com/apps/internaltest/123456789';
  const page = path => storePage(path, { android: 2 });
  try {
    downloads.android = { version: '1.0.0', requirements: 'Build 1', url: optIn };
    assert.doesNotMatch(await storePage('/get/android', { ios: 4 }), /internaltest/);
    assert.match(await page('/download'), /Google Play · Invited testers only/);
    const detail = await page('/get/android');
    assert.match(detail, /Invited testers only/);
    assert.ok(detail.includes('href="' + optIn + '"'));
    assert.ok(!(await page('/get/iphone')).includes(optIn));
    downloads.android.url = optIn + '?redirect=elsewhere';
    assert.doesNotMatch(await page('/get/android'), /internaltest/);
    assert.doesNotMatch(await page('/download'), /internaltest/);
  } finally {
    if (android) downloads.android = android;
    else delete downloads.android;
  }
});

test('a download appears only for a verified destination on its channel', async () => {
  const saved = { ...downloads };
  try {
    const version = '1.2.3';
    const installer = 'https://github.com/friendlyventures/pepper-windows/releases/download/v1.2.3/Pepper-Setup-1.2.3-x64.exe';
    const download = () => Promise.all(['/download', '/get/windows'].map(async path =>
      (await fetchSite(origin + path)).text()));
    downloads.windows = { version, requirements: 'x64', url: installer.replace('github.com', 'github.com.invalid') };
    for (const page of await download()) assert.doesNotMatch(page, /github\.com\.invalid|\.exe"/);
    downloads.windows.url = installer;
    for (const page of await download()) {
      assert.ok(page.includes('href="' + installer + '"'));
      assert.match(page, /Unsigned installer.*Unknown publisher/);
    }
    downloads.windows.version = '2.0.0';
    for (const page of await download()) assert.ok(!page.includes(installer));
  } finally {
    delete downloads.windows;
    Object.assign(downloads, saved);
  }
});
