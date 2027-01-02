import { artwork } from '../../../packages/brand/mark.mjs';
import { association, appPaths } from './association.js';
import { linkPage, linkScript } from './contact.js';
import { devicePage, downloadPage } from './downloads.js';
import { linuxPage } from './linux.js';
import { changelog } from './changelog.js';
import { changelogFeed } from './changelogFeed.js';
import { availableDownloads } from './publicConfig.js';
import { readReleases } from '../../mobile/releases.ts';
import { guide } from './guide.js';
import { why } from './why.js';
import { privacy, support } from './help.js';
import { symbols, details } from './siteArt.js';
import { botDocs, botPaths } from './botDocs.js';
import { basketExample } from './basketExample.js';
import { scoutExample } from './scoutExample.js';
import { home } from './home.js';
import { byteRange } from './byteRange.js';
import { style, themes } from './siteStyle.js';

const script = `
const root = document.body;
const toggle = document.querySelector('.pw-theme');
const scheme = matchMedia('(prefers-color-scheme: dark)');
let preferred;
try { preferred = localStorage.getItem('appearance'); } catch {}
function updateTheme() {
  const dark = preferred ? preferred === 'ember' : scheme.matches;
  root.dataset.theme = dark ? 'ember' : 'cayenne';
  document.documentElement.style.background = getComputedStyle(root).backgroundColor;
  toggle.setAttribute('aria-label', dark ? 'Use light theme' : 'Use dark theme');
  toggle.querySelector('use').setAttribute('href', dark ? '#pw-sun' : '#pw-moon');
  document.querySelectorAll('use[href="#pepper-cayenne"], use[href="#pepper-ember"]')
    .forEach(icon => icon.setAttribute('href', dark ? '#pepper-ember' : '#pepper-cayenne'));
}
root.dataset.js = '';
updateTheme();
scheme.addEventListener('change', updateTheme);
toggle.onclick = () => {
  preferred = root.dataset.theme === 'ember' ? 'cayenne' : 'ember';
  try { localStorage.setItem('appearance', preferred); } catch {}
  updateTheme();
};
for (const button of document.querySelectorAll('[data-copy]')) {
  const label = button.querySelector('span');
  let timeout;
  button.onclick = async () => {
    clearTimeout(timeout);
    const code = button.previousElementSibling;
    try {
      await navigator.clipboard.writeText(code.textContent);
      label.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      label.textContent = 'Selected';
    }
    timeout = setTimeout(() => label.textContent = 'Copy', 2000);
  };
}
if (location.pathname === '/' && location.hash === '#apps') location.replace('/download');
if (location.pathname === '/get/linux') {
  // Many browsers only say Linux. Keep every choice available in all cases.
  const ua = navigator.userAgent;
  if (/\\b(arm64|aarch64|armv\\d+l?)\\b/i.test(ua)) {
    document.getElementById('linux-arm').hidden = false;
    document.getElementById('appimage').open = false;
  } else if (!location.hash) {
    const match = /\\bNixOS\\b/i.test(ua) ? 'nix' : /\\b(Ubuntu|Debian)\\b/i.test(ua) ? 'deb' : null;
    const option = match && document.getElementById(match);
    if (option) option.open = true;
  }
}
`;

const nav = [
  ['/why', 'Why Pepper?'], ['/apps', 'Apps'], ['/bots', 'Bots'], ['/setup', 'Self-host'], ['/download', 'Downloads'],
];
const help = (title, content) => `<article><h1>${title}</h1>${content}</article>`;

function page(path, remote, downloads) {
  if (path === '/why') return ['Why Pepper?', why];
  if (path === '/') return ['A messaging app you can host yourself', home(downloads.linux)];
  if (path === '/how') return ['Self-hosted messaging', guide('/setup', false) + details];
  if (path === '/invited') return ['Node invitations', downloadPage(downloads)];
  if (path === '/release-notes') return changelog('/changelog');
  if (path === '/download') return ['Downloads', downloadPage(downloads)];
  if (path === '/get/linux' && downloads.linux) return ['Linux downloads', linuxPage(downloads.linux)];
  if (path.startsWith('/get/')) return ['Installation', devicePage(path.slice(5), downloads)];
  if (path === '/setup' || path.startsWith('/setup/')) return ['Set up your node', guide(path, remote)];
  if (path === '/support.html') return ['Support', help('Help and reporting', support)];
  if (path === '/privacy.html') return ['Privacy', help('Privacy', privacy)];
  if (appPaths.includes(path) || path === '/bot') return ['Private link', linkPage, true];
  return changelog(path) ?? [];
}

function html(path, remote, downloads) {
  const docs = botDocs(path);
  const [title, content, privateLink] = docs ?? page(path, remote, downloads);
  if (!content) return;
  const landing = path === '/';
  const demos = landing ? ['ha'] : path === '/apps' ? ['showcase'] : path === '/bots' ? ['parcel', 'tally', 'ha'] : [];
  const description = docs ? docs[3]
    : privateLink ? 'Open this private Pepper link on your own device.'
    : landing ? 'Pepper is an open source messaging app you can host yourself. Talk to friends on other servers, open apps and message bots.'
    : path === '/get/linux' ? 'Download Pepper for 64-bit Linux and choose how to install it on your desktop.'
    : path === '/why' ? 'Why we built a personal messenger you can host yourself, how independent servers connect and what you can do with your own chat history.'
    : path.startsWith('/changelog') || path === '/release-notes' ? 'Release notes for the Pepper apps and Pepper Node.'
    : 'Host your own chats with Docker. Pepper connects independent servers for direct messages, group chats and file sharing.';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="format-detection" content="telephone=no">
  <title>Pepper · ${title}</title>
  <meta property="og:title" content="Pepper · ${title}">
  <meta property="og:description" content="${description}">
  ${docs ? `<meta property="og:image" content="https://peppermessenger.com/apple-touch-icon.png">
  <meta property="og:image:alt" content="Pepper">` : landing ? `<meta property="og:image" content="https://peppermessenger.com/site/jump-small.webp">
  <meta property="og:image:type" content="image/webp">
  <meta property="og:image:width" content="1440">
  <meta property="og:image:height" content="960">
  <meta property="og:image:alt" content="A swimmer jumping from a cliff into Flathead Lake at sunset.">` : ''}
  <meta name="description" content="${description}">
  ${privateLink ? '<meta name="robots" content="noindex,nofollow">' : ''}
  ${path === '/release-notes' ? '<link rel="canonical" href="https://peppermessenger.com/changelog">' : ''}
  <link rel="alternate" type="application/rss+xml" title="Pepper changelog" href="/changelog.xml">
  <link rel="icon" href="/favicon.ico" type="image/x-icon" sizes="16x16 32x32 48x48">
  <link rel="icon" href="/mark.svg" type="image/svg+xml" sizes="any">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">
  ${landing || docs ? '<link rel="stylesheet" href="/themes.css">' : ''}
  <link rel="stylesheet" href="${docs ? '/site/bots.css' : landing ? '/site/home.css' : '/site.css'}">
  ${!docs && !landing && !privateLink ? '<link rel="stylesheet" href="/site/pages.css">' : ''}
  <script defer${privateLink ? '' : ' blocking="render"'} src="/site.js"></script>
  ${!landing && demos.length ? '<link rel="stylesheet" href="/site/try.css"><script defer src="/site/try.js"></script>' : ''}
  ${demos.length ? '<link rel="stylesheet" href="/site/examples.css">' : ''}
  ${demos.map(name =>
    `<link rel="stylesheet" href="/site/${name}.css"><script defer src="/site/${name}.js"></script>`).join('')}
  ${docs ? '<script defer src="/site/bots.js"></script>' : ''}
  ${landing || path === '/apps' ? '<script defer src="/site/bushel.js"></script>' : ''}
  ${landing ? '<script defer src="/site/home.js"></script>' : ''}
  ${privateLink ? '<script defer src="/contact.js"></script>' : ''}
</head>
<body id="${landing ? 'top' : 'pw-site'}" data-theme="cayenne"${privateLink || landing || docs ? '' : ' class="public-page"'}>
  ${symbols}
  ${landing || docs ? content : `<nav class="pw-nav" aria-label="Pepper">
    <a class="pw-brand" href="/" aria-label="Pepper home"><svg><use href="#pepper-cayenne"/></svg><svg><use href="#pepper-sans"/></svg></a>
    <div class="pw-links">${nav.map(([href, label]) => `<a href="${href}" ${path.startsWith(href) ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</div>
    <button class="pw-theme" type="button" aria-label="Use dark theme"><svg class="ic"><use href="#pw-moon"/></svg></button>
  </nav>
  <main>${content}</main>
  <footer>
    <span>© Friendly Ventures</span>
    <a href="https://github.com/friendlyventures/pepper-node" rel="noreferrer">GitHub ↗</a>
    <a href="/apps">Apps</a>
    <a href="/bots">Bots</a>
    <a href="/changelog">Changelog</a>
    <a href="/support.html">Support</a>
    <a href="/privacy.html">Privacy</a>
  </footer>`}
</body>
</html>`;
}

const assets = new Map([
  ['/bots/basket.py', ['text/plain', basketExample + '\n']],
  // Existing installs still need their original script to restore their chats.
  ['/bots/scout.py', ['text/plain', scoutExample + '\n']],
  ['/site.js', ['text/javascript', script]],
  ['/themes.css', ['text/css', themes]],
  ['/site.css', ['text/css', style]],
  ['/contact.js', ['text/javascript', linkScript]],
  ['/changelog.xml', ['application/rss+xml', changelogFeed()]],
  ['/mark.svg', ['image/svg+xml', artwork({ size: 128, appearance: 'cayenne' })]],
]);

async function siteDownloads(path, env) {
  let releases;
  if (['/download', '/invited', '/get/iphone', '/get/android'].includes(path)) {
    try {
      const object = await env.UPDATES?.get('releases.json');
      if (object) releases = readReleases(await object.json());
    } catch {
      // A failed store lookup should never take the desktop installers offline.
      console.warn('Could not read mobile release availability');
    }
  }
  return availableDownloads(releases, env.PEPPER_TESTFLIGHT_LINK_ID);
}

const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

// The static asset binding may return a complete response even for a player
// probe. Stream just the requested interval without buffering the whole movie.
function sliceStream(body, { offset, length }) {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      let chunk;
      do {
        const { done, value } = await reader.read();
        if (done) return controller.error(new Error('Incomplete movie'));
        chunk = value;
        if (offset < chunk.length) break;
        offset -= chunk.length;
      } while (true);
      const part = chunk.subarray(offset, offset + length);
      offset = 0;
      length -= part.length;
      controller.enqueue(part);
      if (!length) {
        controller.close();
        await reader.cancel();
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

const icons = new Map([
  ['/favicon.ico', 'image/x-icon'],
  ['/apple-touch-icon.png', 'image/png'],
]);

// Keep static assets behind the primary site's host, method, query and HTTPS checks.
async function siteAsset(request, binding, pathname) {
  const iconType = icons.get(pathname);
  const name = pathname.slice(iconType ? 1 : '/site/'.length);
  if (!binding || (!iconType && !/^(?:[a-z0-9-]+\.(?:css|js|webp|woff2|mp4)|OFL\.txt)$/.test(name))) return new Response(null, { status: 404 });
  const asset = await binding.fetch(new Request(new URL('/' + name, request.url), request));
  const headers = new Headers(asset.headers);
  // A direct video link opens a browser-generated player that loads the same URL.
  const movie = name.endsWith('.mp4');
  headers.set('Content-Security-Policy', movie ? policy + "; media-src 'self'" : policy);
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (iconType && (asset.ok || asset.status === 304)) {
    headers.set('Content-Type', iconType);
    headers.set('Cache-Control', 'public, max-age=3600');
  }
  if (movie && asset.status === 200) {
    headers.set('Accept-Ranges', 'bytes');
    const requested = request.headers.get('Range');
    const validator = request.headers.get('If-Range');
    // The binding can omit Content-Length. Vite reads it from the bundled video.
    const size = Number(headers.get('Content-Length')) || (typeof __PEPPER_TOUR_BYTES__ !== 'undefined' && __PEPPER_TOUR_BYTES__[name]);
    if (size) headers.set('Content-Length', String(size));
    if (requested && size && request.method === 'GET' && (!validator || validator === headers.get('ETag'))) {
      const range = byteRange(requested, size);
      if (!range) {
        await asset.body.cancel();
        headers.set('Content-Range', 'bytes */' + size);
        headers.delete('Content-Length');
        return new Response(null, { status: 416, headers });
      }
      headers.set('Content-Length', String(range.length));
      headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
      const body = range.length === size ? asset.body : sliceStream(asset.body, range);
      return new Response(body, { status: 206, headers });
    }
  }
  return new Response(request.method === 'HEAD' ? null : asset.body, { status: asset.status, headers });
}

export async function publicSite(request, env = {}) {
  const { protocol, pathname, search } = new URL(request.url);
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  if (search && !(/^\/setup(?:\/(?:host|install|pair|chat))?$/.test(pathname) && search === '?host=remote')) {
    return new Response(null, { status: 404 });
  }
  if (pathname === '/linux' || pathname === '/linux/') {
    return Response.redirect('https://peppermessenger.com/get/linux', 308);
  }
  // Bare domains can start on HTTP. Leave private fragments in the browser.
  if (protocol === 'http:') return Response.redirect('https://peppermessenger.com' + pathname + search, 308);
  if (pathname.endsWith('/') && botPaths.includes(pathname.slice(0, -1))) {
    return Response.redirect('https://peppermessenger.com' + pathname.slice(0, -1), 308);
  }
  if (icons.has(pathname) || pathname.startsWith('/site/')) return siteAsset(request, env.SITE, pathname);
  const links = association(pathname, env);
  const [mime, body] = links ? ['application/json', JSON.stringify(links)]
    : assets.get(pathname) ?? ['text/html', html(pathname, !!search, await siteDownloads(pathname, env))];
  if (!body) return new Response(null, { status: 404 });
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'content-type': mime === 'application/json' ? mime : mime + '; charset=utf-8',
      'cache-control': links || pathname === '/mark.svg' ? 'public, max-age=3600' : 'private, no-store',
      'content-security-policy': policy + (mime !== 'text/html' || appPaths.includes(pathname) || pathname === '/bot' ? ''
        : ['/', '/apps', '/bots'].includes(pathname) ? "; font-src 'self'; media-src 'self'" : "; font-src 'self'"),
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}
