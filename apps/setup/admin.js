'use strict';

const byId = id => document.getElementById(id);
const content = byId('content');
const dialog = byId('dialog');
const login = byId('login');
const tabs = new BroadcastChannel('pepper-admin');

// Keep untrusted names, descriptions and credentials out of HTML and attributes.
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function link(label, hash, style = '') {
  const a = el('a', style, label);
  a.href = '#' + hash;
  return a;
}

function button(label, handler, style = '') {
  const b = el('button', style, label);
  b.type = 'button';
  b.onclick = handler;
  return b;
}

function avatar(person, large = false) {
  const frame = el('span', large ? 'avatar large' : 'avatar');
  frame.setAttribute('aria-hidden', 'true');
  frame.textContent = Array.from(person.name.trim())[0]?.toUpperCase() || '?';
  if (person.photo) {
    const img = el('img', '');
    img.alt = '';
    const type = person.photo.startsWith('iVBORw0KGgo') ? 'png' : 'jpeg';
    img.src = 'data:image/' + type + ';base64,' + person.photo;
    frame.replaceChildren(img);
  }
  return frame;
}

function notify(text) {
  const toast = byId('toast');
  toast.textContent = text;
  setTimeout(() => { if (toast.textContent === text) toast.textContent = ''; }, 2800);
}

function copy(label, node) {
  return button(label, async () => {
    try {
      await navigator.clipboard.writeText(node.textContent);
      notify('Copied');
    } catch {
      const details = node.closest('details');
      if (details) details.open = true;
      window.getSelection().selectAllChildren(node);
      notify('Use your device’s Copy action.');
    }
  }, 'secondary');
}

// Abort requests when their view goes away. No session or detail data in web storage.
let view = new AbortController();
let expiry, expiresAt, refresh;
function clearView() {
  view.abort();
  view = new AbortController();
  clearInterval(refresh);
  resetLogin();
  if (dialog.open) dialog.close();
  dialog.replaceChildren();
  byId('toast').textContent = '';
  content.replaceChildren();
}

function signedOut(message) {
  clearView();
  clearTimeout(expiry);
  expiresAt = null;
  byId('node').textContent = '';
  byId('actor').textContent = '';
  byId('bots').hidden = byId('guide').hidden = true;
  byId('workspace').hidden = true;
  byId('entry').hidden = false;
  byId('notice').textContent = message;
  byId('retry').hidden = true;
  login.hidden = false;
}

function expire() {
  signedOut('Your session expired. Sign in again to continue.');
}

class AdminError extends Error {}
class AdminConflict extends AdminError {}
async function request(action, body = {}, signal = view.signal) {
  const start = Date.now();
  const response = await fetch('./admin/' + action, {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin',
    headers: { 'X-Pepper-Setup': '1', 'Content-Type': 'application/json' },
    cache: 'no-store', redirect: 'error', body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  signal.throwIfAborted();
  if (response.status === 401 && action === 'request-code') {
    throw new AdminError('Couldn’t send a code. Check your name and access with the node owner.');
  }
  if (response.status === 401 && action !== 'login') {
    signedOut(byId('workspace').hidden ? '' : 'Your session ended. Sign in again or check your access with the node owner.');
    throw new AdminError('Sign in again.');
  }
  if (!response.ok) {
    if (response.status === 403) {
      const failure = await response.json().catch(() => null);
      throw new AdminError(failure?.error === 'https_required'
        ? 'Use HTTPS or open this page on localhost.' : 'You don’t have access to this action. Check with the node owner.');
    }
    if (response.status === 404 && ['registration', 'access-log', 'set-role'].includes(action)) {
      throw new AdminError('Update Pepper Node to manage access, then reload this page.');
    }
    if (response.status === 429) {
      const failure = await response.json().catch(() => null);
      const error = new AdminError('Too many requests. Wait a minute and try again.');
      if (failure?.error === 'try_later') error.retryAfter = failure.retryAfter;
      throw error;
    }
    if (action === 'login') throw new AdminError('That code didn’t work. Check it or request a new one.');
    if (response.status === 409) {
      if (action === 'set-bot-access') throw new AdminConflict('Access changed elsewhere. Review the latest settings before editing again.');
      const failure = await response.json().catch(() => null);
      if (failure?.error === 'incompatible_peer') {
        throw new AdminError('Every member’s node must be online and support group bots. Check for updates and try again.');
      }
      if (failure?.error === 'group_changed') throw new AdminConflict('The group changed. Review the latest settings.');
      throw new AdminError('The node couldn’t apply this change. Refresh and try again.');
    }
    if (response.status === 400) throw new AdminError('Check your entries and try again.');
    throw new AdminError('The node couldn’t complete this request. Try again.');
  }
  const data = await response.json();
  signal.throwIfAborted();
  if (action !== 'request-code' && typeof data.expiresIn === 'number') {
    clearTimeout(expiry);
    expiresAt = start + data.expiresIn * 1000;
    expiry = setTimeout(expire, expiresAt - Date.now());
  }
  return data;
}

function reason(error) {
  return error instanceof AdminError ? error.message : 'Couldn’t reach your node. Check your connection and try again.';
}

const sendCode = byId('send-code');
const account = byId('account');
const consoleCommand = byId('console-command');
consoleCommand.after(copy('Copy command', consoleCommand));
const pin = byId('code');
const instructions = byId('instructions');
const intro = instructions.textContent;
let validUntil = 0, resendAt = 0, countdown;

function resetLogin() {
  login.disabled = false;
  byId('console-login').open = false;
  byId('console-code').value = '';
  account.value = '';
  pin.value = '';
  validUntil = resendAt = 0;
  renderCode();
}

function renderCode() {
  clearTimeout(countdown);
  const now = Date.now();
  if (validUntil && now >= validUntil && !login.disabled) {
    validUntil = 0;
    pin.value = '';
    if (!byId('console-login').open) byId('notice').textContent = 'Your code expired. Request a new one.';
  }
  const wait = Math.ceil((resendAt - now) / 1000);
  const left = Math.max(0, Math.ceil((validUntil - now) / 1000));
  byId('validity').textContent = left ? 'Expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') : '';
  sendCode.disabled = wait > 0;
  sendCode.textContent = wait > 0 ? 'Send again in ' + wait + 's'
    : validUntil ? 'Send a new code' : 'Send code to Pepper';
  if (wait > 0 || validUntil) countdown = setTimeout(renderCode, 1000);
  if (!validUntil && instructions.textContent !== intro) instructions.textContent = intro;
}

pin.oninput = () => {
  // Preserve leading zeros and allow pasting a code grouped for readability.
  if (/[\s-]/.test(pin.value)) pin.value = pin.value.replace(/[\s-]/g, '');
};

async function authenticate(input) {
  const signal = view.signal;
  const notice = byId('notice');
  const start = Date.now();
  if (login.disabled) return;
  login.disabled = true;
  notice.textContent = '';
  try {
    if (input) {
      await request('login', { code: input.value.trim() });
      tabs.postMessage('signed-in');
      login.hidden = true;
      openPage();
    } else {
      clearTimeout(countdown);
      sendCode.textContent = 'Sending…';
      const name = account.value.trim();
      const data = await request('request-code', name ? { name } : {});
      validUntil = start + data.expiresIn * 1000;
      resendAt = Date.now() + data.retryAfter * 1000;
      pin.value = '';
      byId('console-login').open = false;
      login.disabled = false;
      instructions.textContent = 'Open the sign-in notice above Chats in Pepper. Check the node address before entering the code here. No notice? Check your name and access with the owner.';
      renderCode();
      pin.focus();
    }
  } catch (error) {
    if (signal.aborted) return;
    login.disabled = false;
    if (error.retryAfter > 0) {
      resendAt = Date.now() + error.retryAfter * 1000;
      if (input === pin) {
        pin.value = '';
        validUntil = 0;
      }
      notice.textContent = input ? 'Too many attempts. Wait before requesting a new code.'
        : 'A code was requested recently. Use it only in the browser that requested it.';
    } else {
      notice.textContent = reason(error);
      input?.focus();
      input?.select();
    }
    renderCode();
  }
}

byId('console-login').ontoggle = event => {
  if (!event.target.open) byId('console-code').value = '';
};
login.onsubmit = event => {
  event.preventDefault();
  if (event.target.id === 'request-code') {
    if (!sendCode.disabled) authenticate();
  } else authenticate(event.target.querySelector('input'));
};

async function logout() {
  signedOut('Signing out…');
  login.hidden = true;
  const signal = view.signal;
  try {
    await request('logout');
    tabs.postMessage('logout');
    signedOut('Signed out.');
  } catch {
    if (signal.aborted) return;
    byId('notice').textContent = 'Couldn’t end your session. Reconnect and retry sign-out.';
    retry(logout);
  }
}

function retry(action) {
  byId('retry').hidden = false;
  byId('retry').onclick = action;
}

// Only the bot detail view requests the token. Other views use the directory.
async function openPage() {
  clearView();
  const signal = view.signal;
  byId('retry').hidden = true;
  const [route, id] = location.hash.slice(1).split('/');
  try {
    const data = await request('list');
    const owner = data.role === 'owner';
    const actor = data.people.find(person => person.id === data.actorId);
    if ((!owner && data.role !== 'admin') || !actor || actor.role !== data.role) {
      signedOut(data.role ? 'You need owner or admin access to manage this node.'
        : 'Update Pepper Node and reload this page to manage access.');
      return;
    }
    // A bookmarked owner route must never fetch credentials for another account.
    const section = route === 'updates' || (owner && ['bots', 'import', 'edit', 'new', 'access-log'].includes(route))
      ? route : 'people';
    if (owner) data.bots = data.bots.filter(bot => bot.status !== 'removed');
    const people = section === 'people';
    const selected = owner && (people ? data.people : data.bots).find(item => item.id === id);
    byId('node').textContent = data.name || 'Pepper Node';
    byId('actor').textContent = actor.name + ' · ' + subtitle(actor);
    byId('bots').hidden = byId('guide').hidden = !owner;
    const active = people || section === 'access-log' ? 'people' : section === 'updates' ? 'updates' : 'bots';
    for (const nav of ['bots', 'people', 'updates']) {
      if (nav === active) byId(nav).setAttribute('aria-current', 'page');
      else byId(nav).removeAttribute('aria-current');
    }
    if (section === 'updates') {
      updatesPage(owner);
    } else if (section === 'access-log') {
      accessLog(data, await request('access-log'));
    } else if (section === 'import') {
      importPage();
    } else if (section === 'new' || (section === 'edit' && selected && !selected.external)) {
      editor(section === 'new' ? null : selected);
    } else if (people) {
      if (selected) personPage(data, selected);
      else peoplePage(data);
    } else if (section === 'bots' && selected) {
      if (selected.external) externalPage(data, selected);
      else botPage(data, await request('detail', { id }));
    } else {
      botsPage(data);
    }
    byId('entry').hidden = true;
    byId('workspace').hidden = false;
    window.scrollTo(0, 0);
    content.focus({ preventScroll: true });
  } catch (error) {
    if (signal.aborted) return;
    if (byId('workspace').hidden) {
      byId('notice').textContent = reason(error);
      retry(openPage);
    } else {
      content.replaceChildren(link('People', 'people'), el('p', 'error', reason(error)), button('Try again', openPage));
    }
  }
}

function updatesPage(owner) {
  const signal = view.signal;
  const version = el('p', '');
  const title = el('h2', '', 'Checking your node…');
  const detail = el('p', '');
  const summary = el('div', '', title, detail);
  summary.role = 'status';
  const error = el('p', 'error');
  error.role = 'alert';
  let current, pending;
  const install = button('Update', () => {
    const version = current.available;
    modal('Install Pepper Node ' + version + '?',
      'Everyone on this node will briefly disconnect. The update will finish even if you close this page.',
      'Install update', () => {
        if (install.hidden || version !== current.available) {
          throw new AdminError('The available update changed. Cancel and check again.');
        }
        dialog.close();
        return run({ action: 'install', version, requestId: crypto.randomUUID() });
      });
  }, 'primary');
  const check = button('Check for updates', () => run({ action: current ? 'check' : 'status' }), 'secondary');
  const automatic = el('input', '');
  automatic.type = 'checkbox';
  automatic.role = 'switch';
  const hour = el('select', 'update-window');
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  for (let i = 0; i < 24; i++) {
    const start = new Date();
    start.setUTCHours(i, 0, 0, 0);
    if (start.getTime() + 7200000 < Date.now()) start.setUTCDate(start.getUTCDate() + 1);
    hour.add(new Option(clock.format(start) + ' – ' + clock.format(start.getTime() + 7200000), i));
  }
  const windowLabel = el('label', '', 'Update window', hour);
  const settings = el('div', 'box',
    el('label', 'line update-switch', 'Automatic updates', automatic),
    el('small', '', 'Install compatible releases during a quiet two-hour window.'),
    windowLabel);
  automatic.onchange = hour.onchange = () => run({
    action: 'configure', automatic: automatic.checked, hour: Number(hour.value),
  });
  install.hidden = settings.hidden = check.hidden = true;
  content.append(el('h1', '', 'Node updates'), version,
    el('div', 'box update-panel', summary, el('div', 'line between', install, check), error));
  if (owner) content.append(settings);

  function render() {
    const { current: installed, phase, available } = current;
    const live = phase === 'preparing' || phase === 'restarting';
    version.textContent = 'Pepper Node ' + installed;
    title.textContent = ({
      checking: current.detail ? 'Checking update…' : 'Checking for updates…',
      preparing: 'Preparing update…',
      restarting: 'Reconnecting…',
      rolledBack: 'Previous version restored',
      failed: 'Update couldn’t finish',
      unsupported: 'Managed by the host',
    })[phase] || (available ? 'Version ' + available + ' is available' : 'You’re up to date');
    detail.textContent = current.detail || (live ? 'You can close this page. Your node will finish on its own.'
      : phase === 'unsupported' ? 'Update the container image to manage updates here.'
      : available && phase === 'idle' ? 'Everyone on this node will reconnect briefly.' : '');
    detail.hidden = !detail.textContent;
    install.hidden = !available || phase !== 'idle';
    check.hidden = live || phase === 'unsupported';
    settings.hidden = phase === 'unsupported';
    automatic.checked = current.automatic;
    windowLabel.hidden = !current.automatic;
    hour.value = current.hour;
    hour.title = 'Starts at ' + String(current.hour).padStart(2, '0') + ':00 UTC';
    check.disabled = phase === 'checking';
    automatic.disabled = hour.disabled = live;
    install.disabled = false;
  }

  async function run(command) {
    const reading = command.action === 'status';
    // A periodic status poll must never swallow a click or undo its response.
    if (signal.aborted || (pending && (reading || pending.action !== 'status'))) return;
    pending = command;
    if (!reading) {
      install.disabled = check.disabled = automatic.disabled = hour.disabled = true;
      error.textContent = '';
    }
    try {
      const next = await request('updates', command, signal);
      if (pending !== command) return;
      current = next;
      render();
      if (!reading || error.dataset.connection) error.textContent = '';
      delete error.dataset.connection;
      if (command.action === 'configure') notify('Update settings saved');
    } catch (e) {
      if (signal.aborted || pending !== command) return;
      if (current) render();
      if (reading || !(e instanceof AdminError)) {
        error.dataset.connection = '1';
        error.textContent = e instanceof AdminError ? reason(e) : 'Reconnecting to your node…';
      } else {
        error.textContent = reason(e);
      }
      install.hidden = true;
      check.hidden = check.disabled = false;
      automatic.disabled = hour.disabled = true;
    } finally {
      if (pending === command) pending = undefined;
    }
  }
  run({ action: 'status' });
  refresh = setInterval(() => {
    if (!document.hidden) run({ action: 'status' });
  }, 3000);
}

function status(bot) {
  if (bot.status === 'paused') return 'Paused';
  if (bot.waiting) return 'Waiting for new token';
  return { new: 'Not connected yet', offline: 'Offline', connected: 'Connected', removed: 'Removed' }[bot.status] || 'Unavailable';
}

function subtitle(person) {
  if ('owner' in person) return person.owner ? 'Owner' : person.role === 'admin' ? 'Admin' : 'Member';
  return status(person) + (person.external ? ' · ' + person.operator : '');
}

function identity(person, large = false) {
  const name = el(large ? 'h1' : 'b', '', person.name);
  if (large && !('owner' in person)) name.append(' ', el('span', 'tag', 'Bot'));
  return el('div', 'line grow', avatar(person, large),
    el('div', 'grow', name, el('small', person.status || '', subtitle(person))));
}

function botsPage(data) {
  content.append(el('div', 'line between', el('h1', '', 'Bots'), link('New bot', 'new', 'primary')),
    el('p', '', 'Connect a program to your node and manage its access.'), link('Add from link', 'import'));
  if (!data.bots.length) {
    content.append(el('div', 'box', 'Create your first bot to get its token and setup instructions.'));
    return;
  }
  const list = el('div', 'list');
  for (const item of data.bots) list.append(link(identity(item), 'bots/' + item.id, 'item'));
  content.append(list);
}

function peoplePage(data) {
  const owner = data.role === 'owner';
  content.append(el('div', 'line between', el('h1', '', 'People'), owner ? link('Access log', 'access-log') : ''),
    el('p', '', 'Admins can see who uses this node and install signed updates. Only the owner can manage access, bots and update settings.'));
  for (const person of data.people) {
    const row = el('div', 'line person', owner ? link(identity(person), 'people/' + person.id, 'item') : identity(person));
    if (owner) row.append(roleAction(person));
    content.append(row);
  }
  if (owner) content.append(registrationPanel());
  else {
    // Revocations also sign out idle tabs. Refresh only visible, read-only rosters.
    const signal = view.signal;
    const recheck = async () => {
      if (document.hidden) return;
      try {
        const next = await request('list', {}, signal);
        if (next.actorId !== data.actorId || next.role !== data.role) signedOut('Your access changed. Sign in again.');
        else if (next.version !== data.version || JSON.stringify(next.people) !== JSON.stringify(data.people)) openPage();
      } catch {
        // request() clears the view on session loss. Retry connection errors on the next check.
      }
    };
    refresh = setInterval(recheck, 30000);
    document.addEventListener('visibilitychange', recheck, { signal });
  }
  content.append(el('small', '', 'Pepper Node ' + data.version));
}

function roleAction(person) {
  if (person.owner || !['member', 'admin'].includes(person.role)) return '';
  const remove = person.role === 'admin';
  const name = person.name;
  const label = remove ? 'Remove admin' : 'Make admin';
  const action = button(label, () => modal(
    remove ? 'Remove ' + name + ' as admin?' : 'Make ' + name + ' an admin?',
    remove ? name + ' will be signed out of web admin immediately. Chats and paired devices stay connected.'
      : name + ' can see who uses this node and install signed updates. Only you can manage access, bots and update settings.',
    label, async () => {
      await request('set-role', { id: person.id, role: remove ? 'member' : 'admin' });
      await openPage();
      notify(name + (remove ? ' is now a member.' : ' is now an admin.'));
    }, remove), remove ? 'danger' : 'secondary');
  action.setAttribute('aria-label', label + ' · ' + name);
  return action;
}

function registrationPanel() {
  const panel = el('details', 'box', el('summary', '', 'Registration link'));
  const body = el('div', '');
  body.role = 'status';
  panel.append(body);
  let pending;
  function clear() {
    pending?.abort();
    body.replaceChildren();
  }
  // Never fetch this reusable credential on page load or keep it in a closed panel.
  panel.ontoggle = async () => {
    clear();
    if (!panel.open) return;
    pending = new AbortController();
    const signal = AbortSignal.any([pending.signal, view.signal]);
    body.textContent = 'Loading…';
    try {
      const { id, code, password, qr } = await request('registration', {}, signal);
      if (!code) {
        body.textContent = 'Registration is disabled on this node.';
        return;
      }
      if (!/^[0-9a-f]{64}$/.test(id) || typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code) ||
          typeof qr !== 'string' || !qr.startsWith('<svg ')) throw new AdminError('Couldn’t verify this registration link.');
      const image = el('img', 'registration-qr');
      image.alt = 'Pepper registration QR code';
      image.src = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(qr);
      const url = el('code', 'value', 'https://peppermessenger.com/invite#node=' + id + '&invite=' + code);
      body.replaceChildren(el('p', '', 'This reusable link creates member accounts. Share it privately.' +
        (password ? ' Send the registration password separately.' : '')), image,
        el('div', 'credential', url, copy('Copy registration link', url)));
    } catch (error) {
      if (!signal.aborted) body.textContent = reason(error);
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      panel.open = false;
      clear();
    }
  }, { signal: view.signal });
  return panel;
}

function accessLog(data, { entries }) {
  const names = new Map(data.people.map(person => [person.id, person.name]));
  const name = id => names.get(id) || 'Unknown account';
  const list = el('ol', 'history');
  content.append(link('‹ People', 'people', 'back'), el('h1', '', 'Access log'), list);
  if (!entries.length) content.append(el('p', '', 'No role changes or update activity yet.'));
  for (const entry of entries) {
    const event = {
      grant: 'made ' + name(entry.targetId) + ' an admin',
      revoke: 'removed ' + name(entry.targetId) + ' as admin',
      check: 'checked for updates',
      install: 'requested an update',
      configure: 'changed update settings',
    }[entry.action] || 'managed the node';
    list.append(el('li', '', name(entry.actorId) + ' ' + event,
      el('small', '', new Date(entry.at).toLocaleString())));
  }
}

function personPage(data, person) {
  const assigned = data.bots.filter(bot => data.assignments.some(a => a.person === person.id && a.bot === bot.id));
  const available = data.bots.filter(bot => !assigned.includes(bot));
  const add = button('Add bot', () => picker(person, available, true, true), 'secondary');
  content.append(link('‹ People', 'people', 'back'), el('div', 'line between', identity(person, true), roleAction(person)), el('hr', ''),
    el('div', 'line between', el('h2', '', 'Bots added by this node'),
      available.length ? add : data.bots.length ? '' : link('New bot', 'new', 'secondary')));
  if (!assigned.length) content.append(el('p', '', 'No bots added yet.'));
  for (const bot of assigned) content.append(el('div', 'line', identity(bot),
    button('Remove', () => picker(person, [bot], true, false), 'danger')));
}

function accessHeading(title, entries) {
  const heading = el('h2', '', title);
  if (!entries.length) heading.append(' ', el('span', 'tag', 'Optional'));
  return heading;
}

function contacts(data, bot) {
  const assigned = data.people.filter(person => data.assignments.some(a => a.person === person.id && a.bot === bot.id));
  const available = data.people.filter(person => !assigned.includes(person));
  return el('div', 'box', accessHeading('Contacts', assigned),
    el('p', '', assigned.length ? assigned.map(person => person.name).join(', ')
      : 'Choose whose contacts include this bot. Its access settings still apply.'),
    !bot.external && assigned.length
      ? el('small', '', 'Blocking the bot or removing it from contacts stops personal app access and private alerts.') : '',
    el('div', 'line between',
      available.length ? button('Add to contacts', () => picker(bot, available, false, true), 'secondary') : '',
      assigned.length ? button('Remove from contacts', () => picker(bot, assigned, false, false)) : ''));
}

function modal(title, note, confirm, action, danger = false, dismiss = 'Cancel') {
  const heading = el('h2', '', title);
  heading.id = 'dialog-title';
  const options = el('div', 'list');
  const error = el('p', 'error');
  error.role = 'alert';
  const cancel = button(dismiss, () => dialog.close());
  const submit = button(confirm, async () => {
    const signal = view.signal;
    submit.disabled = cancel.disabled = true;
    options.inert = true;
    try {
      await action();
    } catch (e) {
      if (signal.aborted) return;
      error.textContent = reason(e);
      submit.disabled = cancel.disabled = false;
      options.inert = false;
    }
  }, danger ? 'primary danger' : 'primary');
  const description = el('p', '', note);
  description.id = 'dialog-note';
  dialog.replaceChildren(heading, description, options, error, el('div', 'controls', cancel, submit));
  dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
  dialog.onclick = e => {
    const rect = dialog.getBoundingClientRect();
    if (e.target === dialog && !cancel.disabled &&
      (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) dialog.close();
  };
  dialog.showModal();
  return { options, submit };
}

// Both directions edit the same assignment. A person picker batches changes for one bot.
function picker(subject, choices, choosingBot, adding) {
  const title = choosingBot
    ? (adding ? 'Add a bot for ' + subject.name : 'Remove ' + choices[0].name + ' for ' + subject.name + '?')
    : (adding ? 'Add ' : 'Remove ') + subject.name + (adding ? ' to contacts' : ' from contacts');
  const hosted = choosingBot ? choices.some(bot => !bot.external) : !subject.external;
  const note = adding ? 'The bot’s existing access limits still apply.'
    + (hosted ? ' If enabled, a bot hosted here can provide a personal app, see app activity and send private alerts.' : '')
    : 'This removes the contact added by your node.' + (hosted ? ' Personal app access stops.' : '')
      + ' Existing conversations and group memberships stay in place.';
  const { options, submit } = modal(title, note, adding ? 'Add' : 'Remove', async () => {
    const selected = Array.from(options.querySelectorAll('input:checked'), input => input.value);
    await request('assign', {
      id: choosingBot ? selected[0] : subject.id,
      people: choosingBot ? [subject.id] : selected,
      assigned: adding,
    });
    openPage();
  }, !adding);
  for (const item of choices) {
    const input = el('input', '');
    input.type = choosingBot ? 'radio' : 'checkbox';
    input.name = 'choice';
    input.value = item.id;
    input.checked = choices.length === 1;
    options.append(el('label', 'item', identity(item), input));
  }
  options.onchange = () => { submit.disabled = !options.querySelector('input:checked'); };
  options.onchange();
}

function credential(title, value, action, extra = '') {
  const code = el('code', 'value', value);
  return el('div', 'box', el('div', 'line between', el('h2', '', title), extra),
    el('div', 'credential', code, copy(action, code)));
}

function connection(bot) {
  const info = el('dl', '');
  for (const [name, value] of [
    ['First connected', bot.firstConnected ? new Date(bot.firstConnected).toLocaleString() : 'Never'],
    ['Current route', bot.route || 'No connection'],
    ['Bot ID', bot.id],
  ]) info.append(el('dt', '', name), el('dd', '', value));
  return info;
}

// The operator may paste this into another service. Never interpolate free text,
// group names, internal membership IDs or credentials from the detail response.
function botInstructions(nodeId, relays, destinationId) {
  if (!/^[a-f0-9]{64}$/.test(nodeId)) return null;
  if (destinationId !== undefined && !/^cng_[a-f0-9]{32}$/.test(destinationId)) return null;
  const lines = [
    destinationId ? 'Build a Pepper bot for this group.' : 'Build a Pepper bot.',
    'Use only the behavior and permissions I request. If anything is unclear, ask what should trigger the bot, what it should do and who can use it.',
    'Follow https://docs.peppermessenger.com/bots/v1/start.md',
    '',
    'PEPPER_NODE_ID=' + nodeId,
  ];
  if (destinationId) lines.push('PEPPER_DESTINATION_ID=' + destinationId);
  if (relays.length) {
    // Copy only plain, public relay endpoints. A path or query may carry a secret.
    const safe = relays.every(value => {
      if (!/^https?:\/\/[a-zA-Z0-9.:[\]-]+\/?$/.test(value) || !URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    });
    lines.push(safe ? 'PEPPER_RELAY_URLS=' + relays.join(',')
      : 'Require PEPPER_RELAY_URLS from the environment for this custom route.');
  }
  lines.push('', 'Read PEPPER_BOT_TOKEN from the runtime environment. Never ask me to paste it into chat.');
  lines.push('If I request reaction feedback, opt in with capabilities:["reactions"] in auth and check ready.capabilities. Handle kind:"reaction" before reading text. Deduplicate by eventId and acknowledge without replying or running commands.');
  if (destinationId) {
    lines.push(
      'For standalone posts, require the post capability and use only the configured destination. Keep the request ID, destination and text unchanged on retry.',
      'For incoming events, act only on mention or reply events where event.destinationId exactly matches PEPPER_DESTINATION_ID. This optional field requires the same posting permission at enqueue and delivery. Acknowledge other events without acting on them.');
  }
  lines.push('Test locally with synthetic data and show me how to deploy it.');
  return lines.join('\n');
}

const groupModes = { all: 'All groups', selected: 'Selected groups', none: 'No groups' };

function allowsGroup(policy, group) {
  return policy.groupMode === 'all' || (policy.groupMode === 'selected' && policy.groups.includes(group));
}

function editAccess(policy, groups, save) {
  const { options, submit } = modal('Edit bot access',
    'Changes disconnect the worker and may discard queued events.',
    'Save access', () => save({
      revision: policy.revision,
      directMessages: direct.checked,
      ownerVoice: voice.checked,
      ownerAlerts: alerts.checked,
      personalApps: personal.checked,
      groupMode: mode(),
      groups: selectedIds(),
    }));

  function choice(parent, title, hint, checked, radio = false) {
    const input = el('input', '');
    input.type = radio ? 'radio' : 'checkbox';
    if (radio) input.name = 'groupMode';
    input.checked = checked;
    parent.append(el('label', 'access-choice', input, el('span', '', title, hint ? el('small', '', hint) : '')));
    return input;
  }
  const direct = choice(options, 'Direct messages', 'Receive and reply to private messages.', policy.directMessages);
  const voice = choice(options, 'My voice messages',
    'Let this bot receive recordings you send in your direct chat. Its operator may process the audio outside Pepper.', policy.ownerVoice === true);
  const alerts = choice(options, 'Owner alerts',
    'Get private alerts if this bot is in your contacts. Turn on direct messages to use its app too.', policy.ownerAlerts);
  let otherAccounts = policy.personalApps;
  const personal = choice(options, 'Personal apps',
    'Let other contacts on this node use the app and get private alerts. The bot sees their app activity. Requires direct messages.', otherAccounts);
  personal.onchange = () => { otherAccounts = personal.checked; };
  const modes = el('fieldset', '', el('legend', '', 'Group access'));
  const hints = {
    all: 'Include groups owned by others.',
    selected: 'Choose from groups you own.',
    none: 'Block group activity. Keep memberships.',
  };
  for (const [id, name] of Object.entries(groupModes)) {
    choice(modes, name, hints[id], id === policy.groupMode, true).value = id;
  }
  const list = el('fieldset', '', el('legend', '', 'Your groups'));
  for (const row of groups) {
    choice(list, row.name, row.grant ? 'Member' : 'Not a member', policy.groups.includes(row.group)).value = row.group;
  }
  if (!groups.length) list.append(el('small', '', 'Create a group before selecting it here.'));
  options.append(modes, el('small', '', 'Membership and posting are separate.'), list);
  const mode = () => modes.querySelector('input:checked').value;
  const selectedIds = () => mode() === 'selected'
    ? Array.from(list.querySelectorAll('input:checked'), input => input.value) : [];
  options.onchange = () => {
    voice.disabled = !direct.checked;
    if (voice.disabled) voice.checked = false;
    personal.disabled = !direct.checked;
    personal.checked = direct.checked && otherAccounts;
    list.hidden = mode() !== 'selected';
    const ids = selectedIds();
    const unchanged = direct.checked === policy.directMessages && alerts.checked === policy.ownerAlerts &&
      voice.checked === (policy.ownerVoice === true) && personal.checked === policy.personalApps &&
      mode() === policy.groupMode && ids.length === policy.groups.length && ids.every(id => policy.groups.includes(id));
    submit.disabled = unchanged || (!list.hidden && !ids.length);
  };
  options.onchange();
  direct.focus();
}

function botAccess(data, bot, nodeId, relays) {
  const { id } = bot;
  const owner = data.people.find(person => person.owner);
  const assigned = owner && data.assignments.some(a => a.person === owner.id && a.bot === id);
  const access = el('div', 'box', 'Loading access…');
  const shareNote = el('p', '');
  const panel = el('div', 'box groups');
  panel.hidden = true;
  const signal = view.signal;
  let version = 0;
  let rendered;

  // Only the latest read may paint. Keep focus and open instructions intact
  // on unchanged polls. Never poll the detail endpoint to refresh grants.
  async function load(afterChange = false) {
    const current = ++version;
    try {
      const [{ groups }, policy] = await Promise.all([
        request('groups', { id }, signal),
        request('bot-access', { id }, signal),
      ]);
      if (current !== version || (dialog.open && !afterChange)) return;
      const snapshot = JSON.stringify([groups, policy.revision]);
      if (rendered === snapshot) return;
      render(groups, policy);
      panel.hidden = false;
      rendered = snapshot;
    } catch (e) {
      if (signal.aborted || current !== version || (dialog.open && !afterChange)) return;
      rendered = undefined;
      shareNote.textContent = 'Sharing the profile keeps the bot’s existing access limits.';
      panel.hidden = true;
      panel.replaceChildren();
      access.replaceChildren(el('h2', '', 'Access'), el('p', 'error', reason(e)), button('Try again', () => load()));
    }
  }

  async function changed(action, body) {
    let result;
    try {
      result = await request(action, { id, ...body }, signal);
    } catch (error) {
      if (!(error instanceof AdminConflict) || signal.aborted) throw error;
      notify(error.message);
    }
    await load(true);
    signal.throwIfAborted();
    dialog.close();
    return result;
  }

  function createGroup(policy) {
    const name = el('input', '');
    name.maxLength = 100;
    name.autocomplete = 'off';
    const requestId = crypto.randomUUID();
    const { options, submit } = modal('New private group',
      policy.groupMode === 'selected' ? 'Only you will be in this group. Select it in Edit access before adding the bot.'
        : 'Only you will be in this group. You can add the bot next.', 'Create group', async () => {
        const result = await changed('create-group', { name: name.value.trim(), requestId });
        if (!result || signal.aborted) return;
        if (policy.groupMode === 'selected') notify('Group created. Select it in Edit access.');
        else addBot({ group: result.group, name: name.value.trim() });
      });
    options.append(el('label', '', 'Group name', name));
    submit.disabled = true;
    name.oninput = () => { submit.disabled = !name.value.trim(); };
    name.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) submit.click();
    };
    name.focus();
  }

  function addBot({ group, name }) {
    const requestId = crypto.randomUUID();
    modal('Add ' + bot.name + ' to ' + name + '?',
      'The bot can receive new mentions, replies and reactions to its messages. It can’t read earlier messages or group attachments. Posting updates requires separate permission.',
      'Add bot', () => changed('add-group-bot', { group, requestId }));
  }

  function posting({ group, name, grant, destinationId }) {
    const enabled = !destinationId;
    modal((enabled ? 'Allow ' + bot.name + ' to post updates in ' : 'Stop updates in ') + name + '?',
      enabled ? 'Everyone in this group can see the bot’s posts. The bot can receive new mentions, replies and reactions to its messages.'
        : 'This destination ID will stop working permanently. Allowing updates again creates a new ID.',
      enabled ? 'Allow updates' : 'Stop updates',
      () => changed('group-posting', { group, grant, enabled, previousDestinationId: destinationId }), !enabled);
  }

  function invitation({ group, name, pendingInvitation }) {
    const { requestId, name: contact, expiresAt, status } = pendingInvitation;
    const expiry = new Date(expiresAt);
    const time = el('time', '', expiry.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
    time.dateTime = expiry.toISOString();
    const cancel = button('Cancel invitation', () => {
      modal('Cancel the invitation for ' + contact + '?',
        'Your node will stop trying to invite ' + contact + ' to ' + name + '.',
        'Cancel invitation', () => changed('cancel-group-contact', { group, requestId }), true, 'Keep waiting');
    }, 'danger');
    const note = status === 'legacy'
      ? 'Their node supports group bots. We’ll send the invitation once it confirms support for bot posts.'
      : 'We’ll send the invitation once their node confirms support for group bot posts.';
    return el('div', 'group-invitation', el('b', '', 'Pending invitation for ', contact),
      el('small', '', note),
      el('div', 'line between', el('small', '', 'Expires ', time), cancel));
  }

  function member(row, policy) {
    const enabled = !!row.destinationId;
    const allowed = allowsGroup(policy, row.group);
    const rights = !allowed ? 'Blocked by bot access' : enabled ? 'Updates allowed' : 'Mentions, replies and reactions';
    const line = el('div', 'line between', el('div', '', el('b', '', row.name),
      el('small', '', rights)));
    if (enabled || (allowed && bot.status !== 'paused')) line.append(button(enabled ? 'Stop updates' : 'Allow updates',
      () => posting(row), enabled ? 'danger' : 'secondary'));
    const section = el('div', 'group-row', line);
    if (row.pendingInvitation) section.append(invitation(row));
    if (enabled && allowed && bot.status !== 'paused') {
      const setup = botInstructions(nodeId, relays, row.destinationId);
      if (!setup) {
        section.append(el('p', 'error', 'Couldn’t verify the group configuration. Refresh and try again.'));
        return section;
      }
      const prompt = el('code', 'value', setup);
      const destination = el('code', 'value', row.destinationId);
      section.append(el('div', 'group-actions', copy('Copy setup for coding agent', prompt),
        copy('Copy destination ID', destination)),
        el('details', '', el('summary', '', 'Review setup'), prompt,
          el('small', '', 'Destination ID'), destination,
          el('small', '', 'Provide the bot token separately as a secret on your host.')));
    }
    return section;
  }

  function render(groups, policy) {
    // A name is not a destination. Distinguish same-named groups in the
    // chooser, confirmations and copy controls without putting it in the prompt.
    const counts = new Map();
    for (const { name } of groups) counts.set(name, (counts.get(name) || 0) + 1);
    groups = groups.map(row => counts.get(row.name) > 1
      ? { ...row, name: row.name + ' · ' + row.group.slice(-8) } : row);
    const available = groups.filter(row => !row.grant && allowsGroup(policy, row.group));
    const members = groups.filter(row => row.grant);
    const edit = () => editAccess(policy, groups, update => changed('set-bot-access', update));
    const labels = groups.filter(row => policy.groups.includes(row.group)).map(row => row.name);
    const scope = policy.groupMode === 'selected' ? labels.join(', ') || 'No selected groups' : groupModes[policy.groupMode];
    const remoteGroups = policy.groupMode === 'all';
    let apps = policy.directMessages && policy.ownerAlerts ? 'Owner only' : 'Off';
    if (policy.directMessages && policy.personalApps) apps = policy.ownerAlerts ? 'All contacts' : 'Other contacts';
    shareNote.textContent = policy.directMessages
      ? remoteGroups ? 'People can ask their node owner to import this profile. Group membership still requires a separate invitation.'
        : 'On other nodes, this bot is available for direct messages only.'
      : remoteGroups ? 'Direct messages are off. Other nodes can use this bot only in groups it joins.'
        : 'Current access settings block direct messages and groups on other nodes. Sharing this link only shares the profile.';
    if (policy.personalApps) shareNote.textContent += ' Personal apps are only available on this node.';
    access.replaceChildren(
      el('div', 'line between', el('h2', '', 'Access'), button('Edit access', edit, 'secondary')),
      el('dl', 'access-summary',
        el('dt', '', 'Direct messages'), el('dd', '', policy.directMessages ? 'On' : 'Off'),
        el('dt', '', 'My voice messages'), el('dd', '', policy.ownerVoice === true ? 'On' : 'Off'),
        el('dt', '', 'Owner alerts'), el('dd', '', policy.ownerAlerts ? 'On' : 'Off'),
        el('dt', '', 'Personal apps'), el('dd', '', apps),
        el('dt', '', 'Group access'), el('dd', '', scope)),
      el('small', '', 'Only people on this node with the bot in their contacts can use its app. Group membership and posting are separate.'));
    const heading = el('div', 'line between', accessHeading('Groups', members));
    panel.replaceChildren(heading);
    if (policy.groupMode === 'none') {
      panel.append(el('p', '', 'Group access is off. Choose Edit access to change it.'));
    } else if (bot.status === 'paused') {
      panel.append(el('p', '', 'Resume the bot to add it to groups or start posting again.'));
    } else if (!assigned && owner && (!members.length || available.length || policy.groupMode === 'all')) {
      panel.append(el('p', '', (members.length ? 'To invite this bot to another group, add it to your contacts.'
        : 'To invite this bot to a group you own, add it to your contacts.') +
        (policy.ownerAlerts ? ' This also allows it to send you private alerts.' : '')),
        button('Add to my contacts', () => picker(bot, [owner], false, true), 'secondary'));
    } else if (assigned) {
      heading.append(button('New private group', () => createGroup(policy), 'secondary'));
      if (!members.length) panel.append(el('p', '', 'You can invite this bot to a group you own before it connects. Posting updates requires separate permission.'));
      if (available.length) {
        const list = el('details', '', el('summary', '', 'Add to an existing group'));
        for (const row of available) list.append(button(row.name, () => addBot(row), 'item'));
        panel.append(list);
      }
    }
    if (policy.groupMode !== 'none' && bot.status !== 'paused') {
      panel.append(el('small', '', 'As group owner, choose Allow updates to get a destination ID, even before the bot connects. Use Stop updates to revoke it.'));
    }
    for (const row of members) panel.append(member(row, policy));
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !dialog.open) load();
  }, { signal });
  load();
  return { access, panel, shareNote, load };
}

function botPage(data, { bot, token, nodeId, relays }) {
  const id = bot.id;
  const title = identity(bot, true);
  const guide = byId('guide').cloneNode(true);
  guide.removeAttribute('id');
  guide.textContent = 'Bot guide ↗';
  const instructions = botInstructions(nodeId, relays);
  const prompt = el('code', 'value', instructions || '');
  const setup = el('div', 'box', el('div', 'line between', el('h2', '', 'Build your bot'), guide));
  if (instructions) {
    setup.append(el('p', '', 'Tell your coding agent what the bot should do. These instructions include the connection settings and keep your token private.'),
      copy('Copy instructions', prompt), el('details', '', el('summary', '', 'Review instructions'), prompt));
  } else {
    setup.append(el('p', 'error', 'Couldn’t verify the node ID. Refresh and try again.'));
  }
  const revoke = button('Revoke', () => {
    const requestId = crypto.randomUUID();
    modal('Replace the bot token?', 'This disconnects the running program immediately. Update its secret before reconnecting. Contacts and groups stay in place.',
      'Revoke and replace', async () => {
        await request('revoke', { id, requestId });
        tabs.postMessage(id);
        openPage();
      }, true);
  }, 'danger');
  const secret = token ? credential('Bot token', token, 'Copy token', revoke)
    : el('div', 'box', el('h2', '', 'Bot token unavailable'), el('p', '', 'The node could not recover this token. Revoke it to get a replacement.'), revoke);
  if (token) secret.append(el('small', '', 'Keep this private. Anyone with this token can run your bot.'));
  const details = el('details', '', el('summary', '', 'Deployment details'),
    el('p', '', 'Set ', el('code', '', 'PEPPER_NODE_ID'), ' and store ', el('code', '', 'PEPPER_BOT_TOKEN'), ' as a secret on your host.'),
    relays.length ? el('p', '', 'Set ', el('code', '', 'PEPPER_RELAY_URLS'), ' to the custom list above.') : '',
    connection(bot));
  const paused = bot.status === 'paused';
  const pause = button(paused ? 'Resume bot' : 'Pause bot', () => modal(
    (paused ? 'Resume ' : 'Pause ') + bot.name + '?',
    paused ? 'Your bot can reconnect and use its existing permissions.' : 'This disconnects the bot and stops it from sending and receiving messages until you resume.',
    paused ? 'Resume' : 'Pause', async () => {
      await request('pause', { id, paused: !paused });
      openPage();
    }));
  const remove = button('Remove bot', () => modal('Remove ' + bot.name + '?',
    'This permanently disables the bot for everyone. Past messages stay in their conversations.',
    'Remove bot', async () => {
      await request('remove', { id });
      tabs.postMessage(id);
      location.hash = 'bots';
    }, true), 'danger');

  const permissions = botAccess(data, bot, nodeId, relays);
  content.append(link('‹ Bots', 'bots', 'back'),
    el('div', 'line between', title, link('Edit profile', 'edit/' + id)),
    bot.description ? el('p', '', bot.description) : '',
    setup, permissions.access, contacts(data, bot),
    credential('Node ID', nodeId, 'Copy ID'), secret,
    relays.length ? credential('Custom relays', relays.join(','), 'Copy URLs') : '',
    details, permissions.panel, profileLink(id, permissions.shareNote), el('hr', ''), el('div', 'line between', pause, remove));

  // Refresh only this bot's status and group destinations.
  const signal = view.signal;
  let pending = false;
  refresh = setInterval(async () => {
    if (document.hidden || dialog.open || pending) return;
    pending = true;
    try {
      const [{ bot: current }] = await Promise.all([request('status', { id }), permissions.load()]);
      if (signal.aborted) return;
      if (dialog.open) return;
      if (current.status === 'removed' || (current.status === 'paused') !== paused) return openPage();
      title.querySelector('small').replaceWith(el('small', current.status, status(current)));
      details.querySelector('dl').replaceWith(connection(current));
    } catch {
      if (!signal.aborted) title.querySelector('small').replaceWith(el('small', '', 'Connection status unavailable'));
    } finally {
      pending = false;
    }
  }, 8000);
}

function profileLink(id, shareNote) {
  const section = el('details', '', el('summary', '', 'Share contact link'));
  const viewLink = el('div', '');
  const signal = view.signal;
  async function load(action) {
    const result = await request(action, { id });
    const text = el('code', 'value', result.link);
    viewLink.replaceChildren(text, el('div', 'line between', copy('Copy link', text),
      button('Replace link', () => modal('Replace contact link?',
        'The old link will stop working for new additions. Existing contacts and the bot token won’t change.',
        'Replace link', async () => {
          await load('replace-link');
          dialog.close();
        }, true), 'danger')));
  }
  section.append(shareNote, viewLink);
  section.ontoggle = async () => {
    if (!section.open) return;
    viewLink.textContent = 'Loading…';
    try {
      await load('link');
    } catch (e) {
      if (!signal.aborted) viewLink.textContent = reason(e);
    }
  };
  return section;
}

function externalInfo(bot) {
  return el('div', '', identity(bot, true), el('p', '', bot.description),
    el('div', 'box', el('h2', '', 'Operated by ' + bot.operator),
      el('p', '', 'The hosting node controls access. If allowed, the bot can receive direct messages, group mentions, replies and reactions to its own messages.')));
}

function externalPage(data, bot) {
  content.append(link('‹ Bots', 'bots', 'back'), externalInfo(bot), contacts(data, bot));
}

function importPage() {
  const url = el('input', '');
  url.type = 'url';
  url.id = 'url';
  url.required = true;
  url.autocomplete = 'off';
  url.spellcheck = false;
  const label = el('label', '', 'Bot profile link');
  label.htmlFor = url.id;
  const submit = el('button', 'primary', 'Review bot');
  const error = el('p', 'error');
  error.role = 'alert';
  const form = el('form', '', label, url, error, el('div', 'controls', link('Cancel', 'bots'), submit));
  const signal = view.signal;
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = url.readOnly = true;
    const link = url.value.trim();
    try {
      const { bot, nodeId } = await request('preview', { link });
      const { options } = modal('Add this bot to your node?',
        'You can choose who gets this contact after adding it.', 'Add bot', async () => {
          const { id } = await request('import', { id: bot.id, link });
          location.hash = 'bots/' + id;
        });
      options.append(externalInfo(bot), el('small', '', 'Home node ID'), el('code', '', nodeId));
      error.textContent = '';
    } catch (e) {
      if (!signal.aborted) error.textContent = 'Couldn’t verify this bot. Check the link and make sure its node is online.';
    } finally {
      submit.disabled = url.readOnly = false;
    }
  };
  content.append(link('‹ Bots', 'bots', 'back'), el('h1', '', 'Add from link'), form);
}

// Match the node's contact portrait format, discarding metadata and original pixels.
async function portrait(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error();
  const image = await createImageBitmap(file);
  const canvas = el('canvas', '');
  try {
    const ctx = canvas.getContext('2d');
    const side = Math.min(image.width, image.height);
    for (const size of [160, 144, 128, 112, 96, 80, 64, 48]) {
      canvas.width = canvas.height = size;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
      if (size === 160 && !ctx.getImageData(0, 0, size, size).data.some((v, i) => i % 4 === 3 && v < 255)) {
        for (const quality of [0.91, 0.82, 0.65, 0.45]) {
          const photo = canvas.toDataURL('image/jpeg', quality).split(',')[1];
          if (photo.length <= 24576) return photo;
        }
        break;
      }
      const photo = canvas.toDataURL('image/png').split(',')[1];
      if (photo.length <= 24576) return photo;
    }
  } finally {
    image.close();
  }
  throw new Error();
}

function editor(bot) {
  const draft = bot ? { id: bot.id } : { requestId: crypto.randomUUID() };
  const back = bot ? 'bots/' + bot.id : 'bots';
  const name = el('input', '');
  const description = el('input', '');
  name.value = bot?.name || '';
  name.required = true;
  name.maxLength = 100;
  description.value = bot?.description || '';
  const file = el('input', '');
  file.hidden = true;
  file.type = 'file';
  file.accept = 'image/jpeg,image/png';
  const preview = el('div', '');
  const choose = button('Choose photo', () => file.click());
  const remove = button('Remove photo', () => {
    photo = null;
    photoError.textContent = '';
    renderPreview();
  });
  const photoError = el('p', 'error');
  const error = el('p', 'error');
  error.role = photoError.role = 'alert';
  const submit = el('button', 'primary', bot ? 'Save changes' : 'Create bot');
  let photo = bot?.photo || null;
  function renderPreview() {
    preview.replaceChildren(avatar({ name: name.value, photo }, true));
    choose.textContent = photo || photoError.textContent ? 'Change photo' : 'Choose photo';
    remove.hidden = !photo && !photoError.textContent;
    submit.disabled = !!photoError.textContent;
  }
  name.oninput = renderPreview;
  file.onchange = async () => {
    const selected = file.files[0];
    if (!selected) return;
    file.value = '';
    choose.disabled = remove.disabled = submit.disabled = true;
    photoError.textContent = 'Preparing photo…';
    try {
      photo = await portrait(selected);
      photoError.textContent = '';
    } catch {
      photoError.textContent = 'Choose a JPG or PNG up to 20 MB, or remove the photo to continue.';
    } finally {
      choose.disabled = remove.disabled = false;
      renderPreview();
    }
  };
  renderPreview();
  const form = el('form', '', el('div', 'box line', preview, file,
    el('div', 'grow', el('div', 'line between', choose, remove), el('small', '', 'Optional · JPG or PNG'))),
    photoError, el('label', '', 'Bot name', name), el('label', '', 'About (optional)', description),
    error, el('div', 'controls', link('Cancel', back), submit));
  const signal = view.signal;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const profile = { name: name.value.trim(), description: description.value.trim(), photo };
    if (!profile.name || new TextEncoder().encode(profile.name).length > 100) {
      error.textContent = 'Enter a bot name up to 100 bytes.';
      return;
    }
    if (Array.from(profile.description).length > 300) {
      error.textContent = 'Keep the description to 300 characters or fewer.';
      return;
    }
    form.inert = true;
    submit.disabled = true;
    try {
      const result = await request(bot ? 'edit' : 'create', { ...draft, ...profile });
      location.hash = 'bots/' + (bot?.id || result.id);
    } catch (e) {
      if (signal.aborted) return;
      form.inert = false;
      submit.disabled = false;
      error.textContent = reason(e);
    }
  };
  content.append(link('‹ Bots', 'bots', 'back'), el('h1', '', bot ? 'Edit profile' : 'New bot'),
    el('p', '', 'Choose how your bot appears in chats.'), form);
}

byId('logout').onclick = logout;
tabs.onmessage = ({ data }) => {
  if (data === 'logout') signedOut('Signed out in another tab.');
  else if (data === 'signed-in') {
    signedOut('Another tab signed in. Reload this page to use that session.');
    login.hidden = true;
    retry(openPage);
  }
  else if (location.hash === '#bots/' + data) openPage();
};
window.addEventListener('pagehide', () => signedOut('Checking your session…'));
window.addEventListener('pageshow', event => { if (event.persisted) openPage(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && expiresAt && Date.now() >= expiresAt) expire();
  if (!document.hidden && validUntil && !login.disabled) renderCode();
});
if (window.top === window && location.pathname === '/admin' && window.isSecureContext) {
  window.addEventListener('hashchange', openPage);
  openPage();
} else {
  byId('notice').textContent = 'Use HTTPS or open this page on localhost to manage your node.';
}
