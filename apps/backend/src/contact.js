// Fragments are consumed only in the browser. The server always returns the
// same static page, including to link preview crawlers.
export const linkPage = `
<section class="pw-inner pw-split private">
  <div>
    <div id="review" hidden>
      <div class="pw-kicker" id="purpose"></div>
      <h1 id="name" dir="auto"></h1>
      <p id="advice" class="pw-lead"></p>
      <code id="identity"></code>
      <div class="pw-row">
        <a id="open" class="pw-btn" rel="noreferrer">Open in Pepper</a>
        <button id="copy" class="pw-btn alt" type="button">Copy link</button>
      </div>
      <p id="status" role="status"></p>
      <p id="install"><a class="pw-link" href="/download" target="_blank" rel="noreferrer">Get Pepper ↗</a>
        then reopen the original link.</p>
      <p id="host">Need an account? <a class="pw-link" href="/setup" target="_blank" rel="noreferrer">Set up a node ↗</a>
        and come back to review the contact.</p>
    </div>
    <div id="invalid" hidden>
      <h1>Check your link.</h1>
      <p class="pw-lead">Open the complete link from the sender or ask for a fresh one. For desktop sign-in, scan a new code on your own computer.</p>
    </div>
    <noscript>Enable JavaScript to review this link on your device.</noscript>
  </div>
  <svg class="pw-artwork" aria-hidden="true"><use href="#ph-valley"/></svg>
</section>`;

export const linkScript = String.raw`
const byId = id => document.getElementById(id);

function parse(route, raw) {
  if (route === 'pair' && /^link=[a-f0-9]{64}$/.test(raw)) {
    return ['Desktop sign-in', 'Link a computer', 'Only scan a code on your own computer. Compare the six digits before approving. A linked computer can read your messages.'];
  }
  if (route === 'bot' && location.href.length <= 4096 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/.test(raw)) {
    return ['Node admin', 'Review a bot', 'Paste this link in the Bots section of your private node admin. Check the current bot and operator there before allowing access.'];
  }
  if (route === 'connect' && /^node=[a-f0-9]{64}$/.test(raw)) {
    return ['Your node', 'Sign in to Pepper', 'Check the node ID, then sign in with your passkey. This link identifies your node. It isn’t an invitation.', raw.slice(5)];
  }
  if (route === 'invite' && /^node=[a-f0-9]{64}&invite=[A-Za-z0-9_-]{43}$/.test(raw)) {
    return ['Private invitation', 'Join a node', 'Create an account only if you trust the host. They can read your messages. Already have an account? Ask for a contact link instead. If this invite no longer works, ask the host for a new one.', raw.slice(5,69)];
  }
  if (route !== 'contact' || raw.length > 512 || /[?#\s]/.test(raw)) return;
  try { decodeURIComponent(raw); } catch { return; }
  const fields = new URLSearchParams(raw);
  const locked = fields.get('protected') === '1';
  if (raw.split('&').length !== (locked ? 4 : 3)) return;
  const name = fields.get('name');
  if (!name || !/^[a-f0-9]{64}$/.test(fields.get('link')) || !/^[a-zA-Z0-9_-]{43}$/.test(fields.get('code'))) return;
  if (!/[^\s\p{Cf}]/u.test(name) || /[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufffd]/u.test(name)
      || new TextEncoder().encode(name).length > 100 || name.includes(fields.get('code'))) return;
  return ['Contact request', name, locked
    ? 'Check this account ID with your friend. Ask them for the six-digit invite code and enter it in Pepper.'
    : 'Check this account ID with your friend before sending a request. If the link no longer works, ask them to share a fresh one from Pepper.', fields.get('link')];
}

function render() {
  const route = location.pathname.slice(1);
  const raw = location.hash.slice(1);
  const base = 'https://peppermessenger.com/' + route;
  const data = location.href.split('#')[0] === base && parse(route, raw);
  if (location.hash) history.replaceState(null, '', location.pathname);
  const open = byId('open');
  const copy = byId('copy');
  open.removeAttribute('href');
  copy.onclick = null;
  byId('review').hidden = !data;
  byId('invalid').hidden = !!data;
  byId('status').textContent = '';
  byId('purpose').textContent = data?.[0] || '';
  byId('name').textContent = data?.[1] || '';
  byId('advice').textContent = data?.[2] || '';
  byId('identity').textContent = data?.[3]?.match(/.{8}/g).join(' ') || '';
  if (!data) return;
  byId('host').hidden = route !== 'contact';
  byId('install').hidden = route === 'bot' || route === 'pair';
  open.hidden = route === 'bot';
  if (!open.hidden) open.href = 'pepper://' + route + '?' + raw;
  copy.hidden = route === 'pair';
  if (!copy.hidden) copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(base + '#' + raw);
      byId('status').textContent = 'Link copied.';
    } catch {
      byId('status').textContent = 'Copy the original link from your message instead.';
    }
  };
}
addEventListener('hashchange', render);
render();
`;
