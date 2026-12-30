import { command } from './guide.js';

const repository = 'https://github.com/friendlyventures/pepper-linux';

function apt(keyHash) {
  // Check the pinned archive key before writing anything as root. Scope the
  // key to this repository, and leave apt's normal confirmation in place.
  return `sh -ec '
key=$(mktemp /tmp/pepper-key.XXXXXXXX)
trap "rm -f $key" EXIT
curl -fsS https://friendlyventures.github.io/pepper-linux/pepper-archive-keyring.gpg -o "$key"
echo "${keyHash}  $key" | sha256sum -c -
sudo install -D -m 0644 "$key" /etc/apt/keyrings/pepper-archive-keyring.gpg
echo "Types: deb
URIs: https://friendlyventures.github.io/pepper-linux/
Suites: beta
Components: main
Architectures: amd64
Signed-By: /etc/apt/keyrings/pepper-archive-keyring.gpg" | sudo tee /etc/apt/sources.list.d/pepper.sources >/dev/null
sudo apt-get update
sudo apt-get install pepper-messenger
'`;
}

function option(id, icon, title, subtitle, content) {
  return `<details name="linux" id="${id}"${id === 'appimage' ? ' open' : ''}>
    <summary>
      <svg class="ic" aria-hidden="true" viewBox="0 0 24 24">${icon}</svg>
      <span><strong>${title}</strong><small>${subtitle}</small></span>
      <svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
    </summary>
    <div class="install">${content}</div>
  </details>`;
}

function download(version, file, label, digest) {
  return `<div class="pw-row">
    <a class="pw-btn" rel="noreferrer" href="${repository}/releases/download/v${version}/${file}">
      <svg class="ic" aria-hidden="true"><use href="#pw-down"/></svg>${label}
    </a>
    <a class="pw-link" rel="noreferrer" href="${repository}/releases/tag/v${version}">Release notes ↗</a>
  </div>
  <details class="verify"><summary>Verify this file</summary>
    <p>In your download folder, check the SHA-256 digest before opening the file.</p>
    ${command('verify-' + file.split('.').at(-1), `echo "${digest}  ${file}" | sha256sum -c -`, 'checksum command')}
  </details>`;
}

export function linuxPage(build) {
  const { version, appImageSha256, debSha256, aptKeySha256, nix } = build;
  const appImage = option('appimage', '<use href="#pw-down"/>',
    'AppImage', 'Run a single file', `
    <p>In your file manager, allow the download to run as a program. Double-click it to open Pepper.</p>
    <p>On Ubuntu 24.04 and newer, use the .deb package instead. AppImage needs unprivileged user namespaces, which Ubuntu restricts by default.</p>
    ${download(version, `Pepper-${version}-amd64.AppImage`, 'Download AppImage', appImageSha256)}
  `);

  const deb = option('deb', '<path d="m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5"/>',
    'Debian or Ubuntu', aptKeySha256 ? 'Install a .deb or get updates with APT' : 'Install a .deb package', `
    <p>We recommend the .deb package for Ubuntu 24.04 and newer. Open the downloaded file in your software installer, then choose Install.</p>
    ${download(version, `pepper_${version}_amd64.deb`, 'Download .deb', debSha256)}
    ${aptKeySha256 ? `<details><summary>Install with APT</summary>
      <p>Run this instead to verify the signing key, add Pepper’s beta repository and install Pepper. You’ll need curl and administrator access.</p>
      ${command('apt', apt(aptKeySha256), 'APT commands')}
    </details>` : ''}
  `);

  const flake = nix ? option('nix', '<path d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 5 4 4-4 4m6 0h4"/>',
    'Nix or NixOS', 'Use the Pepper flake', `
    <p>With flakes enabled, run Pepper without adding it to your profile.</p>
    ${command('run', 'nix run github:friendlyventures/pepper#pepper', 'Nix run command')}
    <p>Or install it in your profile.</p>
    ${command('profile', 'nix profile add github:friendlyventures/pepper#pepper', 'Nix profile command')}
  `) : '';

  return `<section class="pw-inner pw-split pw-linux">
    <div>
      <h1>Pepper for <span>Linux</span></h1>
      <p class="pw-lead">Beta ${version} · 64-bit Intel or AMD</p>
      <p id="linux-arm" hidden><strong>Using an Arm device?</strong> These downloads are for x86-64 computers only.</p>
      <p>Link Pepper from your phone. Open <strong>Settings → Link desktop</strong> in Pepper, scan the QR code on your computer and check that the six digits match.</p>
      <p>Requires glibc ${build.glibc} or later and an unlocked desktop keyring with Secret Service or KWallet.</p>
      <a class="pw-link" href="/download">← All downloads</a>
    </div>
    <div class="methods instructions">${appImage}${deb}${flake}</div>
  </section>`;
}
