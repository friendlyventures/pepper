import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { contactLink } from '../contactLink.ts';
import { connectLink, nodeLink } from '../nodeLink.ts';
import { isPublicPage } from '../links/publicPreview.ts';
import publicCases from '../../../packages/relay-routing/src/public-cases.json' with { type: 'json' };
import { isMapLink } from '../links/mapsPreview.ts';
import maps from '../../../packages/relay-routing/src/maps-cases.json' with { type: 'json' };
import { linkCaption, linkCard } from '../links/linkCard.ts';

// Substitute the native policy/HTTP boundary so an accidental request during
// render is observable without contacting a real website.
const requests = [];
const product = 'https://www.totalwine.com/wine/red-wine/cabernet-sauvignon/girard-artistry-red-napa-valley/p/95060750?s=&igrules=true';
const social = 'https://x.com/example/status/123456789?Ow=ab_C-d&s=12';
const tiktok = 'https://www.tiktok.com/@example/video/123456789';
const thumbnail = { jpeg: '/9j/2Q==', width: 114, height: 400 };
export function requireNativeModule(name) {
  assert.equal(name, 'PepperIroh');
  return {
    canPreview: href => !!publicCases[href] || isMapLink(href) || href === social || href === tiktok || href === product ||
      /^https:\/\/peppermessenger\.com(?:\/|$)/.test(href) || /^https:\/\/www\.example\.org\/[a-z]+$/.test(href),
    async preview(href) {
      requests.push(href);
      if (href === product || href.endsWith('/product')) {
        return JSON.stringify({ title: 'Girard Artistry Red Napa Valley', image: thumbnail });
      }
      return JSON.stringify({ title: ' Title\u202e\nTest ', description: '🔗'.repeat(300) });
    },
  };
}
let createComposerPreviews, createLinkPreview, pendingLink, messageContent, messageLinks, sharedLinkDetails;
let messageCopy, messageLinkRanges;
before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === '../mentions') return next(name + '.ts', context);
      if (name === 'expo') return { url: import.meta.url, shortCircuit: true };
      return next(name.startsWith('./') && !name.endsWith('.ts') ? name + '.ts' : name, context);
    },
  });
  try {
    ({ createComposerPreviews } = await import('../links/composerPreview.ts'));
    ({ messageLinks } = await import('../links/messageLinks.ts'));
    ({ messageCopy, messageLinkRanges } = await import('../links/messageCopy.ts'));
    ({ createLinkPreview, pendingLink, messageContent } = await import('../links/preview.ts'));
    ({ sharedLinkDetails } = await import('../sharedMedia.ts'));
  }
  finally { hooks.deregister(); }
});

test('copy a standalone URL once, independent of preview state, and keep prose separately', () => {
  const href = 'https://example.org/story?a=1&b=2#section';
  for (const message of [
    { body: href },
    { body: href, linkPreview: { href: 'https://example.org/other', title: 'Other' } },
    { body: href, linkPreviewRemoved: true },
    { body: href, previewPending: true },
    { body: '  example.org/story?a=1&b=2#section\n' },
  ]) {
    assert.deepEqual(messageCopy(message), { copyLink: href, copyText: false });
  }
  assert.deepEqual(messageCopy({ body: 'Read ' + href + ' today' }), { copyLink: href, copyText: true });
  assert.deepEqual(messageCopy({ body: 'Plain text' }), { copyLink: undefined, copyText: true });
  assert.deepEqual(messageCopy({ body: '`' + href + '`' }), { copyLink: undefined, copyText: true });
});

test('a pressed link resolves from the rendered text, even after emoji and identical Markdown labels', () => {
  const first = 'https://example.org/one';
  const second = 'https://example.org/two?sort=a%20b#today';
  const body = '🌷 **Go** [here](' + first + ') or [here](' + second + ').';
  const { parts, links } = messageContent(body);
  assert.deepEqual(messageLinkRanges(parts), [
    { start: 6, length: 4, href: first },
    { start: 14, length: 4, href: second },
  ]);
  assert.deepEqual(messageCopy({ body }, second, links), { copyLink: second, copyText: true });
  assert.deepEqual(messageCopy({ body }), { copyLink: undefined, copyText: true });
  assert.deepEqual(messageCopy({ body: first }, second), { copyLink: undefined, copyText: true });
});

test('only a paste matching the eligible draft can start a preview, and dismissal wins over its completion', async () => {
  const store = createComposerPreviews(null);
  const start = requests.length;
  const link = 'https://www.example.org/product';
  const map = 'https://maps.app.goo.gl/Example123?g_st=ic';
  const body = map + ' ' + link;
  assert.equal(store.match('a', link, link), false);
  store.setSupport({ rich: true, social: true, maps: false, saved: false, local: 'self' });
  assert.equal(store.match('self', link, link), false);
  assert.equal(store.match('a', link + '#secret', link), false);
  assert.equal(store.match('a', link + 'suffix', link), false);
  assert.equal(store.current('a', body), undefined);
  assert.equal(requests.length, start);
  assert.ok(store.match('a', body, link));
  const pending = store.current('a', body).pending;
  assert.ok(pending);
  assert.equal(store.current('b', body), undefined);
  assert.ok(store.match('a', body, link));
  store.dismiss('a', body);
  await pending;
  assert.equal(store.current('a', body).page, null);
  assert.equal(store.current('a', body).card, undefined);
  assert.deepEqual(requests.slice(start), [link]);
});

test('a photo caption renders a formatted list, labeled destination and quote without changing the source', () => {
  const url = 'https://github.com/shayne/dot-telegram-bridge';
  const body = [
    '**Blossie’s Markdown test 🌸**', '', '- *Italic text*', '- **Bold text**',
    '- ~~Strikethrough~~', '- `Inline code`', `- [GitHub](${url})`, '', '> Hello from Pepper!',
  ].join('\n');
  const { text, parts, links, codes } = messageContent(body);
  assert.equal(text, [
    'Blossie’s Markdown test 🌸', '', '• Italic text', '• Bold text', '• Strikethrough',
    '• Inline code', '• GitHub', '', '▎Hello from Pepper!',
  ].join('\n'));
  assert.ok(parts.find(p => p.text === 'Italic text')?.italic);
  assert.ok(parts.find(p => p.text === 'Bold text')?.bold);
  assert.ok(parts.find(p => p.text === 'Strikethrough')?.strike);
  assert.ok(parts.find(p => p.text === 'Hello from Pepper!')?.quote);
  assert.deepEqual(codes, ['Inline code']);
  assert.deepEqual(links.map(p => [p.text, p.href]), [['GitHub', url]]);
});

test('labeled links retain their label and apply preview policy to the original destination', async () => {
  const href = 'https://www.example.org/product';
  const body = '[Read more](' + href + ')';
  const before = requests.length;
  const preview = await createLinkPreview(body);
  assert.equal(preview.href, href);
  const content = messageContent(body, preview);
  assert.equal(content.text, 'Read more');
  assert.equal(linkCard(content).standalone, false);
  for (const target of ['https://www.example.org/a/../product', 'https://www.example.org:443/product']) {
    const masked = '[' + href + '](' + target + ')';
    assert.equal(await createLinkPreview(masked), null);
    assert.equal(messageContent(masked, preview).card, null);
  }
  for (const unsafe of ['[open](javascript:alert(1))', '[x](https://you@host.org)', '![image](' + href + ')']) {
    assert.deepEqual(messageContent(unsafe).links, []);
    assert.equal(await createLinkPreview(unsafe), null);
  }
  assert.deepEqual(requests.slice(before), [href]);
});

test('block formatting preserves mentions, escaped punctuation and code boundaries', () => {
  const body = '## News 🌷\n> _Hey **Eric**_\n\\*literal\\* user_name_here\n```md\n> [x](https://example.org)\n```';
  const content = messageContent(body, undefined, [{ id: 'eric', start: body.indexOf('Eric'), length: 4 }]);
  assert.equal(content.parts[0].heading, 2);
  const mention = content.parts.find(p => p.mentionId === 'eric');
  assert.ok(mention.quote && mention.italic && mention.bold);
  assert.ok(content.text.includes('*literal* user_name_here'));
  assert.deepEqual(content.links, []);
  assert.deepEqual(content.codes, ['> [x](https://example.org)']);
});

test('shared links use only the matching stored card, even in a multi-link caption', () => {
  const start = requests.length;
  const other = 'https://www.example.org/Trip%20photos?secret=foo#here';
  const linkPreview = { href: product, title: 'Wine', image: thumbnail };
  const message = { body: 'See ' + product + ' or ' + other, image: {}, linkPreview };
  const card = sharedLinkDetails(message, product);
  assert.equal(card.title, 'Wine');
  assert.equal(card.host, 'totalwine.com');
  assert.equal(card.image, 'data:image/jpeg;base64,' + thumbnail.jpeg);
  assert.equal(sharedLinkDetails(message, other).title, 'Trip photos');
  assert.equal(sharedLinkDetails(message, other).image, undefined);
  assert.equal(sharedLinkDetails({ ...message, linkPreviewRemoved: true }, product).image, undefined);
  assert.equal(sharedLinkDetails({ ...message, body: other }, product).image, undefined);
  const gist = sharedLinkDetails({}, 'https://gist.github.com/user/12345678abcdef0123');
  assert.equal(gist.title, 'gist.github.com');
  assert.equal(gist.subtitle, 'user / 123456…0123');
  assert.equal(requests.length, start);
});

test('link targets exclude sentence punctuation without changing the displayed message', () => {
  const body = 'Try https://peppermessenger.com/, (https://example.org/wiki/A_(B)).\nAlso www.site.org/a?x=1&y=2#notes!';
  const parts = messageLinks(body);
  assert.equal(parts.map(p => p.text ?? p).join(''), body);
  assert.deepEqual(parts.filter(p => p.href).map(p => p.href), [
    'https://peppermessenger.com/',
    'https://example.org/wiki/A_(B)',
    'https://www.site.org/a?x=1&y=2#notes',
  ]);
});

test('bare domains open over HTTPS with the original spelling and no automatic preview', async () => {
  const body = 'peppermessenger.com coming soon (Docs.Example.co.uk:8443/wiki/A_(B)?q=1#notes).';
  const content = messageContent(body);
  assert.equal(content.text, body);
  assert.deepEqual(content.links.map(link => [link.text, link.href]), [
    ['peppermessenger.com', 'https://peppermessenger.com/'],
    ['Docs.Example.co.uk:8443/wiki/A_(B)?q=1#notes', 'https://docs.example.co.uk:8443/wiki/A_(B)?q=1#notes'],
  ]);
  assert.equal(messageContent('**site.dev**').links[0].bold, true);
  assert.equal(messageContent('[Docs](docs.rs/mycrate)').links[0].href, 'https://docs.rs/mycrate');
  const before = requests.length;
  assert.equal(await createLinkPreview(body), null);
  assert.deepEqual(requests.slice(before), []);
});

test('domain-like prose, mentions, unsafe URLs and protected Markdown stay out of links', () => {
  const text = 'amy.me a@site.org mailto:me@site.org ftp://site.org host.local 127.0.0.1/path ' +
    'foo.ts.net photo.png archive.zip README.md film.mov node.js v1.0.0 bad..org bad-.com ' +
    '-bad.org path/site.org site.org@evil.com site.org\\evil.com site.org\u202e.net ' +
    '`example.com` [bad](javascript:example.com) hello.fooBarBaz **bold**';
  const content = messageContent(text, undefined, [{ id: 'amy', start: 0, length: 6 }]);
  assert.deepEqual(content.links, []);
  assert.equal(content.parts[0].mentionId, 'amy');
  assert.equal(content.parts.at(-1).bold, true);
});

test('credentials, spoofed URLs and non-web schemes stay plain text alongside a valid web link', () => {
  const body = 'javascript:alert(1) file:///tmp/www.site.org https://site.org@evil.net/ https://example.org\\evil https:///path https://a\u202eb.com http://[::1]:8080';
  assert.deepEqual(messageLinks(body).filter(p => p.href).map(p => p.href), ['http://[::1]:8080/']);
});

test('only a send fetches the first eligible URL, and the card can never substitute a target', async () => {
  const before = requests.length;
  const body = 'http://plain.example/ www.example.org/login/../hidden www.example.org/first https://www.example.org/second';
  const href = 'https://www.example.org/first';
  const page = { href, title: 'Title Test', description: '🔗'.repeat(280) };
  assert.equal(messageContent(body).card, null);
  assert.equal(messageContent(body, { ...page, href: 'https://www.example.org/second' }).card, null);
  assert.equal(messageContent(body, { ...page, href: 'javascript:alert(1)' }).card, null);
  const { card } = messageContent(body, { ...page, title: 'Title\u2067Test' });
  assert.equal(card.link.href, href);
  assert.equal(card.link.host, 'www.example.org');
  assert.deepEqual(card.page, page);
  assert.deepEqual(requests.slice(before), []);
  assert.deepEqual(await createLinkPreview(body), page);
  assert.deepEqual(requests.slice(before), [href]);
  const removed = messageContent(body);
  assert.equal(removed.card, null);
  assert.equal(removed.links.length, 4);
  assert.deepEqual(requests.slice(before), [href]);
});

test('code copies exact whitespace and stays out of links and automatic previews', async () => {
  const before = requests.length;
  const hidden = 'https://www.example.org/hidden';
  const inline = '  a  b\t**literal** ' + hidden + ' ';
  const block = '  const url = `' + hidden + '`;\r\n\tlog(url);  \r\n';
  const body = '`' + inline + '`\n```ts\r\n' + block + '\r\n```';
  const content = messageContent(body, { href: hidden, title: 'Hidden' });
  assert.deepEqual(content.codes, [inline, block]);
  assert.equal(content.text, inline + '\n' + block);
  assert.deepEqual(content.links, []);
  assert.equal(content.card, null);
  assert.equal(await createLinkPreview(body), null);

  const href = 'https://www.example.org/visible';
  const mixed = body + '\n**' + href + '**.';
  const page = await createLinkPreview(mixed);
  assert.deepEqual(requests.slice(before), [href]);
  assert.equal(messageContent(mixed, page).card.link.href, href);
});

test('a product preview preserves its tap target, skips legacy queries and never fetches on display', async () => {
  const start = requests.length;
  assert.equal(await createLinkPreview(product, false), null);
  const page = await createLinkPreview(product, true);
  assert.equal(page.href, product);
  assert.deepEqual(messageContent(product, page).card.page.image, thumbnail);
  assert.equal(messageContent(product, page).card.link.href, product);
  for (const image of [{ ...thumbnail, width: 641 }, { ...thumbnail, jpeg: 'https://other.example/img' },
    { ...thumbnail, jpeg: '/9j/' + 'a'.repeat(16384) }]) {
    const { card } = messageContent(product, { ...page, image });
    assert.equal(card.page.image, undefined);
    assert.equal(card.page.title, page.title);
  }
  assert.deepEqual(requests.slice(start), [product]);
  const href = 'https://www.example.org/product';
  const legacy = await createLinkPreview(href, false);
  assert.deepEqual(legacy, { href, title: page.title });
});

test('nested formatting preserves literal code, URL paths and unfinished text', () => {
  const url = 'https://example.org/__name__/path';
  const content = messageContent('**bold __both__ `x`** ~~strike~~ ' + url + ' **unfinished');
  assert.equal(content.text, 'bold both x strike ' + url + ' **unfinished');
  assert.deepEqual(content.parts.filter(p => p.bold === true), [
    { text: 'bold ', bold: true }, { text: 'both', bold: true, italic: true }, { text: ' ', bold: true },
  ]);
  assert.deepEqual(content.parts.find(p => p.code), { text: 'x', code: true });
  assert.equal(content.parts.find(p => p.strike === true).text, 'strike');
  assert.equal(content.links[0].href, url);
});

test('private invitations keep their full targets in chat and identify their purpose without a preview', async () => {
  const id = 'a1'.repeat(32), code = 'a_-'.repeat(14) + 'A';
  const node = nodeLink({ id, code });
  const contact = contactLink({ id, name: 'Jo + Alex & #node= 👏' }, code);
  const count = requests.length;
  for (const [url, title] of [
    [contact, 'Contact invitation'], [node, 'Node invitation'],
    [connectLink(id), 'Account recovery'], ['https://peppermessenger.com/pair#link=' + id, 'Desktop sign-in'],
  ]) {
    const body = 'See (' + url + ').';
    const content = messageContent(body);
    assert.equal(content.text, body);
    assert.deepEqual(content.links.map(link => link.href), [url]);
    assert.equal(await createLinkPreview(body), null);
    const details = sharedLinkDetails({ body }, url);
    assert.equal(details.title, title);
    assert.equal(details.subtitle, undefined);
  }
  assert.equal(requests.length, count);
});

test('mentions use original UTF-16 positions alongside formatting and leave links and code intact', () => {
  const body = '🛶 **Hi** __Eric__ `Eric` https://site.org/Eric Eric';
  const ranges = Array.from(body.matchAll(/Eric/g), (m, i) => ({ id: 'peer-' + i, start: m.index, length: 4 }));
  const { parts, links, codes, text } = messageContent(body, undefined, ranges);
  assert.equal(text, '🛶 Hi Eric Eric https://site.org/Eric Eric');
  assert.deepEqual(parts.filter(p => p.mentionId), [
    { text: 'Eric', mentionId: 'peer-0', bold: true, italic: true },
    { text: 'Eric', mentionId: 'peer-3', bold: true },
  ]);
  assert.deepEqual(codes, ['Eric']);
  assert.equal(links[0].href, 'https://site.org/Eric');
  assert.deepEqual(messageContent(body, undefined, [null, ranges[0]]), messageContent(body));
});

test('social cards keep the original link and wait for node support without changing old cards', async () => {
  for (const href of [social, tiktok]) {
    const start = requests.length;
    assert.equal(await createLinkPreview(href), null);
    assert.equal(await createLinkPreview(href, false, true), null);
    const body = 'Shared (' + href + ').';
    const page = await createLinkPreview(body, true, true);
    assert.equal(page.href, href);
    assert.equal(messageContent(body, page).card.link.href, href);
    assert.equal(messageContent(body, { ...page, href: href + '1' }).card, null);
    assert.equal(pendingLink(messageContent(body).links)?.href, href);
    assert.equal(pendingLink(messageContent(body + ' ' + product).links), undefined);
    const oldCard = { href: product, title: 'Old card' };
    assert.equal(messageContent(body + ' ' + product, oldCard).card.link.href, product);
    assert.deepEqual(requests.slice(start), [href]);
  }
});

test('desktop eligibility matches the shared native public page policy', () => {
  for (const [raw, lookup] of Object.entries(publicCases)) {
    assert.equal(isPublicPage(raw), lookup !== null, raw);
  }
});

test('new page previews require node support and retain the original tap target after tracking removal', async () => {
  const raw = 'https://www.amazon.com/dp/B0F37YL8T8?ref=fed_asin_title';
  const before = requests.length;
  assert.equal(await createLinkPreview(raw, true, true, true), null);
  const page = await createLinkPreview(raw, true, true, true, true);
  assert.equal(page.href, raw);
  assert.equal(messageContent(raw, page).card.link.href, raw);
  assert.equal(messageContent(raw, { ...page, href: publicCases[raw] }).card, null);
  const old = { href: product, title: 'Wine' };
  assert.equal(messageContent(raw + ' ' + product, old).card.link.href, product);
  assert.deepEqual(requests.slice(before), [raw]);
});

test('map selection matches the native URL policy on the unmodified input', () => {
  for (const [raw, lookup] of Object.entries(maps)) {
    assert.equal(isMapLink(raw), lookup !== null, raw);
  }
});

test('shared places open the original URL and never fetch while rendering or on older nodes', async () => {
  for (const href of ['https://maps.app.goo.gl/Example123?g_st=ic', 'https://maps.google.com/?q=Coffee%20Shop&hl=en',
    'https://maps.apple.com/?q=Cafe&address=10+Main+St', 'https://www.google.com/maps/place/Market+Hall']) {
    const start = requests.length;
    const body = 'Meet here\n' + href;
    assert.equal(await createLinkPreview(body, true, true), null);
    const page = await createLinkPreview(body, true, true, true);
    assert.equal(page.href, href);
    const result = linkCard(messageContent(body, { href, title: 'Cafe · 4.5★ (20) · Coffee', description: '10 Main St' }));
    assert.equal(result.standalone, false);
    assert.equal(result.link.href, href);
    assert.equal(result.label, 'Cafe, 10 Main St, 4.5★ (20) · Coffee, ' + new URL(href).host);
    assert.deepEqual(result.place, { name: 'Cafe', details: '4.5★ (20) · Coffee', address: '10 Main St' });
    assert.equal(messageContent(body + ' ' + social, { href: social, title: 'Post' }).card.link.href, social);
    assert.equal(messageContent(body, { ...page, href: href + '1' }).card, null);
    assert.deepEqual(requests.slice(start), [href]);
  }
});

test('only a separate URL line can become a card beside its original caption', () => {
  const url = 'https://www.example.org/first';
  for (const after of [true, false]) {
    const body = after ? url + '\nSee this' : 'See this\r\n' + url;
    for (const preview of [undefined, { href: url, title: 'Example' }]) {
      const content = messageContent(body, preview);
      assert.deepEqual(linkCaption(content), { text: 'See this', after });
      assert.equal(content.text, body);
    }
  }
  for (const body of ['See ' + url, url + ' please', 'See\n' + url + '\nplease',
    url + '\n' + url, '**See this**\n' + url, '[Here](' + url + ')\nSee this', url + '\nTwo\nlines']) {
    assert.equal(linkCaption(messageContent(body)), undefined, body);
  }
});
