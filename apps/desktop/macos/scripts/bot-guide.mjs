// Only committed guide prose is rendered. Contact links and bot data never enter Markdown.
import { readFileSync } from 'node:fs';
import { marked } from 'marked';
import { artwork, wordmark } from '../../../../packages/brand/mark.mjs';
import { themeCSS } from '../../../../packages/brand/theme.mjs';

const site = 'https://docs.peppermessenger.com/';
const base = site + 'bots/v1/';
const pages = { start: 'Overview', examples: 'Examples', protocol: 'API reference', changes: 'Changelog' };
const page = process.argv[2];
if (!Object.hasOwn(pages, page)) throw new Error('Unknown bot guide');
const markdown = base + page + '.md';
const canonical = key => key === 'start' ? site + 'bots/' : base + key + '.html';
const renderer = new marked.Renderer();
const sections = [];
const ids = new Set();
const escapeHtml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

// Keep published bookmarks working when a section gets a clearer name.
const aliases = {
  start: {
    'create-basket': ['create-scout'],
    'your-first-bot': ['try-a-trail-guide', 'choose-what-the-bot-does'],
    'who-can-use-your-bot': ['optional-access-limits', 'check-what-the-bot-receives', 'optional-private-alerts-and-commands'],
    groups: ['optional-group-setup'],
    'sharing-a-bot': ['share-a-bot-with-another-node'],
    'building-your-own': ['connect-your-own-bot', 'implement-the-connection', 'iroh-references'],
  },
  examples: {
    'chat-with-basket': ['chat-with-scout'],
    'receive-reactions': ['optional-example-receive-reactions'],
    'answer-in-one-group': ['optional-example-reply-in-one-group'],
    'post-an-update': ['optional-example-post-one-update-to-a-test-group'],
  },
}[page] ?? {};

renderer.heading = function (token) {
  const tag = 'h' + token.depth;
  const title = this.parser.parseInline(token.tokens);
  const slug = token.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  let id = slug;
  for (let i = 2; ids.has(id); i++) id = slug + '-' + i;
  ids.add(id);
  if (token.depth === 2) {
    const label = escapeHtml(token.text);
    sections.push(`<a href="#${id}">${label}</a>`);
  }
  const bookmarks = (Object.hasOwn(aliases, id) ? aliases[id] : []).map(old => `<span id="${old}"></span>`).join('');
  return `<${tag} id="${id}">${bookmarks}${title}</${tag}>\n`;
};
const table = renderer.table.bind(renderer);
renderer.table = token => `<div class="table" tabindex="0">${table(token)}</div>`;
const code = renderer.code.bind(renderer);
renderer.code = token => {
  const html = code(token).replace('<pre>', '<pre tabindex="0">');
  // Wrap long event frames between fields without inserting bytes into copied JSON.
  return token.lang === 'json' || token.lang === 'jsonl' ? html.replaceAll(',', ',<wbr>') : html;
};

// Resolve links against the Markdown URL even on the unversioned /bots/ page.
// Leave the downloadable source and external links alone.
const article = marked.parse(readFileSync(0, 'utf8'), {
  renderer,
  walkTokens(token) {
    if (token.type === 'html') throw new Error('Raw HTML is not allowed in bot guides');
    if (token.type !== 'link' || token.href.startsWith('#')) return;
    const url = new URL(token.href, markdown);
    if (!url.href.startsWith(base)) return;
    const target = Object.keys(pages).find(key => url.pathname === '/bots/v1/' + key + '.md');
    token.href = target ? canonical(target) + url.search + url.hash : url.href;
  },
});
const nav = Object.entries(pages).map(([key, label]) =>
  `<a href="${canonical(key)}"${key === page ? ' aria-current="page"' : ''}>${label}</a>`
).join('\n');
const contents = sections.length > 1
  ? `<nav aria-label="On this page" class="contents">
      <details><summary>On this page</summary>${sections.join('\n')}</details>
      <div><strong>On this page</strong>${sections.join('\n')}</div>
    </nav>`
  : '';

process.stdout.write(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${pages[page]} · Pepper bots</title>
<link rel="canonical" href="${canonical(page)}">
<link rel="alternate" type="text/markdown" href="${markdown}">
<style>
${themeCSS}
* { box-sizing:border-box }
body { margin:0; background:var(--background); color:var(--text); font:1rem/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; overflow-wrap:anywhere }
a { color:var(--primary); text-underline-offset:.18em }
a:hover { color:var(--primaryHover) }
:focus-visible { outline:2px solid var(--primary); outline-offset:4px }
[id] { scroll-margin-top:6rem }
header { background:var(--background); border-bottom:1px solid var(--line); position:sticky; top:0; z-index:1 }
.skip { position:fixed; top:-5rem; left:.75rem; background:var(--background); padding:.5rem; z-index:2 }
.skip:focus { top:.5rem }
.bar, main, footer { width:min(90%,67rem); margin:auto }
.bar, .brand, .tabs, footer { display:flex; align-items:center }
.bar { justify-content:space-between; gap:1.25rem; font-size:.92rem; font-weight:550 }
.bar a, .contents a { text-decoration:none; color:var(--muted) }
.bar a:hover, .contents a:hover, .tabs a[aria-current] { color:var(--primary) }
.bar .brand { gap:.4rem; color:var(--text); font-size:1.06rem; letter-spacing:-.03em }
.brand span { border-left:1px solid var(--line); padding-left:.8rem; margin-left:.4rem }
.tabs { gap:clamp(1rem,3vw,2.25rem) }
.tabs a { padding:1.35rem 0; border-bottom:2px solid transparent }
.tabs a[aria-current] { border-color:currentColor }
.raw { display:flex; align-items:center; gap:.4rem }
main { display:grid; grid-template-columns:minmax(0,45rem) minmax(14.5rem,1fr); gap:clamp(2rem,calc(25vw - 13rem),6rem); padding:3.5rem 0 }
article { grid-area:1/1; min-width:0 }
.contents { align-self:start; position:sticky; top:7rem; max-height:calc(100dvh - 9rem); overflow:auto; font-size:.92rem; line-height:1.4 }
.contents div { border-left:1px solid var(--line); padding-left:1.25rem }
.contents strong { display:block; margin-bottom:.5rem }
.contents a { display:block; padding:.36rem 0 }
.contents a:focus-visible { outline-offset:-2px }
.contents details { display:none }
h1, h2, h3, h4 { line-height:1.2; letter-spacing:-.032em; margin:1.65em 0 .45em; text-wrap:balance }
h1 { font-size:clamp(2rem,5vw,2.8rem); letter-spacing:-.045em; margin:0 }
h1+p { color:var(--muted); font-size:1.15rem; line-height:1.55 }
h2 { font-size:clamp(1.4rem,3vw,1.75rem) }
h3 { font-size:1.2rem; letter-spacing:-.02em }
h2 span[id], h3 span[id] { display:block }
h2:target, h3:target, :is(h2,h3):has(>span:target) { color:var(--primary) }
p { margin:.85em 0 }
code { font:.9em/1.55 ui-monospace,Menlo,Consolas,monospace; background:var(--surface); border-radius:.3rem; padding:.08em .25em }
pre, .table { overflow:auto; margin:1rem 0; border:1px solid var(--line); border-radius:.75rem }
pre { background:var(--panel); padding:1rem; line-height:1.5; font-size:.95rem }
pre code { background:none; padding:0 }
pre :is(.language-json,.language-jsonl) { white-space:pre-wrap }
table { width:100%; border-collapse:collapse; font-size:.93rem; line-height:1.5; text-align:left; overflow-wrap:normal }
th { background:var(--panel) }
td, th { padding:.6rem .75rem; vertical-align:top }
tr+tr, tbody { border-top:1px solid var(--line) }
blockquote { margin:1.25rem 0; padding-left:1rem; border-left:3px solid var(--primary) }
ol, ul { padding-left:1.4em }
li { margin:.5em 0 }
li::marker { color:var(--primary); font-weight:650 }
footer { flex-wrap:wrap; gap:.6rem 1.5rem; border-top:1px solid var(--line); padding:1.25rem 0 3rem; font-size:.93rem }
@media (max-width:58rem) {
  header { position:static }
  [id] { scroll-margin-top:1rem }
  .bar { flex-wrap:wrap; gap:0; padding-top:1rem }
  .tabs { order:1; width:100%; justify-content:space-between; font-size:clamp(.8rem,3.6vw,.95rem); gap:.25rem }
  .tabs a { padding:1rem 0 .7rem }
  main { display:block; max-width:45rem; padding:1.25rem 0 2rem }
  .contents { position:static; margin:0 0 1.5rem; overflow:visible; max-height:none }
  .contents div { display:none }
  .contents details { display:block }
  .contents summary { font-weight:600; cursor:pointer; padding:.45rem 0 }
  .contents a { padding:.65rem 0; border-top:1px solid var(--line) }
}
@media (max-width:22rem) {
  .brand span, .raw svg { display:none }
}
@media print {
  header, footer, .contents { display:none }
  main { display:block; width:100%; padding:0 }
  pre { white-space:pre-wrap }
}
</style>
</head>
<body id="top">
<a class="skip" href="#guide">Skip to article</a>
<header>
  <div class="bar">
    <a class="brand" href="https://peppermessenger.com/" aria-label="Pepper home">${artwork({ size: 30 })}${wordmark({ width: 84 })}<span>Bots</span></a>
    <nav class="tabs" aria-label="Bot guide">${nav}</nav>
    <a class="raw" href="${markdown}" aria-label="Markdown source">
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 5-4 5 4 5m10-10 4 5-4 5M12 3 8 17"/></svg> Markdown
    </a>
  </div>
</header>
<main>
  ${contents}
  <article id="guide">${article}</article>
</main>
<footer>
  <a href="${base}examples.html#download-the-chat-examples">Sample bots</a>
  <a href="${base}schema.json">JSON Schema</a>
  <a href="${base}fixtures/exchange.json">Test fixtures</a>
  <a href="${site}llms.txt">llms.txt</a>
  <a href="#top">Back to top ↑</a>
</footer>
</body></html>
`);
