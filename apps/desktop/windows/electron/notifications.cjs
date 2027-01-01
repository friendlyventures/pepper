'use strict';
const { randomBytes } = require('node:crypto');
const { isTrusted, appIcon } = require('./shell.cjs');

const validPeer = id => typeof id === 'string' &&
  /^(?:[a-f0-9]{64}|group:[a-f0-9]{64}:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(id);
const validCount = n => Number.isInteger(n) && n > 0 && n <= 0x7fffffff;
const validEntry = n => Number.isSafeInteger(n) && n > 0;
const validBitmap = (pixels, size) => pixels instanceof Uint8Array && pixels.byteLength === size * size * 4;

function install(win, { checkForUpdates } = {}, electron = require('electron'), platform = process.platform) {
  const linux = platform === 'linux';
  const { app, ipcMain, Tray, Menu, Notification, nativeImage } = electron;
  const smoke = process.argv.includes('--smoke-test');
  const icon = appIcon(app);
  const tray = smoke ? null : new Tray(icon);
  let quitting = false;
  let mode = 'off';
  let cancelRing;
  const foreground = () => win.isVisible() && win.isFocused() && !win.isMinimized();
  const attending = () => foreground() && (!electron.powerMonitor ||
    electron.powerMonitor.getSystemIdleState(30) === 'active');
  let unread = new Map();
  let appOnly = new Set();
  let mutedPeers = new Set();
  let reactions = new Map();
  const messages = new Map();
  const reactionToasts = new Map();
  const requestToasts = new Map();
  const updates = new Map();
  let updateSession;
  let requestSession;
  const displayed = new WeakSet();
  const replies = new Map();

  function open() {
    if (quitting || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function clear(alerts, peer) {
    const toast = alerts.get(peer);
    alerts.delete(peer);
    if (displayed.has(toast)) toast.close();
  }

  function reset() {
    mode = 'off';
    cancelRing?.();
    unread.clear();
    appOnly.clear();
    mutedPeers.clear();
    reactions.clear();
    requestSession = undefined;
    updateSession = undefined;
    for (const alerts of [messages, reactionToasts, requestToasts, updates]) {
      for (const peer of alerts.keys()) clear(alerts, peer);
    }
    if (!quitting && tray && !win.isDestroyed()) {
      tray.setToolTip('Pepper');
      tray.setImage(icon);
      if (linux) app.setBadgeCount(0);
      else win.setOverlayIcon(null, '');
    }
  }

  if (tray) {
    tray.setToolTip('Pepper');
    tray.on('click', open);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Pepper', click: open },
      ...(!linux && checkForUpdates ? [{ label: 'Check for updates', click() { open(); checkForUpdates(); } }] : []),
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]));
    // A Linux desktop may never display a tray. Let Close actually quit
    // there and keep receiving notifications while minimized.
    if (!linux) win.on('close', event => {
      if (quitting) return;
      event.preventDefault();
      win.hide();
    });
    app.once(linux ? 'will-quit' : 'before-quit', () => {
      quitting = true;
      reset();
      tray.destroy();
    });
    win.webContents.on('render-process-gone', reset);
    win.webContents.on('did-start-loading', reset);
  }

  function handle(channel, action) {
    ipcMain.handle(channel, (event, value) => {
      if (!isTrusted(event, win)) throw new Error('Untrusted request');
      if (!smoke && !quitting) return action(value);
    });
  }

  function warnReply() {
    const warning = new Notification({ title: 'Pepper', body: 'Couldn’t confirm your reply. Check the chat before sending again.' });
    warning.once('click', open);
    warning.show();
  }
  // Normally quitting removes every toast. After a crash, Windows can
  // activate an orphan with no trusted session. Never route by launch args.
  if (!linux && tray && Notification.handleActivation) {
    Notification.handleActivation(details => {
      if (details.type !== 'reply' || quitting) return;
      const tag = new URLSearchParams(details.arguments).get('tag');
      if (!replies.has(tag) && ![...messages.values(), ...reactionToasts.values()].some(toast => toast.id === tag)) warnReply();
    });
  }

  // Only the outbox can confirm that a reply was saved. Retain no reply
  // text here while waiting, and don't expose it again on the lock screen.
  function finishReply({ id, queued }) {
    const timeout = replies.get(id);
    if (!timeout) return;
    clearTimeout(timeout);
    replies.delete(id);
    if (queued !== true && !quitting) warnReply();
  }
  handle('notifications:reply-result', finishReply);

  // Accept fixed-size, already decoded bitmaps only. No renderer-supplied
  // paths, toast XML, URLs or image codecs enter the privileged process.
  const bitmap = (pixels, size) => nativeImage.createFromBitmap(Buffer.from(pixels), { width: size, height: size });
  handle('notifications:sync', snapshot => {
    if (snapshot === null) return reset();
    const { counts, preference, badge, replaced = [], retained = [], reactions: entries = {} } = snapshot;
    if (!['off', 'preview', 'generic'].includes(preference) ||
        !entries || typeof entries !== 'object' || Array.isArray(entries) ||
        !counts || typeof counts !== 'object' || Array.isArray(counts)) throw new Error('Invalid inbox');
    const nextReactions = new Map(Object.entries(entries));
    if (nextReactions.size > 16) throw new Error('Too many reaction alerts');
    for (const [peer, entry] of nextReactions) {
      if (!validPeer(peer) || !validEntry(entry)) throw new Error('Invalid reaction alert');
    }
    const { appOnly: apps = [], mutedApps: silent = [] } = snapshot;
    if (!Array.isArray(apps) || !apps.every(validPeer) || !Array.isArray(silent)) throw new Error('Invalid apps');
    const hidden = new Set(apps);
    if (!silent.every(peer => hidden.has(peer))) throw new Error('Invalid muted apps');
    const { mutedPeers: conversations = [] } = snapshot;
    if (!Array.isArray(conversations) || !conversations.every(validPeer)) throw new Error('Invalid conversation mutes');
    const muted = new Set([...silent, ...conversations]);
    const retire = peer => hidden.has(peer) !== appOnly.has(peer) || muted.has(peer);
    const next = new Map(Object.entries(counts));
    if (!Array.isArray(replaced) || replaced.length > next.size ||
        !replaced.every(peer => next.has(peer))) throw new Error('Invalid replacements');
    const changed = new Set(replaced);
    if (!Array.isArray(retained) || retained.length > next.size ||
        !retained.every(peer => next.get(peer) < unread.get(peer))) throw new Error('Invalid retained alerts');
    const kept = new Set(retained);
    let total = 0;
    for (const [peer, count] of next) {
      if (!validPeer(peer) || !validCount(count)) throw new Error('Invalid unread count');
      if (!hidden.has(peer) && !muted.has(peer)) total += count;
    }
    if (total && (!validCount(total) || !validBitmap(badge, 32))) throw new Error('Invalid badge');
    for (const peer of messages.keys()) {
      if (retire(peer) || preference !== mode || changed.has(peer) ||
          (next.get(peer) !== unread.get(peer) && !kept.has(peer))) clear(messages, peer);
    }
    for (const peer of reactionToasts.keys()) {
      if (retire(peer) || preference !== mode || nextReactions.get(peer) !== reactions.get(peer)) clear(reactionToasts, peer);
    }
    if (preference !== mode) {
      clearRequests();
      clearUpdates();
    }
    mode = preference;
    if (mode === 'off') cancelRing?.();
    unread = next;
    appOnly = hidden;
    mutedPeers = muted;
    reactions = nextReactions;
    const overlay = total ? bitmap(badge, 32) : null;
    const text = total ? 'Pepper · ' + total + ' unread' : 'Pepper';
    tray.setToolTip(text);
    tray.setImage(overlay ?? icon);
    if (linux) app.setBadgeCount(total);
    else win.setOverlayIcon(overlay, text);
  });

  function clearRequests() {
    for (const peer of requestToasts.keys()) clear(requestToasts, peer);
    requestSession = undefined;
  }

  function clearUpdates() {
    for (const id of updates.keys()) clear(updates, id);
    updateSession = undefined;
  }

  // A private card must never inherit the group's reply action. Keep only
  // renderer-generated random handles, never peer IDs, controls or URLs.
  handle('notifications:updates', snapshot => {
    if (!snapshot) return clearUpdates();
    const { session, active, arrivals, preference } = snapshot;
    const handle = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
    if (!handle(session) || !Array.isArray(active) || active.length > 16 || !active.every(handle) ||
        !Array.isArray(arrivals) || arrivals.length > 16) throw new Error('Invalid bot updates');
    if (session !== updateSession || preference !== mode) clearUpdates();
    if (preference !== mode || mode === 'off') return;
    updateSession = session;
    for (const id of updates.keys()) if (!active.includes(id)) clear(updates, id);
    if (!Notification.isSupported()) return;
    for (const { id, title, body } of arrivals) {
      if (!active.includes(id) || updates.has(id)) continue;
      const options = { id: randomBytes(8).toString('hex'), title: 'Pepper', body: 'New update' };
      if (mode === 'preview' && typeof title === 'string' && title.length <= 128 &&
          typeof body === 'string' && body.length > 0 && body.length <= 256 &&
          !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(body)) {
        options.title = title;
        options.body = body;
      }
      present(updates, id, options, { updateSession: session, id });
    }
  });

  handle('notifications:requests', snapshot => {
    if (!snapshot) return clearRequests();
    const { active, arrivals, session, preference } = snapshot;
    if (typeof session !== 'string' || !/^[0-9a-f-]{36}$/.test(session) ||
        !Array.isArray(active) || !active.every(validPeer) ||
        !Array.isArray(arrivals) || arrivals.length > 16) throw new Error('Invalid requests');
    if (session !== requestSession || preference !== mode) clearRequests();
    if (preference !== mode || mode === 'off') return;
    requestSession = session;
    const pending = new Set(active);
    for (const peer of requestToasts.keys()) {
      if (!pending.has(peer)) clear(requestToasts, peer);
    }
    if (foreground() || !Notification.isSupported()) return;
    for (const { id, title, body } of arrivals) {
      if (!pending.has(id) || requestToasts.has(id)) continue;
      const options = { id: randomBytes(8).toString('hex'), title: 'Pepper', body: 'New request or invitation' };
      if (mode === 'preview' && typeof title === 'string' && title.length <= 128 &&
          typeof body === 'string' && body.length <= 240) {
        options.title = title;
        options.body = body;
      }
      present(requestToasts, id, options, { requestSession: session });
    }
  });

  handle('notifications:show', message => {
    const { peer, count, reaction, preview, replySession } = message;
    const isReaction = reaction !== undefined;
    if (!validPeer(peer) || (isReaction ? !validEntry(reaction) || count !== undefined : !validCount(count))) {
      throw new Error('Invalid notification');
    }
    const alerts = isReaction ? reactionToasts : messages;
    const active = isReaction ? reactions.get(peer) === reaction : unread.get(peer) === count;
    if (mode === 'off' || mutedPeers.has(peer) || !active || alerts.has(peer) ||
        (isReaction && foreground()) || !Notification.isSupported()) return;
    const options = { id: randomBytes(8).toString('hex'), title: 'Pepper', body: 'New message' };
    if (mode === 'preview' && preview) {
      if (typeof preview.title !== 'string' || preview.title.length > 128 ||
          typeof preview.body !== 'string' || preview.body.length > 240 ||
          !validBitmap(preview.icon, 96)) throw new Error('Invalid preview');
      options.title = preview.title;
      options.body = appOnly.has(peer) ? 'New update' : preview.body;
      options.icon = bitmap(preview.icon, 96);
      if (!linux && !appOnly.has(peer) && typeof replySession === 'string' && /^[0-9a-f-]{36}$/.test(replySession)) {
        options.hasReply = true;
        options.replyPlaceholder = 'Message';
      }
    }
    present(alerts, peer, options, peer, replySession);
  });

  function present(alerts, peer, options, destination, replySession) {
    // Keep the handle after the banner times out. Electron's Windows
    // close() removes its tagged entry from Action Center even then.
    if (alerts.size >= 16) clear(alerts, alerts.keys().next().value);
    // Let the desktop notification service own sound. Explicit normal
    // priority on Linux avoids treating messages as low-priority hints.
    options.silent = win.webContents.isAudioMuted();
    if (linux) options.urgency = 'normal';
    const toast = new Notification(options);
    alerts.set(peer, toast);
    // WinRT creates the toast asynchronously. A remote read can arrive
    // before Electron has a native handle to dismiss.
    toast.once('show', () => {
      if (alerts.get(peer) === toast) displayed.add(toast);
      else toast.close();
    });
    const forget = () => {
      if (alerts.get(peer) === toast) alerts.delete(peer);
    };
    toast.on('failed', forget);
    toast.on('close', event => {
      if (linux || event?.reason === 'userCanceled' || event?.reason === 'applicationHidden') forget();
    });
    if (options.hasReply) toast.once('reply', ({ reply }) => {
      if (alerts.get(peer) !== toast || win.isDestroyed() || quitting) return;
      clear(alerts, peer);
      if (typeof reply !== 'string' || !reply.trim()) return;
      const id = options.id;
      // The transport can wait up to 90 seconds behind media requests.
      replies.set(id, setTimeout(() => finishReply({ id }), 100_000).unref());
      win.webContents.send('notifications:reply', { id, session: replySession, peer, text: reply });
    });
    toast.on('click', () => {
      if (alerts.get(peer) !== toast || win.isDestroyed()) return;
      forget();
      open();
      win.webContents.send('notifications:open', destination);
    });
    // Like macOS, allow a visible chat to retire this exact alert before
    // showing it. Focus alone does not tell us whether a message was read.
    if ((alerts === messages || alerts === updates) && attending()) {
      setTimeout(() => {
        if (alerts.get(peer) === toast) toast.show();
      }, 800).unref();
    } else toast.show();
  }

  if (platform !== 'win32' && !linux) return;
  return function incoming({ group, video }, sound, cancel) {
    if (quitting || smoke || win.isDestroyed()) return;
    // Message preferences govern system alerts. A focused in-app call
    // remains available independently of message opt-in.
    if (attending()) return { system: false };
    // One owner per offer. In the foreground the live card has its own
    // Pepper cue. Elsewhere use a normal, policy-controlled system alert
    // with no priority or alarm override, no caller data and no answer action.
    if (mode === 'off' || !Notification.isSupported()) return;
    const dismiss = () => {
      if (cancelRing !== cancel) return;
      cancelRing = undefined;
      if (displayed.has(toast)) toast.close();
    };
    const body = group ? 'Incoming group call' : video ? 'Incoming video call' : 'Incoming voice call';
    const options = { id: randomBytes(8).toString('hex'), title: 'Pepper', body };
    if (linux) {
      options.urgency = 'normal';
      options.silent = !sound;
    } else {
      const audio = sound ? '<audio src="ms-winsoundevent:Notification.Looping.Call" loop="true"/>' : '<audio silent="true"/>';
      options.toastXml = '<toast duration="long"><visual><binding template="ToastGeneric"><text>Pepper</text><text>' +
        body + '</text></binding></visual>' + audio + '</toast>';
    }
    const toast = new Notification(options);
    toast.once('show', () => {
      if (cancelRing === cancel) displayed.add(toast);
      else toast.close();
    });
    toast.once('click', () => {
      if (cancelRing !== cancel) return;
      dismiss();
      open();
    });
    cancelRing = cancel;
    toast.show();
    return { system: true, dismiss };
  };
}

module.exports = { install };
