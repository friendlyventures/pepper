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
  const captures = new Map();
  const decoders = new Map();
  const primary = () => decoders.get(2) ?? decoders.get(1);
  const live = () => !retired && visible(window);
  let retired = false, viewer, dragging = false, rect, expiry;
  const withdraw = () => scene(null);
  const events = ['close', 'closed', 'hide', 'minimize'];

  // Reparent the sandboxed decoder, preserving both its current frame and
  // prediction history. Never move either capture surface or its consent.
  function move(next) {
    if (viewer === next) return;
    const previous = viewer ?? window;
    for (const event of events) viewer?.off(event, withdraw);
    const display = primary();
    if (display && !previous.isDestroyed()) previous.contentView.removeChildView(display.view);
    dragging = false;
    viewer = next;
    for (const event of events) viewer?.once(event, withdraw);
  }

  // A camera preview never crosses into the decoder or the app. The
  // validated inset is relative to the picture and may not cover controls.
  function inset() {
    if (viewer || !primary() || !rect?.preview || !captures.get('camera')?.started) return;
    if (decoders.has(2) && (!decoders.get(2).scoped || rect.zoom !== 1)) return;
    const { x, y, width, height } = rect.preview;
    if ([x, y, width, height].every(Number.isSafeInteger) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
        x + width <= rect.width && y + height <= rect.height) return { x: rect.x + x, y: rect.y + y, width, height };
  }

  // Keep the secondary camera decoding during zoom and pop-out. Its view
  // stays in the call window and must not obscure a local preview.
  function secondary(preview) {
    if (!rect || viewer || rect.zoom !== 1) return;
    const { x, y, width, height } = rect;
    const edge = Math.min(144, Math.floor(Math.min(width, height) / 3));
    if (edge < 64) return;
    const left = x + 8, right = x + width - edge - 8;
    const top = y + 8, bottom = y + height - edge - 8;
    const onRight = preview && preview.x + preview.width / 2 > x + width / 2;
    const below = preview && preview.y + preview.height / 2 > y + height / 2;
    for (const tx of onRight ? [left, right] : [right, left]) {
      for (const ty of below ? [top, bottom] : [bottom, top]) {
        if (!preview || preview.y + preview.height + 8 <= ty || preview.y >= ty + edge + 8 ||
            preview.x + preview.width + 8 <= tx || preview.x >= tx + edge + 8)
          return { x: tx, y: ty, width: edge, height: edge };
      }
    }
  }

  function refresh() {
    if (!live()) return;
    const display = primary(), camera = captures.get('camera'), preview = inset();
    function place(task, bounds, tile = false) {
      if (!task) return;
      const host = task === display && viewer ? viewer : window;
      if (!bounds) {
        host.contentView.removeChildView(task.view);
        return;
      }
      const { width, height, x, y } = bounds;
      task.view.setBounds({ x, y, width, height });
      task.view.setBorderRadius(tile ? 14 : 0);
      const stack = host.contentView.children;
      // Re-raise an existing tile when the other track just became primary.
      if (!stack.includes(task.view) || (tile && stack.indexOf(task.view) < stack.indexOf(display.view)))
        host.contentView.addChildView(task.view);
      if (task === camera) task.send('preview', tile);
      else task.send('scene', tile ? { zoom: 1, panX: 0, panY: 0, cover: true }
        : { zoom: rect.zoom, panX: rect.panX, panY: rect.panY, cover: !viewer && display === decoders.get(1) });
    }
    place(display, rect);
    if (decoders.size === 2) place(decoders.get(1), secondary(preview), true);
    place(camera, preview || (!viewer && !display && camera?.started ? rect : null), !!preview);
  }

  function stop(kind) {
    if (!kind) {
      stop('camera');
      stop('screen');
      return;
    }
    const task = captures.get(kind);
    captures.delete(kind);
    task?.close();
    if (task) refresh();
  }

  async function acquire(kind) {
    if (!live() || !window.isFocused() || captures.has(kind) || !['camera', 'screen'].includes(kind)) return false;
    const fail = () => {
      if (captures.get(kind) !== task) return;
      stop(kind);
      fault(kind);
    };
    const task = worker(kind, window, (event, meta, bytes) => {
      if (captures.get(kind) !== task) return;
      if (event === 'end') return fail();
      if (event !== 'packet' || !task.started) return;
      if (!live() || !valid(meta, bytes)) return fail();
      const { width, height, timestamp, keyframe } = meta;
      const ok = send({ width, height, timestamp, keyframe, kind: kind === 'camera' ? 1 : 2 }, Buffer.from(bytes));
      task.send('ack');
      if (!ok) task.send('force');
    }, fail);
    captures.set(kind, task);
    if (kind === 'camera') {
      let dragging = false;
      task.view.webContents.on('before-mouse-event', (event, mouse) => {
        if (!live() || captures.get(kind) !== task || !window.isFocused()) return;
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
    if (captures.get(kind) !== task) return false;
    if (kind === 'screen' && live()) {
      window.contentView.removeChildView(task.view);
      window.webContents.focus();
    }
    if (!acquired || !live()) { stop(kind); return false; }
    task.acquired = true;
    return true;
  }

  // A scoped update replaces one epoch. A legacy update replaces the
  // entire remote source, including any pending asynchronous deliveries.
  function remote(kind, track) {
    if (![0, 1, 2].includes(kind)) return;
    if (track !== undefined && (![1, 2].includes(track) || (kind && kind !== track))) return;
    if (!kind && track && !decoders.has(track)) return;
    if (!track || track === 2 || !decoders.has(2)) {
      // An epoch change can replace a decoder without a new layout event.
      // Only keep a live viewer lease for the same primary source.
      if (viewer) {
        if (live() && visible(viewer) && kind && decoders.get(kind) === primary())
          viewer.contentView.removeChildView(primary().view);
        else withdraw();
      }
      dragging = false;
    }
    for (const [id, old] of decoders) {
      if (track && track !== id) continue;
      decoders.delete(id);
      old.close();
    }
    if (kind && live()) {
      const fail = () => {
        if (decoders.get(kind) !== task) return;
        remote(0);
        fault('display');
      };
      const task = worker('display', window, event => {
        if (decoders.get(kind) !== task) return;
        if (event === 'ack' && task.outstanding) task.outstanding--;
        if (event === 'repair') {
          task.waiting = true;
          keyframe(kind);
        }
      }, fail);
      task.scoped = track !== undefined;
      task.waiting = true;
      task.outstanding = 0;
      decoders.set(kind, task);
      // Relay only native pan coordinates. A decoder can neither inject
      // clicks into the app nor access the active call's control surface.
      task.view.webContents.on('before-mouse-event', (event, mouse) => {
        const host = viewer ?? window;
        if (!live() || primary() !== task || !rect || !host.isFocused()) return;
        if (mouse.type === 'mouseDown') dragging = mouse.button === 'left' && rect.zoom > 1;
        if (dragging && ['mouseDown', 'mouseMove', 'mouseUp'].includes(mouse.type)) {
          event.preventDefault();
          const factor = host.webContents.getZoomFactor();
          host.webContents.send('picture:pan', mouse.type, mouse.x / factor, mouse.y / factor);
        }
        if (mouse.type === 'mouseUp') {
          dragging = false;
          host.webContents.focus();
        }
      });
      void task.ready.then(ok => {
        if (decoders.get(kind) !== task) return;
        if (!ok) return fail();
        refresh();
      });
    }
    refresh();
  }

  function frame(meta, data) {
    const task = decoders.get(meta?.kind);
    if (!live() || !task || !valid(meta, data) || (task.waiting && !meta.keyframe)) return;
    if (task.outstanding >= 3) {
      if (!task.waiting) keyframe(meta.kind);
      task.waiting = true;
      return;
    }
    task.outstanding++;
    task.waiting = false;
    void task.ready.then(ok => {
      if (ok && decoders.get(meta.kind) === task && live()) task.send('frame', meta, data);
    });
  }

  function scene(value, target) {
    clearTimeout(expiry);
    rect = null;
    if (live() && value && (!target || (primary() && visible(target)))) {
      const { x, y, width, height, zoom, panX, panY } = value;
      const [w, h] = (target ?? window).getContentSize();
      if ([x, y, width, height].every(Number.isSafeInteger) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
          x + width <= w && y + height <= h && [zoom, panX, panY].every(Number.isFinite) && zoom >= 1 && zoom <= (target ? 16 : 5)) {
        rect = value;
        expiry = setTimeout(withdraw, 1500);
      }
    }
    move(rect ? target : undefined);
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
      const local = captures.get(kind);
      if (!live() || !local?.acquired || local.started) return false;
      local.started = true;
      local.send('start');
      refresh();
      return true;
    },
    forceKeyFrame(kind) {
      for (const [name, task] of captures)
        if (task.started && (!kind || kind === (name === 'camera' ? 1 : 2))) task.send('force');
    },
  };
}

module.exports = { probe: () => check(true), cameraPresent: async () => (await check(false)).camera, create };
