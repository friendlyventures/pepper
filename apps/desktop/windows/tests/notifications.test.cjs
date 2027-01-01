const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { appURL } = require('../electron/shell.cjs');
const { install } = require('../electron/notifications.cjs');

function session(platform = 'win32') {
  const handlers = {};
  const toasts = [];
  let activate;
  const page = Object.assign(new EventEmitter(), {
    mainFrame: { url: appURL },
    isAudioMuted: () => !!win.muted,
    send(name, peer) { page.emit(name, peer); },
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: page,
    isVisible: () => win.visible, isFocused: () => win.focused,
    isDestroyed: () => false, isMinimized: () => !!win.minimized,
    restore() { win.minimized = false; },
    show() { win.visible = true; }, focus() { win.focused = true; },
    hide() { win.visible = false; },
    setOverlayIcon(icon, label) { win.badge = icon ? label : null; },
  });
  const incoming = install(win, {}, {
    powerMonitor: { getSystemIdleState: () => win.idle ? 'idle' : 'active' },
    app: Object.assign(new EventEmitter(), { setBadgeCount(count) { win.count = count; } }),
    ipcMain: { handle(name, action) { handlers[name] = action; } },
    nativeImage: { createFromBitmap: bytes => bytes },
    Menu: { buildFromTemplate() {} },
    Tray: class extends EventEmitter { setImage() {} setToolTip() {} setContextMenu() {} },
    Notification: class extends EventEmitter {
      static isSupported() { return true; }
      static handleActivation(handler) { activate = handler; }
      constructor(options) { super(); this.options = options; this.id = options.id; }
      show() { toasts.push(this); }
      close() { this.closed = true; }
    },
  }, platform);
  const event = { sender: page, senderFrame: page.mainFrame };
  return {
    win, toasts, activate, incoming,
    requests: snapshot => handlers['notifications:requests'](event, snapshot),
    updates: snapshot => handlers['notifications:updates'](event, snapshot),
    sync: (counts, preference, replaced, reactions, retained, apps) => handlers['notifications:sync'](event, counts && {
      counts, preference, replaced, reactions, retained, ...apps, badge: new Uint8Array(32 * 32 * 4),
    }),
    result: (id, queued) => handlers['notifications:reply-result'](event, { id, queued }),
    arrive: (peer, replySession, reaction, count = 1) => handlers['notifications:show'](event, {
      peer, ...(reaction === undefined ? { count } : { reaction }), replySession,
      preview: { title: 'Sender', body: 'Private', icon: new Uint8Array(96 * 96 * 4) },
    }),
  };
}

const a = 'a'.repeat(64), b = 'b'.repeat(64);
const pairing = '58274e25-73d3-4eb2-82d0-7f20dced05b7';

test('catch-up waits for mute history, then resumes with the first fresh message', async () => {
  const { reconcileSnapshot } = await import('../../shared/incoming.ts');
  // Long histories can lack a full unread ID window. The transcript
  // updates before the next authenticated counts and quiet list arrive.
  const row = (sender, id) => ({ sender, id, status: 'received', createdAt: id });
  const messages = [row(a, 1)];
  const counts = { [a]: 150, [b]: 1 };
  const initial = { ...reconcileSnapshot(null, counts, messages), counts, unreadRevision: 1 };
  messages.push(row(a, 2), row(b, 3));
  const partial = reconcileSnapshot(initial, counts, messages, { unreadRevision: 1 });
  assert.deepEqual(partial.arrivals, []);
  const read = { [a]: 150 };
  const local = reconcileSnapshot(initial, read, messages, { unreadRevision: 1 });
  assert.deepEqual(local.arrivals, []);
  const next = { [a]: 151, [b]: 1 };
  const complete = reconcileSnapshot({ ...initial, ...local, counts: read }, next, messages,
    { unreadRevision: 3, quietPeers: [a] });
  assert.deepEqual(complete.arrivals, [b]);
  const baseline = { ...complete, counts: next, unreadRevision: 3 };
  assert.deepEqual(reconcileSnapshot(baseline, next, messages, { unreadRevision: 4 }).arrivals, []);
  messages.push(row(a, 4));
  const fresh = reconcileSnapshot(baseline, { ...next, [a]: 152 }, messages, { unreadRevision: 5 });
  assert.deepEqual(fresh.arrivals, [a]);
});

test('a conversation mute retires messages and reactions, preserving other chats and their badge', () => {
  const group = 'group:' + a + ':' + pairing;
  for (const platform of ['win32', 'linux']) {
    const { sync, arrive, toasts, win } = session(platform);
    const update = mutedPeers => sync({ [a]: 1, [group]: 2 }, 'preview', [], { [a]: 10 }, [], { mutedPeers });
    update([]);
    arrive(a, pairing);
    arrive(a, undefined, 10);
    arrive(group, pairing, undefined, 2);
    toasts.forEach(toast => toast.emit('show'));
    update([a]);
    assert.deepEqual(toasts.map(t => !!t.closed), [true, true, false]);
    if (platform === 'linux') assert.equal(win.count, 2);
    else assert.match(win.badge, /2 unread/);
    // Old preview decodes finishing after the mute must stay silent.
    arrive(a, pairing);
    arrive(a, undefined, 10);
    update([]);
    assert.equal(toasts.length, 3);
    sync({ [a]: 2, [group]: 2 }, 'preview');
    arrive(a, pairing, undefined, 2);
    assert.equal(toasts.length, 4);
  }
});

test('switching to an app retires chat replies, keeps sales alerts and honors mute', () => {
  for (const platform of ['win32', 'linux']) {
    const { win, sync, arrive, toasts } = session(platform);
    const enter = (count, mutedApps = []) => sync({ [a]: count }, 'preview', [], {}, [], { appOnly: [a], mutedApps });
    sync({ [a]: 1 }, 'preview');
    arrive(a, pairing);
    toasts[0].emit('show');
    enter(1);
    assert.equal(toasts[0].closed, true);
    if (platform === 'linux') assert.equal(win.count, 0);
    enter(2);
    arrive(a, pairing, undefined, 2);
    assert.equal(toasts[1].options.hasReply, undefined);
    assert.equal(toasts[1].options.body, 'New update');
    enter(3, [a]);
    arrive(a, pairing, undefined, 3);
    assert.equal(toasts.length, 2);
  }
});

test('Windows and Linux retire bot receipts without revealing private fields or allowing chat replies', async () => {
  const { authorizedUpdate, reconcileUpdates, resolveUpdate } = await import('../../shared/botAlerts.ts');
  const { randomUUID } = require('node:crypto');
  for (const platform of ['linux', 'win32']) {
    const { win, sync, updates, toasts } = session(platform);
    const view = { id: 'local', botName: 'Poll', revision: 1, surface: 'message', private: true,
      notify: true, unread: true, approved: true, alerts: true, fallback: 'Confidential' };
    const chat = { contacts: [{ id: a }], botUI: { forPeer: () => ({ tabs: [], messages: [view] }) } };
    let state;
    const deliver = () => {
      const { next, arrivals } = reconcileUpdates(chat, 'preview', state, randomUUID);
      state = next;
      updates({ session: pairing, preference: 'preview', arrivals, active: next.live.map(t => t.handle) });
    };
    sync({}, 'preview');
    deliver();
    assert.equal(toasts.length, 0);
    view.revision++;
    deliver();
    deliver();
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].options.body, 'Private update');
    assert.ok(!toasts[0].options.hasReply);
    toasts[0].emit('show');
    const { handle } = state.live[0];
    assert.equal(resolveUpdate(chat, state, handle).peer, a);
    assert.equal(authorizedUpdate({ ok: true, views: [view] }, 'local'), true);
    const dashboard = { id: 'sales', surface: 'tab', appOnly: true };
    assert.equal(authorizedUpdate({ ok: true, views: [dashboard, view] }, 'local'), false);
    assert.equal(authorizedUpdate({ ok: true, views: [dashboard, { ...view, private: false }] }, 'local'), false);
    assert.equal(authorizedUpdate({ ok: true, views: [] }, 'local'), false);
    assert.equal(authorizedUpdate({ ok: true, views: [{ ...view, approved: false }] }, 'local'), false);
    view.notify = false;
    view.revision++;
    deliver();
    assert.equal(state.live[0].handle, handle);
    win.webContents.on('notifications:open', () => assert.fail('Stale notification'));
    view.alerts = false;
    assert.equal(resolveUpdate(chat, state, handle), undefined);
    deliver();
    toasts[0].emit('click');
    assert.equal(toasts[0].closed, true);
  }
});

test('only direct cards in the bot DM reveal bounded milestone text with previews on', async () => {
  const { reconcileUpdates, resolveUpdate } = await import('../../shared/botAlerts.ts');
  const view = { id: 'card', botId: a, botName: 'Parcel', revision: 1, surface: 'message', direct: true,
    created: 1, createdMs: 1600, private: false, approved: true, alerts: true, unread: true,
    notify: true, fallback: 'Out for\ndelivery' };
  const page = { tabs: [], messages: [view] };
  const chat = { contacts: [{ id: a }], botUI: { forPeer: () => page } };
  const receipt = preference => {
    const baseline = reconcileUpdates(chat, preference, undefined, () => 'opaque');
    view.revision++;
    return reconcileUpdates(chat, preference, baseline.next, () => 'opaque');
  };
  assert.deepEqual(receipt('off').arrivals, []);
  assert.deepEqual(receipt('generic').arrivals, [{ id: 'opaque' }]);
  const milestone = receipt('preview');
  assert.equal(milestone.arrivals[0].body, 'Out for delivery');
  assert.equal(resolveUpdate(chat, milestone.next, 'opaque').peer, a);
  chat.mutedUntil = { [a]: 1 };
  assert.equal(resolveUpdate(chat, milestone.next, 'opaque'), undefined);
  assert.deepEqual(receipt('preview').arrivals, []);
  delete chat.mutedUntil;
  view.fallback = '📦'.repeat(65);
  assert.equal(receipt('preview').arrivals[0].body, 'New update');
  view.fallback = 'Out for delivery';
  view.botId = b;
  assert.equal(receipt('preview').arrivals[0].body, 'New update');
  view.botId = a;
  delete view.direct;
  assert.equal(receipt('preview').arrivals[0].body, 'New update');
  page.messages = [];
  assert.equal(resolveUpdate(chat, milestone.next, 'opaque'), undefined);
});

test('app notices independently target the live tab, respect peer reads and never grant Reply', async () => {
  const { authorizedUpdate, reconcileUpdates, resolveUpdate } = await import('../../shared/botAlerts.ts');
  const { randomUUID } = require('node:crypto');
  for (const platform of ['linux', 'win32']) {
    const { sync, updates, toasts } = session(platform);
    const tab = { id: 'registered', viewId: 'sales', botId: b, botName: 'Sales', surface: 'tab', revision: 2,
      approved: true, alerts: true, private: false, appOnly: true, unread: false, notify: false };
    const notice = { ...tab, id: 'personal', viewId: 'notice:registered', noticeFor: 'sales', surface: 'message',
      private: true, appOnly: false, unread: true, notify: true, fallback: 'Goal\nmet' };
    const page = { tabs: [tab], appOnly: tab, messages: [], notices: [notice] };
    const chat = { contacts: [{ id: a }], botUI: { forPeer: () => page } };
    let state;
    const deliver = (preference = 'preview') => {
      sync({}, preference);
      const { next, arrivals } = reconcileUpdates(chat, preference, state, randomUUID);
      state = next;
      updates({ session: pairing, preference, arrivals, active: state.live.map(t => t.handle) });
    };
    deliver();
    assert.equal(toasts.length, 0);
    notice.revision++;
    deliver();
    deliver();
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].options.body, 'Goal met');
    assert.ok(!toasts[0].options.hasReply);
    toasts[0].emit('show');
    const handle = state.live[0].handle;
    const click = resolveUpdate(chat, state, handle);
    assert.equal(click.view, tab.id);
    const verify = (target, event) => authorizedUpdate({ ok: true, views: [target, event] }, click.view, click.notice);
    assert.equal(verify(tab, notice), true);
    assert.equal(verify({ ...tab, botId: a }, notice), false);
    assert.equal(verify({ ...tab, id: 'reissued' }, notice), false);
    assert.equal(verify({ ...tab, alerts: false }, notice), false);
    assert.equal(verify(tab, { ...notice, revision: 4 }), false);
    assert.equal(verify(tab, { ...notice, unread: false }), false);
    tab.revision++;
    deliver();
    assert.equal(state.live[0].handle, handle);
    notice.unread = false;
    deliver();
    assert.equal(toasts[0].closed, true);
    assert.equal(resolveUpdate(chat, state, handle), undefined);
    tab.alerts = false;
    notice.unread = true;
    notice.revision++;
    deliver();
    tab.alerts = true;
    deliver();
    assert.equal(toasts.length, 1);
    deliver('generic');
    notice.revision++;
    deliver('generic');
    assert.equal(toasts.length, 2);
    assert.equal(toasts[1].options.title, 'Pepper');
    assert.equal(toasts[1].options.body, 'New update');
    // Conversation mute covers app-only notices, without changing the tab
    // preference, consuming unread markers, or replaying on unmute.
    toasts[1].emit('show');
    chat.mutedUntil = { [a]: -1 };
    assert.equal(resolveUpdate(chat, state, state.live[0].handle), undefined);
    notice.revision++;
    deliver('generic');
    assert.equal(toasts[1].closed, true);
    chat.mutedUntil = {};
    deliver('generic');
    assert.equal(toasts.length, 2);
    assert.ok(tab.alerts && notice.unread);
    notice.revision++;
    deliver('generic');
    assert.equal(toasts.length, 3);
  }
});

test('Linux uses launcher badges, does not trap Close and opens the chat from the notification', () => {
  const { win, sync, arrive, toasts } = session('linux');
  let opened;
  win.webContents.on('notifications:open', peer => { opened = peer; });
  sync({ [a]: 1 }, 'preview');
  assert.equal(win.count, 1);
  assert.equal(win.badge, undefined);
  arrive(a, pairing);
  assert.equal(toasts[0].options.hasReply, undefined);
  toasts[0].emit('click');
  assert.equal(opened, a);
  assert.equal(win.focused, true);
  sync(null);
  assert.equal(win.count, 0);
  assert.equal(win.emit('close', { preventDefault: () => assert.fail('Close must not hide Pepper') }), false);
});

test('toast photos use only a received still, stop when superseded and never hold up a slow alert', async t => {
  const { notificationPhoto } = await import('../src/notifications.ts');
  const still = { status: 'received', image: { width: 800, height: 1200 } };
  const uri = 'data:image/jpeg;base64,/9j/2Q==';
  const previous = global.Image;
  t.after(() => { if (previous) global.Image = previous; else delete global.Image; });
  let decoded = 0;
  global.Image = class {
    naturalWidth = 800;
    naturalHeight = 1200;
    async decode() { decoded++; }
  };
  const active = () => true;
  let reads = 0;
  const read = async () => { reads++; return uri; };
  for (const image of [{ kind: 'video' }, { kind: 'gif' }, { motionSize: 32 }, { size: 400000 }, { height: 1800 }]) {
    assert.equal(await notificationPhoto({ ...still, image: { ...still.image, ...image } }, read, active), undefined);
  }
  assert.equal(await notificationPhoto({ ...still, notificationPreview: true }, read, active), undefined);
  assert.equal(await notificationPhoto(still, read, () => false), undefined);
  assert.equal(reads, 0);
  assert.equal(await notificationPhoto(still, async () => 'https://example.com/photo.jpg', active), undefined);
  let live = true;
  const replaced = notificationPhoto(still, read, () => live);
  live = false;
  assert.equal(await replaced, undefined);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const waiting = notificationPhoto(still, () => new Promise(resolve => { finish = resolve; }), active);
  t.mock.timers.tick(1000);
  assert.equal(await waiting, undefined);
  finish(uri);
  await Promise.resolve();
  assert.equal(decoded, 0);
  assert.equal((await notificationPhoto(still, read, active)).src, uri);
  assert.equal(decoded, 1);
});

test('Windows alerts require an explicit choice for this account, including after restart', async () => {
  const { notificationChoice, notificationPolicy, restoreNotificationChoice } = await import('../src/notificationChoice.ts');
  const key = 'pepper.windows.notifications';
  const values = new Map();
  const store = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  function restart(restored, account = a) {
    restoreNotificationChoice(restored, store);
    const choice = notificationChoice(account, store);
    const { mode, offer } = notificationPolicy(choice.read());
    const { sync, arrive, toasts } = session();
    sync({ [b]: 1 }, mode);
    arrive(b, pairing);
    return { offer, alerts: toasts.map(t => t.options.body) };
  }
  const undecided = { offer: true, alerts: [] };
  assert.deepEqual(restart(), undecided);
  assert.deepEqual(restart(a), undecided);
  for (const [answer, alerts] of [['later', []], ['preview', ['Private']], ['generic', ['New message']], ['off', []]]) {
    notificationChoice(a, store).save(answer);
    assert.deepEqual(restart(a), { offer: false, alerts });
    assert.deepEqual(restart(b, b), undecided);
    if (answer === 'later') continue;
    values.clear();
    values.set(key, answer);
    assert.deepEqual(restart(a), { offer: false, alerts });
    assert.deepEqual(restart(b, b), undecided);
  }
  values.clear();
  values.set(key, 'preview');
  assert.deepEqual(restart(), undecided);
  assert.deepEqual(restart(a), undecided);
  notificationChoice(a, store).save('preview');
  store.setItem = () => { throw new Error('Storage full'); };
  notificationChoice(a, store).save('generic');
  assert.deepEqual(restart(a), undecided);
});

test('location toasts keep the sender and hide the fix', async () => {
  const { notificationContent } = await import('../../shared/incoming.ts');
  const sender = { id: a, name: 'Alice' };
  const body = '📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000';
  const book = { contacts: [sender], messages: [{ sender: a, status: 'received', body }] };
  assert.deepEqual(notificationContent(book, a), { sender, title: 'Alice', body: 'Location' });
});

test('reaction sync skips startup history, self, duplicates and older entries exposed by removal', async () => {
  const { reconcileReactions } = await import('../src/notifications.ts');
  const group = 'group:' + b + ':' + crypto.randomUUID();
  const first = { entry: 10, peer: a, sender: a, emoji: '❤️' };
  const initial = reconcileReactions(null, [first], b);
  assert.deepEqual(initial.arrivals, []);
  const changed = { ...first, entry: 11, emoji: '👋' };
  const other = { ...first, entry: 12, peer: group };
  const latest = { ...changed, entry: 13 };
  const active = [changed, other, latest, { ...other, entry: 14, sender: b }];
  const next = reconcileReactions(initial, active, b);
  assert.deepEqual(next.reactions, { [a]: 13, [group]: 12 });
  assert.deepEqual(next.arrivals, [latest, other]);
  const reconnect = reconcileReactions(next, undefined, b);
  assert.deepEqual(reconnect.reactions, next.reactions);
  assert.deepEqual(reconcileReactions(reconnect, active, b).arrivals, []);
  assert.deepEqual(reconcileReactions(next, [first, other], b).arrivals, []);
  assert.deepEqual(reconcileReactions(reconcileReactions(null, [], b), [first], b).arrivals, [first]);
});

test('reaction toasts clear independently, protect previews and never contribute to unread counts', () => {
  const { win, sync, arrive, toasts } = session();
  const counts = { [a]: 1 };
  sync(counts, 'preview', [], { [a]: 10 });
  arrive(a);
  arrive(a, pairing, 10);
  for (const toast of toasts) toast.emit('show');
  assert.equal(toasts.length, 2);
  assert.match(win.badge, /1 unread/);
  sync(counts, 'preview', [], { [a]: 11 });
  assert.equal(toasts[1].closed, true);
  assert.ok(!toasts[0].closed);
  arrive(a, pairing, 10); // A stale portrait finished after the emoji changed.
  assert.equal(toasts.length, 2);
  arrive(a, pairing, 11);
  toasts[2].emit('show');
  sync({}, 'preview', [], { [a]: 11 });
  assert.equal(toasts[0].closed, true);
  assert.ok(!toasts[2].closed);
  assert.equal(win.badge, null);
  sync({}, 'preview', [], {});
  assert.equal(toasts[2].closed, true);
  sync({}, 'off', [], { [a]: 12 });
  arrive(a, pairing, 12);
  assert.equal(toasts.length, 3);
  sync({}, 'generic', [], { [a]: 13 });
  arrive(a, pairing, 13);
  assert.equal(toasts[3].options.body, 'New message');
  assert.ok(!toasts[3].options.icon && !toasts[3].options.hasReply);
  let opened;
  win.webContents.once('notifications:open', peer => { opened = peer; });
  toasts[3].emit('click');
  assert.equal(opened, a);
  sync({}, 'preview', [], { [b]: 14 });
  arrive(b, pairing, 14);
  assert.equal(toasts.length, 4);
});

test('live request alerts baseline silently and retire without creating messages or reply routes', async () => {
  const { reconcileRequests } = await import('../../shared/incoming.ts');
  const { win, toasts, sync, requests } = session();
  const group = 'group:' + b + ':' + crypto.randomUUID();
  const invite = { id: group, name: 'Book club', inviter: { id: b, name: 'Jess' } };
  const contact = { id: a, name: 'Ari', viaGroupName: 'Book club' };
  let previous;
  const update = (incoming, groups, preference = 'preview') => {
    const result = reconcileRequests(previous, preference, incoming, groups);
    if (!result) return;
    previous = result.next;
    requests({ active: [...previous.ids], preference, session: pairing, arrivals: result.arrivals });
    return result.arrivals;
  };
  sync({}, 'preview');
  update([contact], []);
  update([], []);
  assert.equal(toasts.length, 0);
  update([contact], [invite]);
  update([{ ...contact, name: 'Ariel' }], [invite]);
  assert.equal(toasts.length, 2);
  assert.equal(win.badge, null);
  assert.deepEqual(toasts.map(t => [t.options.title, t.options.body, !!t.options.hasReply]), [
    ['Ari', 'Sent you a contact request', false],
    ['Jess', 'Invited you to Book club', false],
  ]);
  const opened = [];
  win.webContents.on('notifications:open', destination => opened.push(destination));
  toasts[0].emit('show');
  update([], [invite]);
  assert.equal(toasts[0].closed, true);
  toasts[0].emit('click');
  toasts[1].emit('click');
  assert.deepEqual(opened, [{ requestSession: pairing }]);
  update([contact], [invite]);
  assert.equal(toasts.length, 2); // Focused.
  win.hide();
  sync({}, 'generic');
  update([], [], 'generic');
  assert.deepEqual(update([contact], [], 'generic'), [{ id: a }]);
  assert.equal(toasts.at(-1).options.body, 'New request or invitation');
  sync(null);
  toasts.at(-1).emit('click');
  assert.equal(opened.length, 1);
  sync({}, 'off');
  update([], [], 'off');
  update([contact], [invite], 'off');
  assert.equal(toasts.length, 3);
});

test('tray replies target the originating direct or group chat once without opening the window', () => {
  const { win, sync, arrive, toasts, result, activate } = session();
  const group = 'group:' + a + ':7d777db2-a2c8-4db9-815e-12345a180bce';
  const responses = [];
  win.webContents.on('notifications:reply', response => responses.push(response));
  sync({ [a]: 1, [group]: 1 }, 'preview');
  for (const peer of [group, a]) {
    arrive(peer, pairing);
    const toast = toasts.at(-1);
    assert.ok(toast.options.hasReply);
    toast.emit('show');
    toast.emit('close', { reason: 'timedOut' });
    activate({ type: 'reply', arguments: 'type=reply&tag=' + toast.id, reply: 'Hi 👋' });
    toast.emit('reply', { reply: 'Hi 👋' });
    toast.emit('reply', { reply: 'duplicate' });
    toast.emit('click');
    assert.equal(toast.closed, true);
    assert.deepEqual(responses.at(-1), { id: toast.options.id, session: pairing, peer, text: 'Hi 👋' });
    result(toast.options.id, true);
  }
  assert.equal(responses.length, 2);
  assert.equal(toasts.length, 2);
  assert.ok(!win.visible);
  assert.match(win.badge, /2 unread/);
});

test('orphaned Windows activation warns after restart without routing by untrusted arguments', () => {
  const { win, toasts, activate } = session();
  win.webContents.on('notifications:reply', () => assert.fail('No live notification'));
  activate({ type: 'reply', arguments: 'type=reply&tag=orphan&peer=' + a, reply: 'Do not send' });
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].options.body, /check the chat/i);
  assert.ok(!win.visible);
});

test('stale and generic alerts cannot send replies. A failed save shows a private warning', () => {
  const { win, sync, arrive, toasts, result } = session();
  const responses = [];
  win.webContents.on('notifications:reply', response => responses.push(response));
  const unread = { [a]: 1 };
  sync(unread, 'preview');
  arrive(a, pairing);
  sync(unread, 'generic');
  arrive(a, pairing);
  assert.ok(!toasts[1].options.hasReply);
  sync(null);
  sync(unread, 'preview');
  arrive(a, pairing);
  for (const toast of toasts) toast.emit('reply', { reply: 'Private response' });
  assert.equal(responses.length, 1);
  assert.equal(responses[0].id, toasts[2].options.id);
  result(responses[0].id, false);
  assert.equal(toasts.length, 4);
  assert.match(toasts[3].options.body, /check the chat/i);
  assert.doesNotMatch(toasts[3].options.body, /Private response/);
  assert.ok(!toasts[3].options.hasReply);
});

test('closing a dialog resumes reads and quick scrolling records only exposed bubbles', async t => {
  const { trackReads } = await import('../src/trackReads.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let covered = true, offset = 0;
  const doc = Object.assign(new EventTarget(), { hasFocus: () => true, querySelector: () => covered });
  const rows = Array.from({ length: 50 }, (_, i) => ({
    dataset: { incoming: String(i) },
    getBoundingClientRect() {
      const top = 30 + i * 40 - offset;
      return { top, height: 40, bottom: top + 40 };
    },
  }));
  const list = Object.assign(new EventTarget(), {
    ownerDocument: doc, querySelectorAll: () => rows, getBoundingClientRect: () => ({ top: 0 }),
  });
  const seen = [];
  const tracker = trackReads(list, { getBoundingClientRect: () => ({ top: 120 }) }, ids => seen.push(...ids));
  t.mock.timers.tick(500);
  assert.deepEqual(seen, []);
  covered = false;
  doc.dispatchEvent(new Event('close'));
  t.mock.timers.tick(500);
  assert.deepEqual(seen, ['1']);
  for (const row of [15, 30, 48]) {
    offset = row * 40;
    list.dispatchEvent(new Event('scroll'));
  }
  tracker.dispose();
  assert.deepEqual(seen, ['1', '16', '31', '49']);
});

test('a new report alert replaces the toast even with unchanged counts and a later human reply', async () => {
  const { reconcile, notificationContent } = await import('../../shared/incoming.ts');
  const group = 'group:' + b + ':' + crypto.randomUUID();
  const report = { sender: a, recipient: group, id: 'one', status: 'received', body: 'Sale', alertEntry: 6, createdAt: 1 };
  const messages = [{ ...report, sender: b, id: 'two', body: 'Reply', createdAt: 2, alertEntry: undefined }];
  const counts = { [group]: 1 };
  const before = { ...reconcile(null, counts, messages), counts, unreadRevision: 5 };
  const next = reconcile(before, counts, messages, [report]);
  assert.deepEqual(next.arrivals, [group]);
  assert.deepEqual(next.replaced, [group]);
  const book = { contacts: [{ id: group, name: 'Sales', group: { members: [{ id: a, name: 'FV Bot' }] } }], messages };
  const content = notificationContent(book, group, undefined, undefined, next.reports.get(group));
  assert.equal(content.title, 'FV Bot in Sales');
  assert.equal(content.body, 'Sale');
  assert.deepEqual(reconcile({ ...before, unreadRevision: 6 }, counts, messages, [report]).arrivals, []);
  assert.deepEqual(reconcile(null, counts, messages, [report]).arrivals, []);
});

test('a group and a direct chat with the same sender have independent alerts', async () => {
  const { reconcile } = await import('../src/notifications.ts');
  const { win, sync, arrive, toasts } = session();
  const group = 'group:' + b + ':' + crypto.randomUUID();
  const messages = [{ sender: a, id: 'one', recipient: b, status: 'received' }];
  const counts = { [a]: 1 };
  const before = { ...reconcile(null, counts, messages), counts };
  messages.push({ sender: a, id: 'two', recipient: group, status: 'received' });
  const both = { ...counts, [group]: 1 };
  const { arrivals, replaced } = reconcile(before, both, messages);
  assert.deepEqual(arrivals, [group]);
  sync(both, 'preview', replaced);
  arrive(a);
  arrive(group);
  for (const toast of toasts) toast.emit('show');
  sync({ [group]: 1 }, 'preview');
  assert.equal(toasts[0].closed, true);
  assert.ok(!toasts[1].closed);
  let opened;
  win.webContents.once('notifications:open', peer => { opened = peer; });
  toasts[1].emit('click');
  assert.equal(opened, group);
});

test('an arrival replaces the old alert even when reads offset or exceed it', async () => {
  const { reconcile } = await import('../src/notifications.ts');
  const { sync, arrive, toasts } = session();
  const messages = [{ sender: a, id: 'first', status: 'received', createdAt: 1 }];
  const counts = { [a]: 1 };
  const initial = reconcile(null, counts, messages);
  assert.deepEqual(initial.arrivals, []);
  sync(counts, 'preview');
  arrive(a);
  toasts[0].emit('show');
  const before = { ...initial, counts };
  // Inbox summaries retain the latest incoming row even when a newer
  // outgoing message occupies the sidebar and the transcript is paged away.
  messages.splice(0, 1, { sender: a, id: 'next', status: 'received', createdAt: 2 },
    { sender: b, recipient: a, id: 'reply', status: 'sent' });
  const next = reconcile(before, counts, messages);
  assert.deepEqual(next.arrivals, [a]);
  assert.deepEqual(reconcile({ ...before, counts: { [a]: 3 } }, counts, messages).arrivals, [a]);
  sync(counts, 'preview', next.replaced);
  arrive(a);
  assert.ok(toasts[0].closed);
  assert.equal(toasts.length, 2);
  assert.deepEqual(reconcile({ ...next, counts }, counts, messages).arrivals, []);
});

test('a paired read during foreground grace retires only the message actually read', async t => {
  const { reconcile } = await import('../src/notifications.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const messages = [{ sender: a, id: 'second', status: 'received', createdAt: 2 }];
  const counts = { [a]: 2 };
  const before = { ...reconcile(null, counts, messages), counts, unreadIds: { [a]: ['second', 'first'] } };
  for (const platform of ['win32', 'linux']) {
    for (const remaining of [['second'], ['first'], undefined]) {
      const { win, sync, arrive, toasts } = session(platform);
      win.show();
      win.focus();
      sync(counts, 'preview');
      arrive(a, pairing, undefined, 2);
      t.mock.timers.tick(400);
      const one = { [a]: 1 };
      const next = reconcile(before, one, messages, undefined, remaining && { [a]: remaining });
      assert.deepEqual(next.arrivals, []);
      sync(one, 'preview', next.replaced, {}, next.retained);
      t.mock.timers.tick(400);
      assert.equal(toasts.length, remaining?.[0] === 'second' ? 1 : 0, platform);
      if (toasts.length) {
        toasts[0].emit('show');
        sync({}, 'preview');
        assert.ok(toasts[0].closed);
      }
    }
  }
});

test('new unread identity wins over transcript time after a read and reconnect', async () => {
  const { reconcile } = await import('../src/notifications.ts');
  const messages = [{ sender: a, id: 'later-time', status: 'received', createdAt: 100 }];
  const counts = { [a]: 1 };
  const before = { ...reconcile(null, counts, messages), counts, unreadIds: { [a]: ['later-time'] } };
  // Another device read the first message. A delayed arrival sorts below
  // it, so the chat summary still contains the previously read message.
  const unreadIds = { [a]: ['delayed'] };
  const next = reconcile(before, counts, messages, undefined, unreadIds);
  assert.deepEqual(next.arrivals, [a]);
  assert.deepEqual(next.replaced, [a]);
  assert.deepEqual(reconcile({ ...next, counts, unreadIds }, counts, messages, undefined, unreadIds).arrivals, []);
});

test('deleting the latest message retires its toast without renotifying for older history', async () => {
  const { reconcile } = await import('../src/notifications.ts');
  const { sync, arrive, toasts } = session();
  const counts = { [a]: 1 };
  const older = { sender: a, id: 'older', status: 'received', createdAt: 1 };
  const newest = { ...older, id: 'newest', createdAt: 2 };
  const before = { ...reconcile(null, counts, [older, newest]), counts };
  sync(counts, 'preview');
  arrive(a);
  toasts[0].emit('show');
  const next = reconcile(before, counts, [older]);
  assert.deepEqual(next.arrivals, []);
  sync(counts, 'preview', next.replaced);
  assert.equal(toasts[0].closed, true);
});

test('remote reads clear expired banners by chat and logout removes remaining alerts and badge', () => {
  const { win, toasts, sync, arrive } = session();
  sync({ [a]: 1, [b]: 1 }, 'preview');
  arrive(a);
  arrive(b);
  toasts[0].emit('show');
  assert.equal(toasts[0].options.body, 'Private');
  toasts[0].emit('close', { reason: 'timedOut' });
  sync({ [b]: 1 }, 'preview');
  assert.equal(toasts[0].closed, true);
  assert.ok(!toasts[1].closed);
  assert.match(win.badge, /1 unread/);
  sync(null);
  assert.ok(!toasts[1].closed);
  toasts[1].emit('show');
  assert.equal(toasts[1].closed, true);
  assert.equal(win.badge, null);
  arrive(b);
  assert.equal(toasts.length, 2);
});

if (process.platform === 'win32') test('offline playback of Windows alert assets', () => {
  require('node:child_process').execFileSync(process.execPath, [require.resolve('../scripts/alert-playback.cjs')], {
    stdio: 'inherit', timeout: 45000,
  });
});

test('Linux hands background calls to the desktop at normal priority and suppresses duplicate sound', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, sync, arrive, toasts, incoming } = session('linux');
  const { callTones } = require('../electron/voice-tones.cjs');
  const tones = callTones('helper', () => assert.fail('Desktop owns the alert'), () => true, incoming);
  sync({ [a]: 1 }, 'generic');
  win.show();
  win.focus();
  arrive(a);
  t.mock.timers.tick(800);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].options.urgency, 'normal');
  assert.equal(toasts[0].options.silent, false);
  win.minimized = true;
  for (const mode of ['video', 'voice']) {
    const id = crypto.randomUUID();
    tones.snapshot({active: { id, direction: 'incoming', mode, state: 'ringing', expiresAt: Date.now() + 9000 }});
    const before = toasts.length;
    assert.ok(await tones.play(id, 'incoming'));
    assert.ok(await tones.play(id, 'incoming'));
    assert.equal(toasts.length, before + 1);
    const toast = toasts.at(-1);
    assert.equal(toast.options.body, 'Incoming ' + mode + ' call');
    assert.equal(toast.options.urgency, 'normal');
    assert.equal(toast.options.silent, false);
    assert.equal(toast.options.toastXml, undefined);
    toast.emit('show');
    tones.snapshot({active: null});
    assert.ok(toast.closed);
  }
});

test('Windows plays one OS alert for unread foreground messages after read grace and immediately while idle', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, sync, arrive, toasts } = session();
  win.show();
  win.focus();
  sync({ [a]: 1, [b]: 1 }, 'preview');
  arrive(a);
  arrive(b);
  arrive(b);
  t.mock.timers.tick(500);
  sync({ [b]: 1 }, 'preview');
  assert.equal(toasts.length, 0);
  t.mock.timers.tick(300);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].options.silent, false);
  assert.equal(toasts[0].options.toastXml, undefined);
  win.idle = true;
  sync({ [a]: 1, [b]: 1 }, 'preview');
  arrive(a);
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1].options.silent, false);
  win.muted = true;
  sync({ [a]: 1 }, 'preview', [a]);
  arrive(a);
  assert.equal(toasts[2].options.silent, true);
});

test('Windows tray call transfers its ring once and retires on answer, expiry or opt-out', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, sync, toasts, incoming } = session();
  const { createVoice } = require('../electron/voice.cjs');
  const { PassThrough } = require('node:stream');
  const id = '371be1e8-0f95-4cbf-b6bc-c9ba3c4af81a';
  const workers = [];
  const controller = createVoice('helper', () => false, () => win.focused, () => {}, (_, args) => {
    assert.deepEqual(args, ['--voice-tone', 'incoming']);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.killed = true; },
    });
    workers.push(child);
    queueMicrotask(() => child.stdout.write('playing'));
    return child;
  }, { audible: () => !win.muted, incoming });
  const invite = { id, peer: a, state: 'ringing', direction: 'incoming', expiresAt: Date.now() + 10000 };
  const update = active => controller.accountReply(b, { action: 'sync' },
    JSON.stringify({ status: 200, body: { version: 1, active } }));
  const ring = () => controller.call('tone', id, 'incoming');
  sync({}, 'preview');
  assert.equal(await ring(), false);
  win.show();
  win.focus();
  update(invite);
  assert.ok(await ring());
  assert.equal(workers.length, 1);
  assert.equal(toasts.length, 0);
  win.focused = false;
  controller.background();
  assert.equal(toasts.length, 1);
  win.emit('close', { preventDefault() {} });
  controller.tray();
  assert.ok(workers[0].killed);
  assert.ok(await ring());
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].options.toastXml, /Incoming voice call/);
  assert.match(toasts[0].options.toastXml, /ms-winsoundevent:Notification.Looping.Call" loop="true"/);
  assert.ok(!JSON.stringify(toasts[0].options).includes(id));
  update(null);
  toasts[0].emit('show');
  assert.ok(toasts[0].closed);
  toasts[0].emit('click');
  assert.ok(!win.visible);

  win.minimized = true;
  update({ ...invite, mode: 'video' });
  await ring();
  await ring();
  assert.equal(toasts.length, 2);
  assert.match(toasts[1].options.toastXml, /Incoming video call/);
  toasts[1].emit('show');
  toasts[1].emit('click');
  assert.ok(win.visible && win.focused && !win.minimized);
  assert.ok(toasts[1].closed);
  assert.equal(workers.length, 1);
  update(null);
  win.idle = true;
  win.muted = true;
  update(invite);
  await ring();
  assert.match(toasts[2].options.toastXml, /audio silent="true"/);
  toasts[2].emit('show');
  t.mock.timers.tick(10001);
  assert.ok(toasts[2].closed);
  win.muted = false;
  update({ ...invite, expiresAt: Date.now() + 20000 });
  await ring();
  toasts[3].emit('show');
  sync({}, 'off');
  assert.ok(toasts[3].closed);
  assert.equal(await ring(), false);
  assert.equal(toasts.length, 4);
  assert.equal(workers.length, 1);
});

test('background alerts honor privacy even if a preview finishes after preferences change', () => {
  const { win, toasts, sync, arrive } = session();
  win.show();
  win.focus();
  const counts = { [a]: 1, [b]: 1 };
  sync(counts, 'preview');
  arrive(a);
  assert.equal(toasts.length, 0);
  win.emit('close', { preventDefault() {} });
  assert.equal(win.visible, false);
  sync(counts, 'generic');
  arrive(a);
  toasts[0].emit('show');
  assert.equal(toasts[0].options.title, 'Pepper');
  assert.equal(toasts[0].options.body, 'New message');
  assert.ok(!toasts[0].options.icon);
  sync(counts, 'off');
  arrive(b);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].closed, true);
  assert.match(win.badge, /2 unread/);
  sync(counts, 'preview');
  arrive(b);
  let opened;
  win.webContents.once('notifications:open', peer => { opened = peer; });
  toasts[1].emit('click');
  assert.equal(opened, b);
  assert.equal(win.visible, true);
});

test('one delayed group tab alert per edit, including unprivileged members and silent baselines', async () => {
  const { authorizedUpdate, reconcileUpdates, resolveUpdate } = await import('../../shared/botAlerts.ts');
  const peer = 'group:room';
  for (const grant of [undefined, 'creator-grant']) {
    const tab = { id: 'local', viewId: 'list', botId: b, botName: 'Shop', surface: 'tab', revision: 7,
      approved: true, private: false, alerts: true, cursor: 8, seenCursor: 3, notify: false, unread: false,
      title: '  Market\u202eOne\n', fallback: 'Private items', groupAppRevision: grant };
    const page = { tabs: [tab], messages: [] };
    const chat = { contacts: [{ id: peer }], botUI: { forPeer: () => page } };
    let state;
    const deliver = (send, preference = 'preview') => {
      tab.notify = tab.unread = send;
      const { next, arrivals } = reconcileUpdates(chat, preference, state, () => 'handle');
      state = next;
      return arrivals;
    };
    assert.deepEqual(deliver(false), []);
    assert.deepEqual(deliver(false), []);
    assert.deepEqual(deliver(true), [{ id: 'handle', title: 'Shop', body: 'Market One updated' }]);
    assert.deepEqual(deliver(true), []);
    const target = resolveUpdate(chat, state, 'handle');
    const valid = extra => authorizedUpdate({ ok: true, views: [{ ...tab, ...extra }] }, target.view, target.notice);
    assert.equal(valid({}), true);
    for (const stale of [{ revision: 8 }, { cursor: 9 }, { seenCursor: 8 }, { notify: false },
      { groupAppRevision: 'other' }, { approved: false }, { botId: a }, { private: true }]) {
      assert.equal(valid(stale), false);
    }
    assert.deepEqual(deliver(false), []);
    assert.deepEqual(deliver(true), []);
    tab.revision++;
    tab.cursor++;
    assert.deepEqual(deliver(false), []);
    tab.title = '🛒'.repeat(65);
    assert.equal(deliver(true)[0].body, 'New update');
    state = undefined;
    assert.deepEqual(deliver(true), []);
    assert.deepEqual(deliver(false), []);
    assert.deepEqual(deliver(true), []);
    tab.revision++;
    tab.cursor++;
    assert.deepEqual(deliver(false, 'generic'), []);
    assert.deepEqual(deliver(true, 'generic'), [{ id: 'handle' }]);
  }
});

test('quiet delivery respects reads, mute, opt-out, app-only, changed cursors and stale snapshots', async () => {
  const { reconcileUpdates } = await import('../../shared/botAlerts.ts');
  const peer = 'group:room';
  for (const suppression of ['seen', 'mute', 'opt-out', 'off', 'denied', 'hidden', 'cursor', 'stale', 'private']) {
    const tab = { id: 'local', viewId: 'list', botId: b, botName: 'Shop', surface: 'tab', revision: 7,
      approved: true, private: false, alerts: true, cursor: 8, seenCursor: 3, notify: false, unread: false, title: 'Market' };
    const page = { tabs: [tab], messages: [] };
    const chat = { contacts: [{ id: peer }], botUI: { forPeer: () => page } };
    let state;
    const silent = (preference = 'preview') => {
      const { next, arrivals } = reconcileUpdates(chat, preference, state, () => 'handle');
      state = next;
      assert.deepEqual(arrivals, [], suppression);
    };
    silent();
    if (suppression === 'seen') tab.seenCursor = tab.cursor;
    if (suppression === 'mute') chat.mutedUntil = { [peer]: -1 };
    if (suppression === 'opt-out') tab.alerts = false;
    if (suppression === 'denied') tab.approved = false;
    if (suppression === 'hidden') page.tabs.push({ id: 'other', appOnly: true, revision: 1 });
    if (suppression === 'cursor') tab.cursor++;
    if (suppression === 'stale') tab.revision--;
    if (suppression === 'private') tab.private = true;
    tab.notify = tab.unread = true;
    silent(suppression === 'off' ? 'off' : 'preview');
    delete chat.mutedUntil;
    page.tabs = [tab];
    Object.assign(tab, { approved: true, private: false, alerts: true, revision: 7, cursor: 8 });
    silent();
  }
});
