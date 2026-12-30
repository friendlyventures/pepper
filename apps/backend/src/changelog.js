import { releases } from './changelogData.js';

const platforms = { ios: 'iOS', android: 'Android', mac: 'macOS', windows: 'Windows', linux: 'Linux', node: 'Pepper Node' };
const filters = [
  ['/changelog', 'All', () => true],
  ['/changelog/apps', 'Apps', item => !item.builds.node],
  ['/changelog/node', 'Node', item => item.builds.node],
];
const calendar = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function releaseTitle(builds) {
  const labels = [];
  const sharedMobile = builds.ios && builds.ios === builds.android;
  if (sharedMobile) labels.push('iOS and Android ' + builds.ios.toLowerCase());
  for (const [key, version] of Object.entries(builds)) {
    if (sharedMobile && (key === 'ios' || key === 'android')) continue;
    labels.push(`${platforms[key]} ${version}`);
  }
  return labels.join(' · ');
}

function entry({ id, builds, changes }) {
  return `<section id="${escape(id)}">
    <h3><a href="#${escape(id)}">${escape(releaseTitle(builds)).replaceAll(' · ', ' · ')}</a></h3>
    <ul>${changes.map(change => `<li>${escape(change)}</li>`).join('')}</ul>
  </section>`;
}

function day([date, items]) {
  const label = calendar.format(new Date(date));
  return `<section class="pw-day" id="${date}">
    <h2><a href="#${date}"><time datetime="${date}">${label}</time></a></h2>
    <div>${items.map(entry).join('')}</div>
  </section>`;
}

export function changelog(path) {
  const filter = filters.find(([href]) => href === path);
  if (!filter) return;
  const [, label, matches] = filter;
  const items = releases.filter(matches);
  const days = Object.entries(Object.groupBy(items, release => release.date));
  const links = filters.map(([href, label]) =>
    `<a href="${href}"${path === href ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const title = path === '/changelog' ? 'Changelog' : 'Changelog · ' + label;
  return [title, `<div class="pw-inner pw-changelog">
    <h1>Changelog<span>.</span></h1>
    <div class="pw-log-bar">
      <nav aria-label="Filter releases">${links}</nav>
      <a class="pw-link" href="/changelog.xml" aria-label="Subscribe via RSS">
        <svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><circle cx="5" cy="19" r="1.6" fill="currentColor" stroke="none"/><path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16"/></svg>RSS
      </a>
    </div>
    ${days.map(day).join('')}
  </div>`];
}
