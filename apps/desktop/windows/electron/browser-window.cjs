'use strict';
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { appIcon, externalURL } = require('./shell.cjs');

// Local browser controls only. The document has no remote resources and
// can neither navigate nor send a destination to the shell.
const barURL = 'data:text/html,' + encodeURIComponent(
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>Browser · Pepper</title>');
const preferences = {
  sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
  webSecurity: true, devTools: false, navigateOnDragDrop: false, disableDialogs: true,
  spellcheck: false, allowRunningInsecureContent: false,
};
const deny = event => event.preventDefault();

// Electron emits this warning before did-fail-load, even with a loadURL
// rejection handler. Remove the destination before Node prints the warning.
function redactNavigation(warning) {
  if (warning.name !== 'electron' || !warning.message?.startsWith('Failed to load URL: ')) return;
  const code = warning.message.match(/ with error: (ERR_[A-Z_]+)$/)?.[1];
  warning.message = 'Failed to load page' + (code ? ' (' + code + ')' : '');
  warning.stack = warning.name + ': ' + warning.message;
}

function isolate(session) {
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_page, _permission, reply) => reply(false));
  session.setDevicePermissionHandler(() => false);
  session.setDisplayMediaRequestHandler((_request, reply) => reply(null));
  session.on('will-download', deny);
  session.webRequest.onBeforeRequest(({ url, resourceType }, reply) => {
    const frame = resourceType === 'mainFrame' || resourceType === 'subFrame';
    const inline = !frame && /^(data|blob):/.test(url);
    reply({ cancel: !inline && !externalURL(url) });
  });
}

function guard(page) {
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-attach-webview', deny);
  for (const name of ['will-frame-navigate', 'will-redirect']) {
    page.on(name, event => { if (!externalURL(event.url)) event.preventDefault(); });
  }
  page.on('login', (e, _details, _info, reply) => { e.preventDefault(); reply(); });
  page.on('select-client-certificate', (e, _url, _certs, reply) => { e.preventDefault(); reply(); });
  page.on('will-prevent-unload', deny);
}

async function open(owner, url, electron = require('electron')) {
  const { app, BrowserWindow, WebContentsView, screen, session, clipboard, shell } = electron;
  const source = owner.webContents;
  const area = screen.getDisplayMatching(owner.getBounds()).workAreaSize;
  const win = new BrowserWindow({
    title: 'Browser · Pepper', parent: owner, modal: true, show: false, icon: appIcon(app),
    width: Math.min(760, area.width), height: Math.min(840, area.height),
    minWidth: 320, minHeight: 320, fullscreenable: false,
    webPreferences: { ...preferences, partition: 'pepper-browser-controls',
      preload: path.join(__dirname, 'browser-preload.cjs') },
  });
  const bar = win.webContents;
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  const navigating = event => { if (event.isMainFrame && !event.isSameDocument) close(); };
  const closed = new Promise(resolve => win.once('closed', resolve));
  owner.once('closed', close);
  source.once('render-process-gone', close);
  source.on('did-start-navigation', navigating);
  let page;
  let isolated;
  process.prependListener('warning', redactNavigation);
  try {
    win.setMenu(null);
    bar.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const event of ['will-frame-navigate', 'will-redirect', 'will-attach-webview']) bar.on(event, deny);
    bar.once('render-process-gone', close);
    bar.once('preload-error', close);

    // Each visit has its own in-memory storage. No app protocol handler,
    // preload or privileged IPC is installed on the web page.
    isolated = session.fromPartition('article-' + randomUUID(), { cache: false });
    isolate(isolated);
    const view = new WebContentsView({ webPreferences: { ...preferences, session: isolated } });
    page = view.webContents;
    guard(page);
    page.once('render-process-gone', close);
    win.contentView.addChildView(view);
    function layout() {
      const [width, height] = win.getContentSize();
      const y = width < 520 ? 80 : 52;
      view.setBounds({ x: 0, y, width, height: Math.max(0, height - y) });
    }
    win.on('resize', layout);
    layout();

    const history = page.navigationHistory;
    let current = externalURL(url);
    if (!current) throw new Error('Invalid web address');
    let revision = 0;
    let failed = false;
    function refresh() {
      if (win.isDestroyed() || page.isDestroyed()) return;
      const { host, protocol } = new URL(current);
      bar.send('browser:state', {
        revision, host, insecure: protocol === 'http:', loading: page.isLoadingMainFrame(), failed,
        back: history.canGoBack(), forward: history.canGoForward(),
      });
    }
    function committed(_event, destination, main = true) {
      if (!main) return;
      const next = externalURL(destination);
      if (!next) return close();
      current = next;
      revision++;
      failed = false;
      view.setVisible(true);
      refresh();
    }
    function failure(destination) {
      if (win.isDestroyed() || page.isDestroyed()) return;
      const safe = externalURL(destination);
      if (!safe) return close();
      current = safe;
      revision++;
      failed = true;
      view.setVisible(false);
      refresh();
    }
    function visit() {
      // The main-frame failure event includes the final URL after redirects.
      // Never log Chromium's error, which can contain a private link.
      void page.loadURL(current).catch(() => {});
    }
    page.on('did-navigate', (event, destination) => committed(event, destination));
    page.on('did-navigate-in-page', committed);
    page.on('did-fail-load', (_event, code, _description, destination, main) => {
      if (main && code !== -3) failure(destination);
    });
    page.on('did-start-loading', refresh);
    page.on('did-stop-loading', refresh);

    function action(key) {
      if (win.isDestroyed() || page.isDestroyed()) return;
      if (key === 'done') close();
      else if (key === 'back' && history.canGoBack()) history.goBack();
      else if (key === 'forward' && history.canGoForward()) history.goForward();
      else if (key === 'reload') failed ? visit() : page.reload();
      else if (key === 'copy') {
        clipboard.writeText(current);
        bar.send('browser:message', 'Link copied');
      } else if (key === 'external') {
        void shell.openExternal(current).catch(() => {
          if (!bar.isDestroyed()) bar.send('browser:message', 'Couldn’t open link');
        });
      }
    }
    bar.ipc.on('browser:action', (event, key, displayed) => {
      if (event.sender !== bar || event.senderFrame !== bar.mainFrame || event.senderFrame?.url !== barURL) return;
      if ((key === 'external' || key === 'copy') && displayed !== revision) return;
      action(key);
    });
    for (const target of [page, bar]) {
      target.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown' || input.isComposing || input.shift || input.meta) return;
        const key = input.key.toLowerCase();
        const keys = input.control ? { w: 'done', r: 'reload' }
          : input.alt ? { arrowleft: 'back', arrowright: 'forward' }
            : { escape: 'done', f5: 'reload', f6: 'focus' };
        if (!Object.hasOwn(keys, key)) return;
        event.preventDefault();
        if (input.isAutoRepeat) return;
        if (keys[key] === 'focus') (target === page || failed ? bar : page).focus();
        else action(keys[key]);
      });
    }
    await win.loadURL(barURL);
    if (win.isDestroyed()) return;
    refresh();
    win.show();
    visit();
    await closed;
  } finally {
    owner.off('closed', close);
    source.off('render-process-gone', close);
    source.off('did-start-navigation', navigating);
    close();
    // WebContentsView outlives the parent window unless explicitly closed.
    if (page && !page.isDestroyed()) {
      const destroyed = new Promise(resolve => page.once('destroyed', resolve));
      page.close({ waitForBeforeUnload: false });
      await destroyed;
    }
    if (isolated) {
      isolated.webRequest.onBeforeRequest((_request, reply) => reply({ cancel: true }));
      void Promise.allSettled([isolated.closeAllConnections(), isolated.clearData()]);
    }
    process.off('warning', redactNavigation);
  }
}

module.exports = { open, guard, isolate, redactNavigation };
