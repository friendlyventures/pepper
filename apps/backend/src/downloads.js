const icons = {
  iphone: '<svg class="ic" viewBox="0 0 24 24"><rect x="5" y="1.5" width="14" height="21" rx="3"/><path d="M10 4h4m-3 16h2"/></svg>',
  android: '<svg class="ic" viewBox="0 0 24 24"><path d="M2 18a10 10 0 1 1 20 0ZM7 9 4 4m13 5 3-5"/><circle cx="8" cy="14" r="1" fill="currentColor"/><circle cx="16" cy="14" r="1" fill="currentColor"/></svg>',
  mac: '<svg class="ic" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="13" rx="1.5"/><path d="M4 17l-3 3h22l-3-3"/></svg>',
  windows: '<svg class="ic" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/></svg>',
  linux: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/></svg>',
};

const devices = {
  iphone: {
    name: 'iPhone', channel: 'TestFlight beta',
    unavailable: 'Public testing isn’t available right now. If you already have an invitation, open it in TestFlight.',
    allow: url => /^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9]{8}$/.test(url),
    steps: ['Install TestFlight from the App Store, then join the Pepper beta on your iPhone.'],
  },
  android: {
    name: 'Android', channel: 'Google Play · Invited testers only',
    allow: url => /^https:\/\/play\.google\.com\/apps\/internaltest\/[0-9]+$/.test(url),
    steps: ['Use the Google account invited to the Play test. A Pepper node invitation is separate.', 'Join the test and install Pepper from Google Play on your phone or tablet.'],
  },
  mac: {
    name: 'Mac', channel: 'macOS 14+ · Universal ZIP',
    allow: url => /^https:\/\/updates\.peppermessenger\.com\/macos\/Pepper-\d+\.\d+\.\d+-\d+-universal\.zip$/.test(url),
    steps: ['Unzip the archive. Move Pepper into Applications and open it.'],
  },
  windows: {
    name: 'Windows', channel: 'x64 · Unsigned installer',
    allow: (url, version) => url === `https://github.com/friendlyventures/pepper-windows/releases/download/v${version}/Pepper-Setup-${version}-x64.exe`,
    steps: ['Use only the installer from the Friendly Ventures release.'],
    notice: 'Windows may show “Unknown publisher” on first install.',
  },
};

function release(key, downloads) {
  const entry = downloads[key];
  if (entry && /^[0-9]+(?:\.[0-9]+){0,2}$/.test(entry.version)
      && entry.requirements && devices[key].allow(entry.url, entry.version)) return entry;
}

function download(key, downloads) {
  const device = devices[key];
  const build = release(key, downloads);
  const label = build ? device.channel + ' · ' + (key === 'iphone' ? 'Build ' : '') + build.version
    : key === 'iphone' ? 'TestFlight · Invitation only' : 'Not available yet';
  const arrow = '<svg class="ic" aria-hidden="true"><use href="#pw-down"/></svg>';
  // Existing iPhone builds send testers to /download#ios to update.
  const update = key === 'iphone'
    ? '<small class="pw-update">Already testing? Open TestFlight, select Pepper and tap Update.</small>' : '';
  const notice = build && device.notice ? `<small class="pw-notice">${device.notice}</small>` : '';
  const item = `${icons[key]}<div><strong>${device.name}</strong><small>${label}</small>${notice}${update}</div>`;
  const id = key === 'iphone' ? 'ios' : key;
  return build
    ? `<a id="${id}" target="_blank" rel="noreferrer" href="${build.url}">${item}${arrow}</a>`
    : `<div id="${id}">${item}</div>`;
}

export function downloadPage(downloads) {
  const linux = downloads.linux;
  return `<section id="apps" class="pw-inner pw-split">
    <div><h1>Get <span>Pepper.</span></h1>
      <p class="pw-lead">Got a node invite? Install Pepper and reopen the invite. You don’t need a server.</p>
      <p>Already have an account? Use your passkey or link your desktop from your phone.</p>
      <a class="pw-link" href="/changelog/apps">What’s new in the apps →</a></div>
    <div class="pw-list">${Object.keys(devices).map(key => download(key, downloads)).join('')}
      ${linux ? `<a id="linux" href="/get/linux">${icons.linux}
        <div><strong>Linux</strong><small>AppImage, Debian, Ubuntu${linux.nix ? ' and Nix' : ''} · ${linux.version}</small></div>
        <svg class="ic" aria-hidden="true"><use href="#pw-next"/></svg></a>` : ''}
    </div>
  </section>`;
}

// Installed clients and release checks still address individual channels.
export function devicePage(key, downloads) {
  if (!Object.hasOwn(devices, key)) return;
  const device = devices[key];
  const build = release(key, downloads);
  return `<section class="pw-inner pw-split">
    <div><h1>Pepper for <span>${device.name}</span></h1>
      <p class="pw-lead">${build ? device.steps.join(' ') : device.unavailable ?? 'Please check back soon.'}</p>
      ${build ? `<p>${build.requirements}</p>` : ''}
      <p><a class="pw-link" href="/download">All downloads →</a></p>
    </div>
    <div class="pw-list">${download(key, downloads)}</div>
  </section>`;
}
