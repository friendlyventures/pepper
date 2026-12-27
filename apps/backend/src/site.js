import { artwork } from '../../../packages/brand/mark.mjs';
import { association, appPaths } from './association.js';
import { linkPage, linkScript } from './contact.js';
import { devicePage, downloadPage } from './downloads.js';
import { changelog } from './changelog.js';
import { changelogFeed } from './changelogFeed.js';
import { availableDownloads } from './publicConfig.js';
import { readReleases } from '../../mobile/releases.ts';
import { guide } from './guide.js';
import { why } from './why.js';
import { privacy, support } from './help.js';
import { symbols, home, details } from './siteArt.js';
import { style } from './siteStyle.js';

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
`;

const nav = [
  ['/why', 'Why Pepper?'], ['/setup', 'Self-host'], ['/download', 'Downloads'],
];
const help = (title, content) => `<article><h1>${title}</h1>${content}</article>`;

function page(path, remote, downloads) {
  if (path === '/why') return ['Why Pepper?', why];
  if (path === '/' || path === '/how') return ['Self-hosted messaging', home + guide('/setup', false, 'h2') + details];
  if (path === '/invited') return ['Node invitations', downloadPage(downloads)];
  if (path === '/release-notes') return changelog('/changelog');
  if (path === '/download') return ['Downloads', downloadPage(downloads)];
  if (path.startsWith('/get/')) return ['Installation', devicePage(path.slice(5), downloads)];
  if (path === '/setup' || path.startsWith('/setup/')) return ['Set up your node', guide(path, remote)];
  if (path === '/support.html') return ['Support', help('Help and reporting', support)];
  if (path === '/privacy.html') return ['Privacy', help('Privacy', privacy)];
  if (appPaths.includes(path) || path === '/bot') return ['Private link', linkPage, true];
  return changelog(path) ?? [];
}

function html(path, remote, downloads) {
  const [title, content, privateLink] = page(path, remote, downloads);
  if (!content) return;
  const description = privateLink ? 'Open this private Pepper link on your own device.'
    : path === '/why' ? 'Why we built a personal messenger you can host yourself, how independent servers connect and what you can do with your own chat history.'
    : path.startsWith('/changelog') || path === '/release-notes' ? 'Release notes for Pepper on iOS, Android, macOS and Windows, and for Pepper Node.'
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
  <meta name="description" content="${description}">
  ${privateLink ? '<meta name="robots" content="noindex,nofollow">' : ''}
  ${path === '/release-notes' ? '<link rel="canonical" href="https://peppermessenger.com/changelog">' : ''}
  <link rel="alternate" type="application/rss+xml" title="Pepper changelog" href="/changelog.xml">
  <link rel="icon" href="/mark.svg">
  <link rel="stylesheet" href="/site.css">
  <script defer src="/site.js"></script>
  ${privateLink ? '<script defer src="/contact.js"></script>' : ''}
</head>
<body id="pw-site" data-theme="cayenne">
  ${symbols}
  <nav class="pw-nav" aria-label="Pepper">
    <a class="pw-brand" href="/" aria-label="Pepper home"><svg><use href="#pepper-cayenne"/></svg><svg><use href="#pepper-sans"/></svg></a>
    ${nav.map(([href, label]) => `<a href="${href === '/setup' && path === '/' ? '#setup' : href}" ${path.startsWith(href) ? 'aria-current="page"' : ''}>${label}</a>`).join('')}
    <button class="pw-theme" type="button" aria-label="Use dark theme"><svg class="ic"><use href="#pw-moon"/></svg></button>
  </nav>
  <main>${content}</main>
  <footer>
    <span>© Friendly Ventures</span>
    <a href="https://github.com/friendlyventures/pepper-node" rel="noreferrer">GitHub ↗</a>
    <a href="https://docs.peppermessenger.com/bots/" rel="noreferrer">Bots &amp; agents</a>
    <a href="/changelog">Changelog</a>
    <a href="/support.html">Support</a>
    <a href="/privacy.html">Privacy</a>
  </footer>
</body>
</html>`;
}

const assets = new Map([
  ['/site.js', ['text/javascript', script]],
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

export async function publicSite(request, env = {}) {
  const { protocol, pathname, search } = new URL(request.url);
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  if (search && !(/^\/setup(?:\/(?:host|install|pair|chat))?$/.test(pathname) && search === '?host=remote')) {
    return new Response(null, { status: 404 });
  }
  // Bare domains can start on HTTP. Leave private fragments in the browser.
  if (protocol === 'http:') return Response.redirect('https://peppermessenger.com' + pathname + search, 308);
  const links = association(pathname, env);
  const [mime, body] = links ? ['application/json', JSON.stringify(links)]
    : assets.get(pathname) ?? ['text/html', html(pathname, !!search, await siteDownloads(pathname, env))];
  if (!body) return new Response(null, { status: 404 });
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'content-type': mime === 'application/json' ? mime : mime + '; charset=utf-8',
      'cache-control': links ? 'public, max-age=3600' : 'private, no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}
