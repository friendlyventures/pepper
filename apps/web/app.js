const $ = id => document.getElementById(id);
// Disposable clients for scripts/pilot.mjs. Keep session state in this tab.
const credentials = 'pepper.demo';
const narrow = matchMedia('(max-width: 720px)');
const timeline = $('timeline');
const messageLog = $('messages');
const indicator = $('typing');
const composer = $('body');
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const calendar = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

let device;
let cursor = 0;
let contacts = [];
let active;
let ending = false;
let online = false;
const archive = new Map();
const outbox = new Map();

window.addEventListener('hashchange', () => location.reload());

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showError(target, message) {
  $(target).textContent = message;
  $(target).hidden = !message;
}

function demoScreen(message) {
  $('messenger').hidden = true;
  $('demo').hidden = false;
  showError('notice', message);
}

async function request(path, body) {
  const headers = { Authorization: 'Bearer ' + device.token };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/v1/' + path, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers, cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 401) {
    signOut('This demo link is no longer valid.');
    throw new Error('Demo ended');
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: response.status });
  return data;
}

const draftKey = id => credentials + '.draft.' + id;
const pending = credentials + '.pending';

function clearDemo() {
  for (const key of Object.keys(sessionStorage)) {
    if (key === credentials || key.startsWith(credentials + '.')) sessionStorage.removeItem(key);
  }
}

function signOut(message = '') {
  if (ending) return;
  ending = true;
  clearDemo();
  if (message) sessionStorage.setItem(credentials + '.notice', message);
  location.reload();
}

$('sign-out').onclick = () => $('forget').showModal();
$('forget').onclose = () => {
  if ($('forget').returnValue === 'forget') signOut();
};

const messageKey = message => message.sender + '/' + message.id;

function savePending(message) {
  const next = new Map(outbox);
  next.set(message.submissionId, message);
  sessionStorage.setItem(pending, JSON.stringify([...next.values()]));
  outbox.set(message.submissionId, message);
}

// Acknowledge receipt in this disposable tab. Only focused, visible bubbles count as read.
const pendingReceipts = new Map();
const visibility = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting && entry.intersectionRatio >= 0.5 && document.hasFocus() &&
        timeline.contains(entry.target)) {
      const m = entry.target.message;
      if (!active?.deleted) pendingReceipts.set(messageKey(m), { peer: m.sender, id: m.id, read: true });
    }
  }
}, { root: timeline, threshold: 0.5 });

async function sendReceipts() {
  const peers = new Set([...pendingReceipts.values()].map(r => r.peer));
  for (const peer of peers) {
    const batch = [...pendingReceipts.values()].filter(r => r.peer === peer).slice(0, 100);
    await request('activity', { peer, receipts: batch.map(({ id, read }) => ({ id, read })) });
    for (const receipt of batch) {
      const key = peer + '/' + receipt.id;
      if (pendingReceipts.get(key) === receipt) pendingReceipts.delete(key);
    }
  }
}

let typing = [];
let composing;
let lastSignal = 0;
let idle;
function stopTyping() {
  clearTimeout(idle);
  if (composing) void request('activity', { peer: composing, typing: false }).catch(() => {});
  composing = undefined;
}

function storePage(page) {
  for (const m of page.messages) {
    if (mine(m) && m.submissionId) outbox.delete(m.submissionId);
    if (!mine(m) && !archive.has(messageKey(m))) {
      pendingReceipts.set(messageKey(m), { peer: m.sender, id: m.id, read: false });
    }
    archive.set(messageKey(m), m);
  }
  for (const { id, deleted } of page.contacts) {
    if (!deleted) continue;
    for (const [key, receipt] of pendingReceipts) if (receipt.peer === id) pendingReceipts.delete(key);
    for (const [key, message] of outbox) if (message.recipient === id) outbox.delete(key);
    sessionStorage.removeItem(draftKey(id));
  }
  sessionStorage.setItem(pending, JSON.stringify([...outbox.values()]));
  cursor = page.cursor;
  contacts = page.contacts;
}

async function enqueue(message) {
  savePending(message);
  render(true);
  wake();
}

async function sync() {
  let page;
  do {
    page = await request('sync?after=' + cursor);
    if (page.account.id !== device.account.id) {
      signOut('This demo has restarted. Open the new link from your terminal.');
      return;
    }
    if (!device.account.name) {
      device.account = page.account;
      $('self').textContent = page.account.name;
      avatar($('self-avatar'), page.account);
      document.title = page.account.name + ' · Pepper local demo';
    }
    typing = page.typing || [];
    if (page.messages.length || page.cursor !== cursor || JSON.stringify(contacts) !== JSON.stringify(page.contacts)) {
      storePage(page);
      render();
    }
  } while (page.more && !ending);

  await sendReceipts();
  for (const m of [...outbox.values()].sort(byTime)) {
    if (m.failed || ending) continue;
    try {
      const { message } = await request('messages', {
        peer: m.recipient, body: m.body, submissionId: m.submissionId,
      });
      storePage({ cursor, contacts, messages: [message] });
    } catch (error) {
      if (![400, 403, 404, 409, 413, 422].includes(error.status)) throw error;
      savePending({ ...m, failed: error.message });
    }
    render();
  }
}

let timer;
let syncing = false;
let again = false;
let failures = 0;

function wake() {
  clearTimeout(timer);
  if (syncing) again = true;
  else if (!document.hidden && !ending) void poll();
}

async function poll() {
  syncing = true;
  try {
    await sync();
    online = true;
    failures = 0;
  } catch (error) {
    online = false;
    failures++;
    if (error.name === 'QuotaExceededError') {
      showError('send-error', 'Browser storage is full. Free space to sync.');
    }
  } finally {
    syncing = false;
    if (!ending) {
      updateConnection();
      const wait = again ? 0 : Math.min(30000, 1000 * 2 ** failures);
      again = false;
      timer = setTimeout(wake, wait);
    }
  }
}

function updateConnection() {
  const label = online ? 'Connected to node' : 'Node offline · retrying';
  $('subtitle').textContent = online ? '' : label;
  updateTyping();
  if ($('status').textContent === label) return;
  $('self-avatar').classList.toggle('online', online);
  $('status').classList.toggle('online', online);
  $('status').textContent = label;
}

function avatar(node, user) {
  const initials = user.name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]);
  node.textContent = initials.join('').toUpperCase();
  node.dataset.color = user.id.charCodeAt(0) % 5;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function dayLabel(timestamp) {
  const date = new Date(timestamp).toDateString();
  const today = new Date();
  if (today.toDateString() === date) return 'Today';
  today.setDate(today.getDate() - 1);
  return today.toDateString() === date ? 'Yesterday' : calendar.format(timestamp);
}

function byTime(a, b) { return a.createdAt - b.createdAt; }
function mine(m) { return m.sender === device.account.id; }
function peerId(m) { return mine(m) ? m.recipient : m.sender; }

function contactList(messages) {
  const recent = new Map(messages.map(m => [peerId(m), m]));
  const sorted = [...contacts].sort((a, b) =>
    (recent.get(b.id)?.createdAt || 0) - (recent.get(a.id)?.createdAt || 0));
  const fragment = document.createDocumentFragment();
  const search = $('search').value.trim().toLocaleLowerCase();
  for (const person of sorted) {
    if (!person.name.toLocaleLowerCase().includes(search)) continue;
    const row = el('button', 'row');
    if (active?.id === person.id) row.setAttribute('aria-current', 'true');
    row.onclick = () => select(person);
    const content = el('span', 'grow');
    const line = el('span', 'recent');
    line.append(el('strong', '', person.name));
    const m = recent.get(person.id);
    let preview = 'Start a conversation';
    if (m) {
      const day = dayLabel(m.createdAt);
      line.append(el('time', '', day === 'Today' ? clock.format(m.createdAt) : day));
      preview = (mine(m) ? 'You · ' : '') + m.body;
    }
    content.append(line, el('small', '', preview));
    row.append(avatar(el('span', 'avatar'), person), content);
    fragment.append(row);
  }
  if (!fragment.childElementCount) {
    const empty = contacts.length ? 'No matching contacts' : 'Loading demo contacts…';
    fragment.append(el('p', '', empty));
  }
  $('contacts').replaceChildren(fragment);
}

let flight;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function finishFlight() {
  flight?.copy.remove();
  flight?.shell.remove();
  flight = undefined;
  timeline.querySelector('.flying')?.classList.remove('flying');
}

// Keep the measured destination hidden even if an acknowledgement redraws it.
function animateSend(source, id) {
  if (reduced.matches) return;
  const row = messageLog.lastElementChild;
  if (row?.submission !== id) return;
  const text = row.querySelector('.text');
  const box = text.getBoundingClientRect();
  if (box.height > source.height || box.top < timeline.getBoundingClientRect().top) return;
  const copy = text.cloneNode(true);
  copy.setAttribute('aria-hidden', 'true');
  copy.classList.add('flight');
  Object.assign(copy.style, { left: box.x + 'px', top: box.y + 'px', width: box.width + 'px' });
  const shell = copy.cloneNode(false);
  shell.classList.add('shell');
  document.body.append(shell, copy);
  row.classList.add('flying');
  flight = { copy, shell, id };
  const timing = { duration: 335, easing: 'cubic-bezier(.24,.47,.23,1)' };
  const x = source.x - box.x;
  const animation = copy.animate([
    { transform: `translate(${x}px, ${source.y - box.y + 2}px)` },
    { transform: 'translate(0, 0)' },
  ], timing);
  shell.animate([
    { transform: `translate(${x}px, ${source.bottom - box.y - 37}px)`, height: '35px', borderBottomRightRadius: '18px' },
    { transform: 'translate(0, 0)', height: box.height + 'px', borderBottomRightRadius: '6px' },
  ], timing);
  animation.onfinish = () => { if (flight?.copy === copy) finishFlight(); };
}

let drag;
function hideTimes() {
  drag = undefined;
  timeline.classList.remove('revealing');
  timeline.style.removeProperty('--reveal');
}
timeline.onpointerdown = event => {
  if (event.isPrimary && event.button === 0 && !event.target.closest('button')) {
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
};
timeline.onpointermove = event => {
  if (drag?.id !== event.pointerId) return;
  const distance = drag.x - event.clientX;
  if (!timeline.hasPointerCapture(drag.id) || !timeline.classList.contains('revealing')) {
    if (Math.abs(event.clientY - drag.y) > 7 || distance < -8) return hideTimes();
    if (distance < 8) return;
    finishFlight();
    timeline.setPointerCapture(drag.id);
    timeline.classList.add('revealing');
  }
  timeline.style.setProperty('--reveal', Math.min(1, Math.max(0, distance / 62)));
};
timeline.onpointercancel = timeline.onpointerup = timeline.onlostpointercapture = hideTimes;
timeline.onkeydown = event => {
  if (event.key === 'ArrowLeft') timeline.style.setProperty('--reveal', 1);
};
timeline.onkeyup = timeline.onblur = hideTimes;
window.addEventListener('blur', hideTimes);
window.addEventListener('resize', finishFlight);

const receiptLabels = {
  queued: 'Sending', saved: 'Sent', sent: 'Delivered', delivered: 'Delivered', read: 'Read', failed: 'Not sent',
};

function bubble(m, latest) {
  const row = el('article', 'bubble ' + (mine(m) ? 'mine' : 'in'));
  const note = el('div', 'note');
  const time = el('time', '', clock.format(m.createdAt));
  time.dateTime = new Date(m.createdAt).toISOString();
  row.submission = m.submissionId;
  if (mine(m) && flight && flight.id === m.submissionId) row.classList.add('flying');
  if (mine(m)) {
    const receipt = receiptLabels[m.failed ? 'failed' : m.status];
    row.setAttribute('aria-description', receipt);
    if (m.failed) {
      row.classList.add('failed');
      const retry = el('button', '', 'Retry');
      retry.onclick = () => enqueue({ ...m, failed: null }).catch(showStorageError);
      note.append(el('span', '', receipt), retry);
    } else if (latest) {
      note.append(m.status === 'queued' ? $('sending-clock').content.cloneNode(true) : el('span', '', receipt));
    }
  }
  if (!mine(m)) {
    row.message = m;
    visibility.observe(row);
  }
  const text = el('div', 'text', m.body);
  text.dir = 'auto';
  const line = el('div', 'line');
  line.append(text, time);
  row.append(line);
  if (note.hasChildNodes()) row.append(note);
  return row;
}

let typingShift;
function updateTyping(redrawing = false) {
  // Activity-only syncs never need to rebuild the message log.
  const hidden = !online || !active || active.deleted || !typing.includes(active.id);
  if (!redrawing && hidden === indicator.hidden) return;
  const pinned = !redrawing && atEnd(1);
  const top = pinned ? timeline.scrollTop : 0;
  indicator.hidden = hidden;
  timeline.hidden = !messageLog.childElementCount && indicator.hidden;
  $('start').hidden = !timeline.hidden;
  if (!pinned) return;

  // Commit the final scroll position once, then ease the visible rows into it.
  scrollToEnd();
  const shift = timeline.scrollTop - top;
  if (shift && !reduced.matches && !flight) {
    typingShift = messageLog.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }],
      { duration: 275, easing: 'ease-in-out' });
  }
}

function atEnd(threshold = 60) {
  return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < threshold;
}
function scrollToEnd() {
  timeline.scrollTop = timeline.scrollHeight;
  $('latest').hidden = true;
}
timeline.onscroll = () => { if (atEnd()) $('latest').hidden = true; };
$('latest').onclick = scrollToEnd;

let shown = [];
function render(goToEnd = false) {
  const messages = [...archive.values(), ...outbox.values()].sort(byTime);
  if (active) active = contacts.find(person => person.id === active.id);
  if (!active && !narrow.matches && contacts.length) {
    const last = messages.at(-1);
    const recent = last && contacts.find(person => person.id === peerId(last));
    select(recent || contacts[0]);
    return;
  }
  contactList(messages);
  $('messenger').classList.toggle('open', Boolean(active));
  $('chat').hidden = !active;
  $('no-chat').hidden = Boolean(active);
  if (!active) return;
  avatar($('peer-avatar'), active);
  avatar($('start-avatar'), active);
  $('peer').textContent = $('start-name').textContent = active.name;
  composer.disabled = !!active.deleted;
  if (active.deleted) {
    composing = undefined;
    composer.value = '';
    $('send').disabled = true;
  }
  composer.placeholder = active.deleted ? 'Account deleted · Read only' : 'Message ' + active.name;
  const thread = messages.filter(m => peerId(m) === active.id);
  if (!goToEnd && thread.length === shown.length && thread.every((m, i) => m === shown[i])) return;
  visibility.disconnect();
  const follow = goToEnd || atEnd();
  const fragment = document.createDocumentFragment();
  const lastSent = thread.findLast(mine);
  let day;
  for (const m of thread) {
    const label = dayLabel(m.createdAt);
    if (day !== label) fragment.append(el('div', 'day', label));
    day = label;
    fragment.append(bubble(m, m === lastSent));
  }
  if (goToEnd) typingShift?.cancel();
  messageLog.replaceChildren(fragment);
  // Receipt-only updates can arrive with the first typing signal.
  updateTyping(goToEnd || thread.length !== shown.length);
  if (follow) scrollToEnd();
  else if (thread.length > shown.length) $('latest').hidden = false;
  shown = thread;
}

function select(person) {
  finishFlight();
  hideTimes();
  stopTyping();
  visibility.disconnect();
  active = person;
  composer.value = person ? sessionStorage.getItem(draftKey(person.id)) || '' : '';
  showError('send-error', '');
  render(true);
  sizeComposer();
  if (person && !narrow.matches) composer.focus();
}

$('back-button').onclick = () => select(null);
$('search').oninput = () => contactList([...archive.values(), ...outbox.values()].sort(byTime));
narrow.onchange = () => render(true);
$('info-button').onclick = () => {
  $('contact-name').textContent = active.name;
  $('peer-id').textContent = active.id;
  $('node-host').textContent = location.host;
  $('account-id').textContent = device.account.id;
  $('details').showModal();
};

function sizeComposer() {
  composer.style.height = 'auto';
  composer.style.height = composer.scrollHeight + 'px';
  const body = composer.value.trim();
  const tooLong = new TextEncoder().encode(body).length > 4000;
  composer.setCustomValidity(tooLong ? 'Shorten your message to 4,000 UTF-8 bytes.' : '');
  $('send').disabled = !body;
}

function showStorageError() {
  showError('send-error', 'Couldn’t save on this device. Check your browser storage and try again.');
}

composer.onblur = stopTyping;
window.addEventListener('focus', () => {
  for (const row of timeline.querySelectorAll('.in')) {
    visibility.unobserve(row);
    if (active && row.message.sender === active.id) visibility.observe(row);
  }
});
composer.oninput = () => {
  if (active && composer.value.trim()) {
    if (!composing || Date.now() - lastSignal > 1800) {
      composing = active.id;
      lastSignal = Date.now();
      void request('activity', { peer: composing, typing: true }).catch(() => {});
    }
    clearTimeout(idle);
    idle = setTimeout(stopTyping, 2800);
  } else stopTyping();
  sizeComposer();
  try {
    sessionStorage.setItem(draftKey(active.id), composer.value);
    showError('send-error', '');
  } catch {
    showStorageError();
  }
};
composer.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !narrow.matches) {
    event.preventDefault();
    $('compose').requestSubmit();
  }
};
$('compose').onsubmit = async event => {
  event.preventDefault();
  const body = composer.value.trim();
  if (!active || active.deleted || !body || composer.readOnly) return;
  const recipient = active.id;
  stopTyping();
  finishFlight();
  const source = composer.getBoundingClientRect();
  const submissionId = crypto.randomUUID();
  composer.readOnly = true;
  try {
    await enqueue({
      submissionId, sender: device.account.id, recipient,
      body, createdAt: Date.now(), status: 'queued',
    });
    sessionStorage.removeItem(draftKey(recipient));
    if (active?.id === recipient) {
      composer.value = '';
      sizeComposer();
      scrollToEnd();
      animateSend(source, submissionId);
    }
  } catch {
    showStorageError();
  } finally {
    composer.readOnly = false;
    if (active?.id === recipient) composer.focus();
  }
};

async function start() {
  const fragment = location.hash;
  history.replaceState(null, '', location.pathname);
  if (window.top !== window || location.hostname !== '127.0.0.1' || location.protocol !== 'http:') {
    return demoScreen('Open the local demo directly on this computer.');
  }
  const saved = sessionStorage.getItem(credentials);
  const link = fragment || saved;
  const match = /^#device=(demo\.[A-Za-z0-9_-]{43})&account=([a-f0-9]{64})$/.exec(link);
  if (!match) {
    demoScreen(sessionStorage.getItem(credentials + '.notice'));
    sessionStorage.removeItem(credentials + '.notice');
    return;
  }
  if (saved && saved !== link) clearDemo();
  sessionStorage.setItem(credentials, link);
  device = { token: match[1], account: { id: match[2] } };
  for (const item of JSON.parse(sessionStorage.getItem(pending) || '[]')) {
    outbox.set(item.submissionId, item);
  }
  $('messenger').hidden = false;
  render(true);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  wake();
}

start().catch(() => {
  demoScreen('Allow browser storage in this tab, then open the demo link again.');
});
