import { composeRevision } from './publicConfig.js';

// Keep the copyable file identical to pepper-node/compose.quickstart.yaml at composeRevision.
const compose = `name: pepper-node

services:
  node:
    image: ghcr.io/friendlyventures/pepper-node:latest
    restart: unless-stopped
    stop_grace_period: 30s
    ports:
      - "127.0.0.1:8782:8782"
    volumes:
      - pepper-archive:/data
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]

volumes:
  pepper-archive:
`;
const run = String.raw`docker run -d --name pepper-node \
  --restart unless-stopped --stop-timeout 30 \
  -p 127.0.0.1:8782:8782 \
  -v pepper-node_pepper-archive:/data \
  --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  ghcr.io/friendlyventures/pepper-node:latest`;

export function command(id, value, title) {
  return `<div class="command">
    <code class="pw-code" id="${id}" aria-label="${title}" tabindex="0">${value}</code>
    <button type="button" data-copy aria-label="Copy ${title}"><svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M5 16a2 2 0 0 1-2-2V6a3 3 0 0 1 3-3h8a2 2 0 0 1 2 2"/></svg><span aria-live="polite">Copy</span></button>
  </div>`;
}

export function guide(path, remote, heading = 'h1') {
  if (!/^\/setup(?:\/(?:host|install|pair|chat))?$/.test(path)) return;
  const subheading = heading === 'h1' ? 'h2' : 'h3';
  const source = /^[0-9a-f]{40}$/.test(composeRevision)
    ? `<a class="pw-link" href="https://raw.githubusercontent.com/friendlyventures/pepper-node/${composeRevision}/compose.quickstart.yaml" rel="noreferrer">Raw YAML ↗</a>` : '';
  return `<section id="setup" class="pw-inner setup">
    <div class="intro">
      <${heading}>Run a Pepper node</${heading}>
      <p class="pw-lead">One container, one volume. Runs on Linux (amd64 or arm64).</p>
    </div>
    <div class="install-grid">
      <div class="terminal">
        <fieldset>
          <legend class="sr">Install method</legend>
          <input class="sr" type="radio" name="method" id="compose" checked>
          <label for="compose">Docker Compose</label>
          <input class="sr" type="radio" name="method" id="run">
          <label for="run">docker run</label>
          <div class="method compose">
            ${command('compose-yaml', compose, 'compose.yaml')}
            <div class="filename"><span>compose.yaml</span>${source}</div>
          </div>
          <div class="method run">
            ${command('docker-run', run, 'docker run command')}
          </div>
        </fieldset>
      </div>
      <div class="instructions">
        <div class="compose">
          <${subheading}>Start the container</${subheading}>
          <p>Save the file as <code>compose.yaml</code>, then run this in the same directory.</p>
          ${command('up', 'docker compose up -d', 'Compose command')}
        </div>
        <${subheading}>Claim your node</${subheading}>
        <p>Keep setup on localhost. No public domain or port forwarding required.</p>
        <details${remote ? ' open' : ''}>
          <summary>SSH tunnel for a remote host</summary>
          <p>On your computer, replace <code>user@server</code> with your SSH login and leave the tunnel open during setup.</p>
          ${command('tunnel', 'ssh -N -L 127.0.0.1:8782:127.0.0.1:8782 user@server', 'SSH tunnel command')}
        </details>
        <p>Open <a class="pw-link" href="http://127.0.0.1:8782/" target="_blank" rel="noreferrer">127.0.0.1:8782 ↗</a> and scan the QR code with <a class="pw-link" href="/download">Pepper</a>. Save your passkey. The first account owns the node.</p>
        <a class="pw-link" rel="noreferrer" href="https://github.com/friendlyventures/pepper-node#configuration">Close registration and pin Node ID&nbsp;↗</a>
        <${subheading}>Back up <code>/data</code></${subheading}>
        <p>The volume holds your node identity, messages and media.</p>
        <a class="pw-link" rel="noreferrer" href="https://github.com/friendlyventures/pepper-node#back-up-the-node">Backups and updates ↗</a>
      </div>
    </div>
  </section>`;
}
