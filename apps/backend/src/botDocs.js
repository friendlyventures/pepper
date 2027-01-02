import { start, startLinks } from './botStart.js';
import { shopping, reader } from './showcase.js';
import { build, capabilities, walkthrough } from './platform.js';
import { parcel } from './parcel.js';
import { tally } from './tally.js';
import { ha } from './ha.js';
import { apps, appLinks } from './botApps.js';
import { reference, referenceLinks } from './botReference.js';

const pages = [
  {
    path: '/apps', label: 'Apps', title: 'Apps',
    intro: 'Give a group a full-screen tab beside Chat, or build a private view for each person. With the Pepper Bot API, your app can answer messages and keep the tab up to date.',
  },
  {
    path: '/bots', label: 'Bots', title: 'Bot API',
    intro: 'Run a bot on your own server. It can answer questions, send alerts and put buttons in a message. When someone taps, your code can update that same message.',
  },
  {
    path: '/bots/start', label: 'Quickstart', title: 'Your first Pepper app',
    intro: 'Run Basket, a private shopping list in one Python file. Try it offline, then connect it to Pepper and check off an item on your phone.',
    body: start, links: startLinks,
  },
  {
    path: '/bots/apps', label: 'Build an app', title: 'Build a Pepper app',
    intro: 'Run the same app for two people on your node. See how Pepper keeps their lists separate and how your code handles a tap.',
    body: apps, links: appLinks,
  },
  {
    path: '/bots/reference', label: 'API reference', title: 'API reference',
    intro: 'Pepper apps and bots use the same API over one Iroh connection. Look up the frames a worker can send, the events it receives and the limits Pepper enforces.',
    body: reference, links: referenceLinks,
  },
];
export const botPaths = pages.map(p => p.path);
const guides = pages.filter(p => p.body);
const firstBot = 'https://docs.peppermessenger.com/bots/v1/start.html#your-first-bot';
const demos = [
  { path: '/apps', id: 'bushel', icon: 'bushel', title: 'Bushel', label: 'Shopping', terms: 'shopping list ingredients recipes household tiles' },
  { path: '/apps', id: 'rss', icon: 'rss', title: 'Pepper RSS', label: 'Reader', terms: 'reader feeds subscribe install agent' },
  { path: '/bots', id: 'parcel', icon: 'parcel', title: 'Parcel', label: 'Tracking', terms: 'packages delivery shipping tracking' },
  { path: '/bots', id: 'tally', icon: 'tally', title: 'Tally', label: 'Polls', terms: 'group polls voting vote private ballot' },
  { path: '/bots', id: 'ha', icon: 'home', title: 'Pepper Home', label: 'Home', terms: 'assistant voice text review approval shortcut MCP privacy' },
];
const files = 'https://docs.peppermessenger.com/bots/v1';

// Index headings and API names from the guides at startup. No queries leave the page.
const searchResults = guides.map(page => {
  const sections = page.body.split(/(?=<h[23] id=")/);
  return sections.map(section => {
    const match = section.match(/^<h[23] id="([\w-]+)">([^<]+)</);
    if (!match) return '';
    const [, id, title] = match;
    const fields = new Set([...section.matchAll(/<code>([\w.:-]+)<\/code>/g)].map(m => m[1]));
    return `<li data-fields="${[id, ...fields].join(' ')}"><a href="${page.path}#${id}">${title}<small>${page.label}</small></a></li>`;
  }).join('');
}).join('');

const search = `<button class="find" type="button" aria-label="Search apps, bots and guides" aria-haspopup="dialog" hidden>
  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
  <span>Search</span>
</button>
<dialog class="finder" aria-label="Search apps, bots and guides">
  <div><input type="search" autocomplete="off" aria-label="Section or API name" placeholder="Find a section or API name" autofocus>
    <button type="button" aria-label="Close search">×</button>
  </div>
  <p role="status" hidden>No matches. Try “reply” or “appNotice”.</p>
  <ul>${searchResults}
    <li data-fields="frames validation specification"><a href="${files}/schema.json">JSON Schema<small>v1</small></a></li>
    <li data-fields="wire protocol"><a href="${files}/protocol.md">Protocol (Markdown)<small>v1</small></a></li>
    <li data-fields="test conversations"><a href="${files}/fixtures/exchange.json">Exchange fixtures<small>v1</small></a></li>
    ${demos.map(({path, id, title, terms}) => `<li data-fields="${terms}"><a href="${path}#${id}">${title}<small>Try the demo</small></a></li>`).join('')}
    <li data-fields="python download basket.py shopping"><a href="/bots/basket.py" download="basket.py">Basket<small>Download Python starter</small></a></li>
    <li data-fields="rss go github source clone"><a href="https://github.com/friendlyventures/pepper-rss">Pepper RSS<small>Source code</small></a></li>
  </ul>
</dialog>`;
const arrow = '<span aria-hidden="true">→</span>';
const copy = '<button type="button" data-copy><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H3v12h2"/></svg><span aria-live="polite">Copy</span></button>';

// Samples are escaped at the source. Decorate their text without changing the clipboard value.
function snippets(html, interactive = false) {
  return html.replace(/<pre><code class="language-(\w+)">([\s\S]*?)<\/code><\/pre>/g, (_, lang, source) => {
    const json = lang === 'json';
    const code = json || lang === 'python'
      ? source.replace(/"(?:[^"\\\n]|\\.)*"|\b(?:await|with|raise|async|return|def|as|if|in|for|not|else|true|false|null|\d+)\b/g,
        (s, i) => {
          const kind = s[0] !== '"' ? 'lit' : source[i + s.length] === ':' ? 'key' : 'str';
          const token = json && /^"\S{32,}"$/.test(s) ? ' token' : '';
          const field = interactive && /"(label|actionId|fallback)": $/.exec(source.slice(0, i));
          return `<span class="${kind}${token}"${field ? ` data-field="${field[1]}"` : ''}>${s}</span>`;
        })
      : source;
    return `<div class="snippet"><div class="format">${interactive ? 'Current view · JSON' : lang}</div><pre tabindex="0" aria-label="${lang} example"><code class="language-${lang}">${code}</code></pre>${copy}</div>`;
  });
}

// Small landmarks along the path from worker to device.
const landmark = drawing => `<svg class="landmark" viewBox="0 0 120 84" aria-hidden="true">
  <ellipse cx="60" cy="74" rx="55" ry="6" fill="var(--p-outgoingNote)" opacity=".24"/>
  ${drawing}
</svg>`;
const terminal = landmark(`
  <circle cx="90" cy="33" r="27" fill="#ffbc43"/>
  <g fill="var(--front)"><path d="M4 68 22 24 40 68Z"/><path d="M82 69 98 33 115 69Z"/></g>
  <path d="M22 72V57m76 0v15" stroke="#593928" stroke-width="4"/>
  <rect x="25" y="21" width="69" height="49" rx="6" fill="#eb5b33"/>
  <rect x="31" y="27" width="57" height="37" rx="2" fill="#291f23"/>
  <path d="m40 37 8 7-8 7m13 0h14" fill="none" stroke="#fbf4ce" stroke-width="4"/>
  <path d="M15 69h89l-6 7H21Z" fill="#ce3b1c"/>`);
const cabin = landmark(`
  <path d="M4 64 23 16 40 64Z" fill="var(--hill)"/><path d="M16 67 38 3 58 67Z" fill="var(--front)"/>
  <path d="M23 73V60m15 0v12" stroke="#593928" stroke-width="4"/>
  <path d="M33 42 56 13 83 43V73H33Z" fill="#ffce6c"/>
  <path d="M79 42h29v31H79Z" fill="#db8539"/><path d="M83 17V6h8v18" fill="#8d4e32"/>
  <path d="M55 13h37l23 31H78Z" fill="#e54323"/><path d="M26 46 55 13 83 46" fill="none" stroke="#9b351c" stroke-width="6"/>
  <path d="M44 73V52h23v21" fill="#453533"/>
  <path d="M48 58h15m-15 7h15" stroke="#ffd3af" stroke-width="3" stroke-dasharray="8 3 4"/>
  <circle cx="55" cy="36" r="5" fill="#a2482e"/>`);
const phone = landmark(`
  <circle cx="39" cy="35" r="29" fill="#ffbe48"/>
  <path d="M12 68 32 20 49 68Z" fill="var(--hill)"/><path d="M68 69 89 13 110 69Z" fill="var(--front)"/>
  <g transform="rotate(8 60 40)">
    <rect x="39" y="4" width="44" height="73" rx="8" fill="#301c22"/>
    <rect x="43" y="9" width="36" height="63" rx="5" fill="#fff4ca"/>
    <rect x="55" y="9" width="12" height="4" rx="2" fill="#301c22"/>
    <path d="M48 31 56 19 62 26 66 22 74 31Z" fill="#ce472d"/>
    <path d="M48 38h24m-24 6h16" stroke="#65534c" stroke-width="3"/>
    <rect x="48" y="52" width="26" height="10" rx="4" fill="#e34423"/>
  </g>`);

function gallery(page) {
  const isApps = page.path === '/apps';
  const examples = demos.filter(d => d.path === page.path);

  return `<div class="hero">
    <div><h1>Pepper <em>${isApps ? 'Apps' : 'Bot API'}</em></h1>
      <p>${page.intro}</p>
      <div class="actions"><a class="cta" href="${isApps ? '/bots/start' : firstBot}">${isApps ? 'Run the Python starter' : 'Build a bot'} ${arrow}</a>
        <a href="#example">Try an example <span aria-hidden="true">↓</span></a></div>
    </div>
    ${capabilities(isApps)}
  </div>
  ${snippets(walkthrough(isApps), true)}
  ${build(isApps, [terminal, cabin, phone], arrow)}
  <div class="showcase-heading" id="showcase">
    <h2>${isApps ? 'App' : 'Bot'} <em>examples</em></h2>
    <p>Explore these projects in your browser. The simulations and videos use sample data. ${isApps ? 'Fork <a href="https://github.com/friendlyventures/pepper-rss">Pepper RSS</a> or adapt the <a href="/bots/start">Python starter</a> for your own node.' : 'Run <a href="https://github.com/friendlyventures/pepper-parcel">Parcel</a> or <a href="https://github.com/friendlyventures/pepper-home-assistant">Pepper Home</a> on your node, or fork either project.'}</p>
  </div>
  <nav id="playground" class="demo-index" aria-label="${isApps ? 'App' : 'Bot'} demos">
    ${examples.map(({id, icon, title, label}) => `<a href="#${id}"><img src="/site/bot-${icon}.webp" width="46" height="46" alt="">
      <span><b>${title}</b><small>${label}</small></span></a>`).join('')}
  </nav>
  ${isApps ? shopping + snippets(reader) : `<noscript>
    <p id="bushel"><a href="/apps#bushel">Open Bushel in Pepper Apps →</a></p>
    <p id="rss"><a href="/apps#rss">Open Pepper RSS in Pepper Apps →</a></p>
  </noscript>` + parcel + tally + ha}`;
}

function article(page) {
  const position = guides.indexOf(page);
  const next = guides[position + 1];
  const previous = guides[position - 1] ?? pages[0];
  return `<div class="guide">
    <button class="contents" aria-controls="sections" aria-expanded="false" hidden>On this page</button>
    <nav aria-label="On this page" class="toc" id="sections">
      <strong>On this page</strong>
      ${page.links.map(([id,label])=>`<a href="#${id}">${label}</a>`).join('')}
      <a href="${files}/schema.json">JSON Schema ↗</a>
    </nav>
    <article>
      <h1>${page.title}</h1><p class="intro">${page.intro}</p>
      ${snippets(page.body)}
      <div class="pager"><a href="${previous.path}">← ${previous.label}</a>
      ${next ? `<a href="${next.path}">${next.label} ${arrow}</a>` : `<a href="${files}/fixtures/exchange.json">Test conversations ↗</a>`}</div>
    </article>
  </div>`;
}

export function botDocs(path) {
  const page = pages.find(p => p.path === path);
  if (!page) return;
  const navLink = p => `<a href="${p.path}"${page === p ? ' aria-current="page"' : ''}>${p.label}</a>`;
  const content = `<a class="skip" href="#main">Skip to content</a>
    <header><div class="wrap">
      <a class="brand" href="/" aria-label="Pepper home"><svg><use href="#pepper-cayenne"/></svg><svg><use href="#pepper-sans"/></svg></a>
      <nav class="index" aria-label="Explore">${pages.filter(p => !p.body).map(navLink).join('')}</nav>
      <nav class="guides" aria-label="Developer guides">${guides.map(guide => navLink(path === '/bots' && guide.path === '/bots/start' ? { ...guide, path: firstBot } : guide)).join('')}</nav>
      ${search}
      <button class="pw-theme" type="button" aria-label="Use dark theme"><svg><use href="#pw-moon"/></svg></button>
    </div></header>
    <main id="main" class="wrap">${page.body ? article(page) : gallery(page)}</main>
    <footer class="wrap"><a href="/">Pepper</a><a href="/apps">Apps</a><a href="/bots">Bots</a><a href="${files}/protocol.md">Protocol</a><a href="${files}/schema.json">JSON Schema</a><a href="https://docs.peppermessenger.com/llms.txt">llms.txt</a><a href="/privacy.html">Privacy</a></footer>`;
  return [page.title, content, false, page.intro];
}
