import { start, startLinks } from './botStart.js';
import { apps, appLinks, trailPage, watchEvent, trailNotice } from './botApps.js';
import { reference, referenceLinks } from './botReference.js';

const pages = [
  {
    path: '/bots', label: 'Bot API', title: 'Bot API',
    intro: 'Build a Pepper bot with native controls, live views and private alerts. Try a working example and explore the wire protocol.',
  },
  {
    path: '/bots/start', label: 'Quickstart', title: 'Your first bot',
    intro: 'Run Scout, a trail guide that replies to hikers in Pepper. Test it offline, connect it to your node, then teach it a new command.',
    body: start, links: startLinks,
  },
  {
    path: '/bots/apps', label: 'Bot apps', title: 'Build a bot app',
    intro: 'Give Scout a native page with a trail switcher, a button and a closure alert. Follow each tap from the app to your worker and back.',
    body: apps, links: appLinks,
  },
  {
    path: '/bots/reference', label: 'API reference', title: 'API reference',
    intro: 'Bot API v1 uses a single Iroh connection. Look up the frames a worker can send, the events it receives and the limits Pepper enforces.',
    body: reference, links: referenceLinks,
  },
];
export const botPaths = pages.map(p => p.path);
const files = 'https://docs.peppermessenger.com/bots/v1';

// Index headings and API names from the guides at startup. No queries leave the page.
const searchResults = pages.slice(1).map(page => {
  const sections = page.body.split(/(?=<h[23] id=")/);
  return sections.map(section => {
    const match = section.match(/^<h[23] id="([\w-]+)">([^<]+)</);
    if (!match) return '';
    const [, id, title] = match;
    const fields = new Set([...section.matchAll(/<code>([\w.:-]+)<\/code>/g)].map(m => m[1]));
    return `<li data-fields="${[id, ...fields].join(' ')}"><a href="${page.path}#${id}">${title}<small>${page.label}</small></a></li>`;
  }).join('');
}).join('');

const search = `<button class="find" type="button" aria-label="Search bot docs" aria-haspopup="dialog" hidden>
  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
  <span>Search</span>
</button>
<dialog class="finder" aria-label="Search bot docs">
  <div><input type="search" autocomplete="off" aria-label="Section or API name" placeholder="Find a section or API name" autofocus>
    <button type="button" aria-label="Close search">×</button>
  </div>
  <p role="status" hidden>No matches. Try “reply” or “appNotice”.</p>
  <ul>${searchResults}
    <li data-fields="frames validation specification"><a href="${files}/schema.json">JSON Schema<small>v1</small></a></li>
    <li data-fields="wire protocol"><a href="${files}/protocol.md">Protocol (Markdown)<small>v1</small></a></li>
    <li data-fields="test conversations"><a href="${files}/fixtures/exchange.json">Exchange fixtures<small>v1</small></a></li>
    <li data-fields="rss go github"><a href="https://github.com/friendlyventures/pepper-rss">RSS Bot<small>Source code</small></a></li>
  </ul>
</dialog>`;
const arrow = '<span aria-hidden="true">→</span>';
const copy = '<button type="button" data-copy><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H3v12h2"/></svg><span aria-live="polite">Copy</span></button>';

// Samples are escaped at the source. Decorate their text without changing the clipboard value.
function snippets(html) {
  return html.replace(/<pre><code class="language-(\w+)">([\s\S]*?)<\/code><\/pre>/g, (_, lang, source) => {
    const json = lang === 'json';
    const code = json || lang === 'python'
      ? source.replace(/"(?:[^"\\\n]|\\.)*"|\b(?:await|with|raise|async|return|def|as|if|in|for|not|else|true|false|null|\d+)\b/g,
        (s, i) => {
          const kind = s[0] !== '"' ? 'lit' : source[i + s.length] === ':' ? 'key' : 'str';
          const token = json && /^"\S{32,}"$/.test(s) ? ' token' : '';
          return `<span class="${kind}${token}">${s}</span>`;
        })
      : source;
    return `<div class="snippet"><div class="format">${lang}</div><pre tabindex="0" aria-label="${lang} example"><code class="language-${lang}">${code}</code></pre>${copy}</div>`;
  });
}

function frame(object, id) {
  // Put the controls and their values first, with long identifiers below.
  const json = JSON.stringify(object, (_, v) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
    const { type, kind, actionId, text, view, blocks, eventId, requestId, ...rest } = v;
    return { type, kind, actionId, text, view, blocks, ...rest, eventId, requestId };
  }, 2).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  return `<div data-frame="${id}"${id === 'ui' ? '' : ' hidden'}>${snippets(`<pre><code class="language-json">${json}</code></pre>`)}</div>`;
}

const reply = {
  type: 'reply', eventId: 'a942ac01-671d-4a65-a58a-482bc209d951',
  requestId: '4e77bd03acbea18a8548f03795d3fd14c1fe0c81b7fb3c116ca8caabc86d90df',
  text: 'Try Pine Loop. It’s a 3 km walk through the pines.',
};
const [trails, watch] = trailPage.view.blocks;
const avatar = `<svg class="avatar" viewBox="0 0 48 48" aria-hidden="true">
  <circle cx="24" cy="24" r="24" fill="#ffd477"/><path d="M24 14V9" stroke="#342221" stroke-width="2"/>
  <circle cx="24" cy="8" r="3" fill="#c2371c"/><rect x="7" y="13" width="34" height="25" rx="9" fill="#db3c22"/>
  <rect x="11" y="18" width="26" height="15" rx="6" fill="#fff5d6"/><path d="M19 24v3m10-3v3" stroke="#342221" stroke-width="4" stroke-linecap="round"/></svg>`;

// Small landmarks along the path from worker to device.
const landmark = drawing => `<svg class="landmark" viewBox="0 0 120 84" aria-hidden="true">
  <ellipse cx="60" cy="74" rx="55" ry="6" fill="#477960" opacity=".24"/>
  ${drawing}
</svg>`;
const terminal = landmark(`
  <circle cx="90" cy="33" r="27" fill="#ffbc43"/>
  <g fill="#34695a"><path d="M4 68 22 24 40 68Z"/><path d="M82 69 98 33 115 69Z"/></g>
  <path d="M22 72V57m76 0v15" stroke="#593928" stroke-width="4"/>
  <rect x="25" y="21" width="69" height="49" rx="6" fill="#eb5b33"/>
  <rect x="31" y="27" width="57" height="37" rx="2" fill="#292735"/>
  <path d="m40 37 8 7-8 7m13 0h14" fill="none" stroke="#fbf4ce" stroke-width="4"/>
  <path d="M15 69h89l-6 7H21Z" fill="#ce3b1c"/>`);
const cabin = landmark(`
  <path d="M4 64 23 16 40 64Z" fill="#438161"/><path d="M16 67 38 3 58 67Z" fill="#286552"/>
  <path d="M23 73V60m15 0v12" stroke="#593928" stroke-width="4"/>
  <path d="M33 42 56 13 83 43V73H33Z" fill="#ffce6c"/>
  <path d="M79 42h29v31H79Z" fill="#db8539"/><path d="M83 17V6h8v18" fill="#8d4e32"/>
  <path d="M55 13h37l23 31H78Z" fill="#e54323"/><path d="M26 46 55 13 83 46" fill="none" stroke="#9b351c" stroke-width="6"/>
  <path d="M44 73V52h23v21" fill="#453533"/>
  <path d="M48 58h15m-15 7h15" stroke="#b2e1c3" stroke-width="3" stroke-dasharray="8 3 4"/>
  <circle cx="55" cy="36" r="5" fill="#a2482e"/>`);
const phone = landmark(`
  <circle cx="39" cy="35" r="29" fill="#ffbe48"/>
  <path d="M12 68 32 20 49 68Z" fill="#438161"/><path d="M68 69 89 13 110 69Z" fill="#2a604c"/>
  <g transform="rotate(8 60 40)">
    <rect x="39" y="4" width="44" height="73" rx="8" fill="#252334"/>
    <rect x="43" y="9" width="36" height="63" rx="5" fill="#fff4ca"/>
    <rect x="55" y="9" width="12" height="4" rx="2" fill="#252334"/>
    <path d="M48 31 56 19 62 26 66 22 74 31Z" fill="#477aa9"/>
    <path d="M48 38h24m-24 6h16" stroke="#65534c" stroke-width="3"/>
    <rect x="48" y="52" width="26" height="10" rx="4" fill="#e34423"/>
  </g>`);

const lab = `<section class="lab" id="playground" aria-labelledby="lab-title">
  <div class="lab-head">
    <h2 id="lab-title">Meet Scout</h2>
    <div class="switch" role="group" aria-label="Scout examples">
      <button data-demo="ui" aria-pressed="true">App</button>
      <button data-demo="reply" aria-pressed="false">Reply</button>
      <button data-demo="appNotice" aria-pressed="false">Notification</button>
    </div>
  </div>
  <div class="bench">
    <div class="wire">
      <div class="flow" aria-live="polite">Worker → Pepper</div>
      ${frame(trailPage,'ui')}${frame(watchEvent,'event')}${frame(reply,'reply')}${frame(trailNotice,'appNotice')}
    </div>
    <div class="map">
      <svg class="contours" viewBox="0 0 600 420" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs><path id="ring" d="M-154 6C-117-47-135-150-36-158S15-66 109-33 171 104 78 128 33 67-68 85-203 76-154 6Z"/></defs>
        ${['38 55','565 388'].map((at,i) => `<g transform="translate(${at}) rotate(${i?112:0})">
          ${Array.from({length:20},(_,n)=>`<use href="#ring" transform="scale(${(n+1)/9})"/>`).join('')}</g>`).join('')}
        <path class="trail" d="M-20 351Q33 372 68 310T140 253L420 201Q500 180 520 118T620 90"/>
      </svg>
      <div class="preview" data-example="ui">
        <div class="device"><div class="identity">${avatar}<div>Scout<small>${trailPage.view.title}</small></div>
          <details class="trailheads"><summary aria-label="Trailheads">•••</summary>
            <div><strong>${trailPage.view.menu[0].label}</strong>${trailPage.view.menu[0].blocks.map(b=>`<p>${b.text}</p>`).join('')}</div>
          </details>
        </div>
          <div class="segments" role="group" aria-label="Choose a trail">
            ${trails.options.map((option,i)=>`<button aria-pressed="${!i}" disabled>${option.label}</button>`).join('')}
          </div>
          <div aria-live="polite">${trails.options.map((option,i)=>`<p class="conditions"${i?' hidden':''}>${option.blocks[0].text}</p>`).join('')}</div>
          <noscript><a href="/bots/apps#publish">See both trails and the JSON example →</a></noscript>
          <button class="watch" aria-pressed="false">${watch.label}</button>
        </div>
      </div>
      <div class="preview" data-example="reply" hidden>
        <div class="device chat"><div class="identity">${avatar}Scout</div>
          <p class="ask">Any short hikes nearby?</p><p class="answer">${reply.text}</p>
        </div>
      </div>
      <div class="preview" data-example="appNotice" hidden>
        <div class="device notice">${avatar}<div><strong>Scout</strong><br>${trailNotice.text}</div></div>
      </div>
      <span class="sim">Local preview</span>
    </div>
  </div>
  <div class="hint" aria-live="polite">
    <div data-info="ui">Switch trails on the device. Tap <b>Watch Bridge Trail</b> to see the event Scout receives. <a href="/bots/apps#publish">Build this view ${arrow}</a></div>
    <div data-info="event" hidden>Pepper sends an <code>action</code> event to Scout. Tap again to see the original page. <a href="/bots/apps#actions">Handle the event ${arrow}</a></div>
    <div data-info="reply" hidden><label>Change Scout’s reply <input autocomplete="off" maxlength="100" value="${reply.text}" placeholder="Write a trail tip"></label> <a href="/bots/start#say-hello">Try a real reply ${arrow}</a></div>
    <div data-info="appNotice" hidden>Scout can alert hikers when a trail reopens. Their preview and mute settings apply. <a href="/bots/apps#notices">Send an alert ${arrow}</a></div>
  </div>
</section>`;

const home = `<div class="hero">
  <div><h1>Build a bot that<br><em>feels like an app.</em></h1>
    <p>Turn a conversation into a trail guide, a feed reader or a live dashboard. Your bot sends JSON. Pepper draws the controls on every device.</p>
    <div class="actions"><a class="cta" href="/bots/start">Build your first bot ${arrow}</a><a href="/bots/reference">API reference ${arrow}</a></div>
  </div>
  <img src="/site/scout.webp" fetchpriority="high" width="1260" height="630" alt="Scout, a small red robot with a backpack, studies a trail map in the mountains.">
</div>
${lab}
<section class="how"><h2>How it works</h2>
  <div class="route">
    <section>${terminal}<h3>Your worker</h3><p>Run a program wherever you like. It opens one connection to your Pepper node. You don’t need a public webhook.</p><a href="/bots/start#run-the-worker">Connect a worker ${arrow}</a></section>
    <section>${cabin}<h3>Pepper Node</h3><p>Your node checks who can see each view and routes taps back to your program. A private response can stay between the bot and one group member.</p><a href="/bots/reference#actions">Explore actions ${arrow}</a></section>
    <section>${phone}<h3>The app</h3><p>Send a new view with the same ID to update a page in place. People can switch between a tab and chat, or open a bot as a standalone app.</p><a href="/bots/apps">Design an app ${arrow}</a></section>
  </div>
</section>
<section class="rss"><div><h2>Inside RSS Bot</h2>
  <p>See how a real Pepper app turns feeds into articles, marks new stories and manages subscriptions from a menu.</p></div>
  <a href="https://github.com/friendlyventures/pepper-rss">Read the Go source ↗</a></section>`;

function article(page) {
  const next = pages[pages.indexOf(page) + 1];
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
      <div class="pager"><a href="/bots">← Bot API</a>
      ${next ? `<a href="${next.path}">${next.label} ${arrow}</a>` : `<a href="${files}/fixtures/exchange.json">Test conversations ↗</a>`}</div>
    </article>
  </div>`;
}

export function botDocs(path) {
  const page = pages.find(p => p.path === path);
  if (!page) return;
  const content = `<a class="skip" href="#main">Skip to content</a>
    <header><div class="wrap">
      <a class="brand" href="/" aria-label="Pepper home"><svg><use href="#pepper-cayenne"/></svg><svg><use href="#pepper-sans"/></svg></a>
      <a class="index" href="/bots">Bot API</a>
      <nav aria-label="Bot documentation">${pages.slice(1).map(p=>`<a href="${p.path}"${page===p?' aria-current="page"':''}>${p.label}</a>`).join('')}</nav>
      ${search}
      <button class="pw-theme" type="button" aria-label="Use dark theme"><svg><use href="#pw-moon"/></svg></button>
    </div></header>
    <main id="main" class="wrap">${page.body ? article(page) : home}</main>
    <footer class="wrap"><a href="/">Pepper</a><a href="${files}/protocol.md">Protocol</a><a href="${files}/schema.json">JSON Schema</a><a href="https://docs.peppermessenger.com/llms.txt">llms.txt</a><a href="/privacy.html">Privacy</a></footer>`;
  return [page.title, content, false, page.intro];
}
