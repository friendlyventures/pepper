'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { app, desktopCapturer, Menu, WebContentsView } = require('electron');

const page = '<!doctype html><style>body{margin:0;overflow:hidden;background:black}' +
  'canvas{width:100vw;height:100vh;object-fit:contain;display:block}</style><canvas></canvas>';
const policy = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const limit = 512 * 1024;
const visible = win => !win.isDestroyed() && win.isVisible() && !win.isMinimized();
async function deadline(task, ms) {
  let handle;
  try {
    return await Promise.race([task, new Promise(resolve => { handle = setTimeout(resolve, ms); })]);
  } catch { return undefined; } finally { clearTimeout(handle); }
}

// Request both source kinds together so the Wayland delegated picker sees
// both. On X11 an enumeration (even of one item) is never a grant.
const wayland = () => process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY;
const canShare = () => wayland()
  ? !!process.env.WAYLAND_DISPLAY && app.commandLine.getSwitchValue('ozone-platform') !== 'x11'
  : !!process.env.DISPLAY;

// The portal and native menus can finish before window activation returns.
// Wait only for this grant, never force focus or revive a dismissed picker.
async function refocused(win, signal) {
  for (let n = 0; n <= 10 && !signal.aborted && visible(win); n++) {
    if (win.isFocused()) return true;
    if (n < 10) await new Promise(resolve => setTimeout(resolve, 25));
  }
  return false;
}

async function pick(win, current, signal) {
  if (!canShare()) return null;
  const list = await desktopCapturer.getSources({
    types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 },
  });
  if (!current() || !visible(win)) return null;
  // Reject XWayland enumeration. A delegated picker returns one window.
  // Electron doesn't expose a trustworthy "portal granted" marker, so
  // require explicit confirmation even for that single source.
  if (wayland() && (list.length !== 1 || !/^window:\d+:0$/.test(list[0].id))) return null;
  const eligible = list.filter(item => /^(screen|window):\d+:0$/.test(item.id));
  if (!eligible.length || !await refocused(win, signal) || !current()) return null;
  const selected = await new Promise(resolve => {
    const menu = Menu.buildFromTemplate([
      { label: 'Share with your caller', enabled: false },
      { type: 'separator' },
      ...eligible.map((item, i) => ({
        label: wayland() ? 'Share selected source' : (item.id.startsWith('screen:') ? 'Screen' : 'Window') + ' ' + (i + 1) + '  ' +
          item.name.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').replaceAll('&', '&&').slice(0, 90),
        click: () => resolve(item),
      })),
      { type: 'separator' }, { label: 'Cancel', click: () => resolve(null) },
    ]);
    const abort = () => { resolve(null); if (!win.isDestroyed()) menu.closePopup(win); };
    signal.addEventListener('abort', abort, { once: true });
    menu.popup({ window: win, callback: () => {
      signal.removeEventListener('abort', abort);
      setImmediate(() => resolve(null));
    } });
  });
  return selected && await refocused(win, signal) && current() ? selected : null;
}

// Camera access was confirmed by the caller. If more than one device is
// visible, choose before opening any of them. Only the index returns.
async function chooseCamera(win, task) {
  const names = await task.execute('cameraOptions()');
  const focused = () => !task.signal.aborted && visible(win) && win.isFocused();
  if (!focused() || !Array.isArray(names) || !names.length || names.length > 16 ||
      !names.every(name => typeof name === 'string' && name.length <= 96)) return false;
  const index = names.length === 1 ? 0 : await new Promise(resolve => {
    const menu = Menu.buildFromTemplate([
      { label: 'Use camera for this call', enabled: false },
      ...names.map((name, i) => ({
        label: (i + 1) + '. ' + (name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()
          .replaceAll('&', '&&') || 'Camera ' + (i + 1)),
        click: () => resolve(i),
      })),
      { type: 'separator' }, { label: 'Cancel', click: () => resolve(-1) },
    ]);
    const abort = () => { resolve(-1); if (!win.isDestroyed()) menu.closePopup(win); };
    task.signal.addEventListener('abort', abort, { once: true });
    menu.popup({ window: win, callback: () => {
      task.signal.removeEventListener('abort', abort);
      setImmediate(() => resolve(-1));
    } });
  });
  if (index < 0) return false;
  if (!await refocused(win, task.signal)) return false;
  return task.openCamera(index);
}

function worker(role, window, message, failed) {
  const url = 'pepper-app://' + role + '/';
  const view = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, 'linux-video-preload.cjs'),
    sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
    devTools: false, webSecurity: true, backgroundThrottling: false,
    // Hot-plug checks repeat while signed in. Keep those in one serialized
    // permissionless session, separate from every actual media worker.
    partition: role === 'probe' ? 'picture-probe' : 'picture-' + randomUUID(),
  } });
  const wc = view.webContents;
  const ses = wc.session;
  const picker = new AbortController();
  let closed = false;
  let oneShot = true, selected = false;
  const current = () => !closed && !wc.isDestroyed() && wc.getURL() === url;
  const deny = event => event.preventDefault();
  ses.protocol.handle('pepper-app', request => request.url === url && request.method === 'GET'
    ? new Response(page, { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': policy } })
    : new Response(null, { status: 404 }));
  ses.webRequest.onBeforeRequest((request, done) => done({ cancel: request.url !== url }));
  ses.on('will-download', deny);
  ses.setPermissionCheckHandler((sender, permission, _origin, details) =>
    current() && wc === sender && details.isMainFrame && (
      (permission === 'media' && role === 'camera' && details.mediaType === 'video') ||
      (permission === 'display-capture' && role === 'screen')));
  ses.setPermissionRequestHandler((sender, permission, done, details) => {
    if (current() && wc === sender && details.isMainFrame && window && visible(window)) {
      if (permission === 'media' && role === 'camera' && selected && oneShot &&
          details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video') {
        oneShot = false;
        return done(true);
      }
      if (permission === 'display-capture' && role === 'screen') return done(true);
    }
    done(false);
  });
  ses.setDisplayMediaRequestHandler((request, done) => {
    if (!current() || request.frame !== wc.mainFrame || !request.userGesture || !oneShot ||
        role !== 'screen' || !request.videoRequested || request.audioRequested || !visible(window) ||
        !window.isFocused()) return done(null);
    oneShot = false;
    void pick(window, current, picker.signal).then(source => {
      done(current() && visible(window) && source ? { video: source } : null);
    }, () => done(null));
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const name of ['will-frame-navigate', 'will-navigate', 'will-redirect', 'will-attach-webview'])
    wc.on(name, deny);
  for (const name of ['preload-error', 'render-process-gone', 'destroyed'])
    wc.once(name, () => { if (!closed) failed?.(); });
  wc.ipc.on('picture', (event, ...args) => {
    if (current() && event.senderFrame === wc.mainFrame) message?.(...args);
  });
  const ready = deadline(wc.loadURL(url).then(current), 5000);
  return {
    ready, view, signal: picker.signal,
    openCamera(index) {
      if (role !== 'camera' || selected || !current() || !Number.isInteger(index) || index < 0 || index >= 16)
        return false;
      selected = true;
      return wc.executeJavaScript('acquire(' + index + ')', true);
    },
    send(...args) { if (current()) wc.send('picture', ...args); },
    async execute(code, gesture = false) {
      if (await ready && current()) return wc.executeJavaScript(code, gesture);
    },
    close() {
      if (closed) return;
      closed = true;
      picker.abort();
      if (window && !window.isDestroyed()) window.contentView.removeChildView(view);
      if (!wc.isDestroyed()) wc.close();
      ses.protocol.unhandle('pepper-app');
      ses.off('will-download', deny);
      ses.webRequest.onBeforeRequest((_request, done) => done({ cancel: true }));
      ses.setDisplayMediaRequestHandler(null);
      ses.setPermissionCheckHandler(() => false);
      ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    },
  };
}

let probeQueue = Promise.resolve();
function check(codec) {
  const result = probeQueue.then(() => inspect(codec));
  probeQueue = result.catch(() => {});
  return result;
}

async function inspect(codec) {
  const task = worker('probe');
  try {
    const result = await deadline(task.execute(codec ? 'probe(true)' : 'probe(false)'), 7000);
    const ok = result?.codec === true;
    return { receive: ok, send: ok, camera: result?.camera === true,
      screen: ok && canShare() };
  } finally { task.close(); }
}

function valid(meta, data) {
  if (!meta || !(data instanceof Uint8Array) || !data.length || data.length > limit) return false;
  const { width, height, timestamp, keyframe } = meta;
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && !((width | height) & 1) &&
    Math.min(width, height) >= 16 && Math.min(width, height) <= 1080 && Math.max(width, height) <= 1920 &&
    Number.isSafeInteger(timestamp) && timestamp >= 0 && typeof keyframe === 'boolean';
}

function create({ window, send, fault, keyframe }) {
  let retired = false, local, display, started = false, remoteKind = 0, rect, expiry;
  let source, waiting = true, outstanding = 0;
  const live = () => !retired && visible(window);

  // A camera preview never crosses into the decoder or the app. The
  // validated inset is relative to the picture and may not cover controls.
  function inset() {
    if (remoteKind !== 1 || !rect?.preview || source !== 'camera' || !started) return;
    const { x, y, width, height } = rect.preview;
    if ([x, y, width, height].every(Number.isSafeInteger) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
        x + width <= rect.width && y + height <= rect.height) return { x: rect.x + x, y: rect.y + y, width, height };
  }

  function refresh() {
    for (const task of [display, local]) {
      if (!task || !live()) continue;
      const tile = task === local && inset();
      const place = tile || (task === display || (!remoteKind && source === 'camera' && started) ? rect : null);
      if (!place) {
        if (task === local && source === 'screen' && !started) continue;
        window.contentView.removeChildView(task.view);
        continue;
      }
      const { width, height, x, y } = place;
      task.view.setBounds({ x, y, width, height });
      const stack = window.contentView.children;
      if (!stack.includes(task.view) || (tile && stack.at(-1) !== task.view)) window.contentView.addChildView(task.view);
      if (task === display) task.send('scene', rect);
      else {
        task.view.setBorderRadius(tile ? 14 : 0);
        task.send('preview', !!tile);
      }
    }
  }

  function stop() {
    const last = local;
    local = source = undefined;
    started = false;
    last?.close();
  }

  async function acquire(kind) {
    if (!live() || !window.isFocused() || local || !['camera', 'screen'].includes(kind)) return false;
    source = kind;
    const fail = () => {
      if (local !== task) return;
      stop();
      fault(kind);
    };
    const task = local = worker(kind, window, (event, meta, bytes) => {
      if (local !== task) return;
      if (event === 'end') return fail();
      if (event !== 'packet' || !started) return;
      if (!live() || !valid(meta, bytes)) return fail();
      const { width, height, timestamp, keyframe } = meta;
      const ok = send({ width, height, timestamp, keyframe, kind: kind === 'camera' ? 1 : 2 }, Buffer.from(bytes));
      task.send('ack');
      if (!ok) task.send('force');
    }, fail);
    if (kind === 'camera') {
      let dragging = false;
      task.view.webContents.on('before-mouse-event', (event, mouse) => {
        if (!live() || local !== task || !window.isFocused()) return;
        if (mouse.type === 'mouseUp') window.webContents.focus();
        if (!inset()) { dragging = false; return; }
        if (mouse.type === 'mouseDown') dragging = mouse.button === 'left';
        if (!dragging || !['mouseDown', 'mouseMove', 'mouseUp'].includes(mouse.type)) return;
        event.preventDefault();
        const factor = window.webContents.getZoomFactor();
        window.webContents.send('picture:preview', mouse.type,
          (mouse.x + rect.preview.x) / factor, (mouse.y + rect.preview.y) / factor);
        if (mouse.type === 'mouseUp') dragging = false;
      });
    }
    // getDisplayMedia requires a focused document and transient activation.
    // Only the broker can reach this call, after validating screen consent.
    if (kind === 'screen') {
      task.view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
      window.contentView.addChildView(task.view);
      task.view.webContents.focus();
    }
    const acquired = await deadline(kind === 'camera' ? chooseCamera(window, task)
      : task.execute('acquire()', true), 30000);
    if (local !== task) return false;
    if (kind === 'screen' && live()) {
      window.contentView.removeChildView(task.view);
      window.webContents.focus();
    }
    if (!acquired || !live()) { stop(); return false; }
    return true;
  }

  function remote(kind) {
    const old = display;
    display = undefined;
    old?.close();
    remoteKind = kind;
    waiting = true;
    outstanding = 0;
    if (kind && live()) {
      const fail = () => {
        if (display !== task) return;
        remote(0);
        fault('display');
      };
      const task = display = worker('display', window, event => {
        if (display !== task) return;
        if (event === 'ack' && outstanding) outstanding--;
        if (event === 'repair') {
          waiting = true;
          keyframe();
        }
      }, fail);
      // Relay only native pan coordinates. A decoder can neither inject
      // clicks into the app nor access the active call's control surface.
      let dragging = false;
      task.view.webContents.on('before-mouse-event', (event, mouse) => {
        if (!live() || display !== task || !rect || !window.isFocused()) return;
        if (mouse.type === 'mouseDown') dragging = mouse.button === 'left' && rect.zoom > 1;
        if (dragging && ['mouseDown', 'mouseMove', 'mouseUp'].includes(mouse.type)) {
          event.preventDefault();
          const factor = window.webContents.getZoomFactor();
          window.webContents.send('picture:pan', mouse.type, mouse.x / factor, mouse.y / factor);
        }
        if (mouse.type === 'mouseUp') {
          dragging = false;
          window.webContents.focus();
        }
      });
      void task.ready.then(ok => {
        if (display !== task) return;
        if (!ok) return fail();
        refresh();
      });
    }
    refresh();
  }

  function frame(meta, data) {
    const task = display;
    if (!live() || !task || !valid(meta, data) || meta.kind !== remoteKind || (waiting && !meta.keyframe)) return;
    if (outstanding >= 3) {
      if (!waiting) keyframe();
      waiting = true;
      return;
    }
    outstanding++;
    waiting = false;
    void task.ready.then(ok => {
      if (ok && display === task && live()) task.send('frame', meta, data);
    });
  }

  function scene(value) {
    clearTimeout(expiry);
    rect = null;
    if (live() && value) {
      const { x, y, width, height, zoom, panX, panY } = value;
      const [w, h] = window.getContentSize();
      if ([x, y, width, height].every(Number.isSafeInteger) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
          x + width <= w && y + height <= h && [zoom, panX, panY].every(Number.isFinite) && zoom >= 1 && zoom <= 5) {
        rect = value;
        expiry = setTimeout(() => scene(null), 1500);
      }
    }
    refresh();
    return !value || !!rect;
  }

  function close() {
    if (retired) return;
    retired = true;
    clearTimeout(expiry);
    stop();
    remote(0);
    window.off('closed', close);
  }
  window.once('closed', close);
  return {
    acquire, stop, close, scene, frame, remote,
    start(kind) {
      if (!live() || !local || source !== kind || started) return false;
      started = true;
      local.send('start');
      refresh();
      return true;
    },
    forceKeyFrame() { if (started) local?.send('force'); },
  };
}

module.exports = { probe: () => check(true), cameraPresent: async () => (await check(false)).camera, create };
