import { releases } from './changelogData.js';
import { releaseTitle } from './changelog.js';

const url = 'https://peppermessenger.com/changelog';
const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function changelogFeed() {
  const items = releases.slice(0, 50).map(({ date, id, builds, changes }) => {
    const link = url + '#' + id;
    // RSS readers render descriptions as HTML after decoding XML entities.
    const description = changes.map(change => '<p>' + xml(change) + '</p>').join('');
    return `<item>
      <title>${xml(releaseTitle(builds))}</title>
      <link>${link}</link>
      <guid>${link}</guid>
      <pubDate>${new Date(date).toUTCString()}</pubDate>
      <description>${xml(description)}</description>
    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
  <title>Pepper changelog</title>
  <link>${url}</link>
  <atom:link href="${url}.xml" rel="self" type="application/rss+xml"/>
  <description>Release notes for the Pepper apps and Pepper Node.</description>
  ${items.join('\n')}
</channel></rss>`;
}
