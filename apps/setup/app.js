'use strict';

const byId = id => document.getElementById(id);
let image = byId('qr');
let nodeId = '';
let code = '';
let saveImage = !navigator.clipboard?.write || !window.ClipboardItem;

function show(data, registration) {
  nodeId = data.id;
  code = registration ? data.code : '';
  const returning = !registration;
  const open = byId('open');
  const signIn = 'https://peppermessenger.com/connect#node=' + nodeId;
  byId('mode').hidden = !data.signInQr;
  byId('sign-in').setAttribute('aria-pressed', String(returning));
  byId('register').setAttribute('aria-pressed', String(registration));
  byId('title').textContent = returning ? 'Welcome back' : 'Join this node';
  byId('intro').textContent = returning
    ? 'Open Pepper here or scan this code on your phone to sign in to your existing account.'
    : data.signInQr ? 'Use this registration code to create a new account on this node.'
      : 'The first account owns this node. Set up yours before sharing this reusable registration code.';
  byId('sharing').hidden = byId('create').hidden = returning;
  byId('password').hidden = !data.password;
  byId('returning').hidden = registration;
  open.hidden = registration;
  byId('registration').hidden = registration || !!data.signInQr;
  if (registration) open.removeAttribute('href');
  else open.href = signIn;
  byId('privacy').textContent = returning ? 'This code cannot create a new account.' : data.password
    ? 'Share the registration password separately. You won’t need it for recovery.'
    : 'Anyone with this link can register. Share it only with people you trust.';
  byId('kind').textContent = returning ? 'Account sign-in' : data.password ? 'Registration · Password required' : 'Account registration';
  byId('link-action').textContent = returning ? 'Copy sign-in link' : 'Copy registration link';
  byId('copy-status').textContent = '';
  // Do not keep a registration QR in view while the new image decodes.
  const previous = image;
  image = new Image();
  image.id = 'qr';
  image.alt = returning ? 'Pepper sign-in QR code' : 'Pepper registration QR code';
  image.src = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(returning && data.signInQr ? data.signInQr : data.qr);
  previous.replaceWith(image);
}

function isQR(value) {
  return typeof value === 'string' && value.startsWith('<svg ');
}

let register = false;
function clearCode() {
  nodeId = code = '';
  byId('register').onclick = byId('sign-in').onclick = null;
  for (const id of ['mode', 'qr', 'remote', 'kind', 'steps', 'sharing', 'open', 'registration']) byId(id).hidden = true;
  byId('mark').hidden = false;
  image.removeAttribute('src');
  byId('open').removeAttribute('href');
  byId('copy-status').textContent = '';
  byId('privacy').textContent = 'Keep your node link private.';
}

let request;
let checkedAt = 0;
let home;

async function load() {
  if (request || document.hidden) return;
  const pending = request = new AbortController();
  byId('show').hidden = true;
  try {
    const res = await fetch('./node', {
      method: 'POST', mode: 'same-origin', credentials: 'omit', cache: 'no-store',
      headers: { 'X-Pepper-Setup': '1' }, redirect: 'error',
      signal: AbortSignal.any([pending.signal, AbortSignal.timeout(6000)]),
    });
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (request !== pending) return;
    if (home && data.id !== home) throw new Error();
    if (typeof data.id !== 'string' || !/^[0-9a-f]{64}$/.test(data.id) || !isQR(data.qr) ||
        (data.code !== undefined && (typeof data.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(data.code))) ||
        (data.signInQr !== undefined && (!data.code || !isQR(data.signInQr) || data.signInQr === data.qr))) throw new Error();
    home = data.id;
    if (!data.signInQr) register = false;
    const select = registration => {
      register = registration;
      show(data, register);
    };
    byId('sign-in').onclick = data.signInQr ? () => select(false) : null;
    byId('register').onclick = data.signInQr ? () => select(true) : null;
    show(data, !!data.code && (!data.signInQr || register));
    byId('image-action').textContent = saveImage ? 'Save QR image' : 'Copy QR image';
    byId('mark').setAttribute('hidden', '');
    for (const id of ['steps','qr','remote','kind']) byId(id).hidden = false;
  } catch {
    if (request !== pending) return;
    clearCode();
    byId('title').textContent = 'Node unavailable';
    byId('intro').textContent = 'We couldn’t confirm this code. Reload the setup page to try again.';
    byId('show').hidden = false;
  } finally {
    if (request === pending) {
      request = undefined;
      checkedAt = Date.now();
    }
  }
}

// A suspended tab can outlive a node update. Never reuse a pending
// response or QR on restore. Visible pages do no background polling.
function suspend() {
  request?.abort();
  request = undefined;
  clearCode();
}

byId('show').addEventListener('click', () => location.reload());
byId('refresh').addEventListener('click', load);
if (window.top === window && location.pathname === '/') {
  document.addEventListener('visibilitychange', () => document.hidden ? suspend() : load());
  window.addEventListener('pagehide', suspend);
  window.addEventListener('pageshow', event => { if (event.persisted) load(); });
  window.addEventListener('online', load);
  window.addEventListener('focus', () => {
    if (Date.now() - checkedAt > 5000) load();
  });
  load();
}

// A LAN HTTP page can lack the Clipboard API. Only create a selection for
// this explicit copy action and remove it before returning to the browser.
async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const field = document.createElement('textarea');
  field.className = 'clipboard';
  field.readOnly = true;
  field.value = text;
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error();
  } finally {
    field.remove();
  }
}

function canShare() {
  return nodeId && !image.hidden;
}

byId('copy-link').addEventListener('click', async () => {
  if (!canShare()) return;
  const link = code
    ? 'https://peppermessenger.com/invite#node=' + nodeId + '&invite=' + code
    : 'https://peppermessenger.com/connect#node=' + nodeId;
  const current = code;
  try {
    await copyText(link);
    if (code === current) byId('copy-status').textContent = code
      ? 'Registration link copied. Share only with people you trust to create accounts.'
      : 'Sign-in link copied. For existing accounts only.';
  } catch {
    if (code === current) byId('copy-status').textContent = 'Clipboard unavailable. Save the QR image or scan it directly.';
  }
});

// Render locally at an integer multiple to keep the QR modules sharp.
// ClipboardItem accepts a promise, preserving Safari's tap authorization.
async function makePNG() {
  const source = image.src;
  await image.decode();
  if (!canShare() || image.src !== source) throw new Error();
  const width = image.naturalWidth;
  if (width < 21 || width > 4096 || width !== image.naturalHeight) throw new Error();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = width * Math.ceil(1024 / width);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob && canShare() && image.src === source) resolve(blob);
      else reject(new Error());
    }, 'image/png');
  });
}

byId('copy-image').addEventListener('click', async () => {
  if (!canShare()) return;
  const current = code;
  const png = makePNG();
  try {
    if (saveImage) {
      const blob = await png;
      const download = document.createElement('a');
      download.href = URL.createObjectURL(blob);
      download.download = code ? 'pepper-registration.png' : 'pepper-node.png';
      download.click();
      setTimeout(() => URL.revokeObjectURL(download.href), 30000);
    } else {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    }
    if (canShare() && current === code) {
      byId('copy-status').textContent = (saveImage ? 'Saved. ' : 'Copied. ') +
        (code ? 'This code allows registration. Share it privately.' : 'For existing accounts only.');
    }
  } catch {
    png.catch(() => {});
    if (!canShare() || current !== code) return;
    byId('copy-status').textContent = saveImage
      ? 'Couldn’t save this image. Scan it here or copy the link.'
      : 'Clipboard unavailable. You can save the image instead.';
    saveImage = true;
    byId('image-action').textContent = 'Save QR image';
  }
});
