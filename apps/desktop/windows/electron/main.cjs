'use strict';
const { app, BrowserWindow, Menu, nativeTheme, protocol, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const shell = require('./shell.cjs');
const content = require('./content.cjs');

const smoke = process.argv.includes('--smoke-test');
const windows = process.platform === 'win32';
const linux = process.platform === 'linux';
const icon = shell.appIcon(app);
// Set both before taking the process lock. Keep the packaged session and
// credentials stable even if the visible product name changes.
app.setName('Pepper');
if (!smoke) {
  const profile = path.join(app.getPath('appData'), app.isPackaged ? 'Pepper' : 'Pepper Development');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (linux) {
    // Protect existing installations too, without following a symlink or
    // changing permissions on the user's XDG directory.
    const fd = fs.openSync(profile, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
      if (fs.fstatSync(fd).uid !== process.getuid()) throw Error('Unexpected Pepper profile owner');
      fs.fchmodSync(fd, 0o700);
    } finally {
      fs.closeSync(fd);
    }
  }
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}
let screenshots;
let smokeDeadline;
if (smoke) {
  const smokeRoot = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || app.getPath('temp'), 'pepper-smoke-'));
  for (const key of ['userData', 'sessionData']) {
    const dir = path.join(smokeRoot, key);
    fs.mkdirSync(dir);
    app.setPath(key, dir);
  }
  screenshots = path.join(smokeRoot, 'screenshots');
  fs.mkdirSync(screenshots);
  smokeDeadline = setTimeout(() => fail('Smoke test timed out'), 45_000).unref();
}

if (windows) app.setAppUserModelId('com.friendlyventures.pepper');
if (linux) app.setDesktopName('com.friendlyventures.pepper.desktop');
content.register();

let win;
const smokeNode = '0'.repeat(64);
const pending = [shell.invitation(smoke ? ['pepper://connect?node=' + smokeNode] : process.argv)].filter(Boolean);
let ready = false;

function deliverInvitation() {
  if (!pending.length || !ready || win.isDestroyed()) return;
  const page = win.webContents;
  if (page.getURL() !== shell.appURL) return;
  for (const url of pending.splice(0)) page.send('shell:invitation', url);
}

function fail(message) {
  console.error(message);
  app.exit(1);
}

async function start() {
  Menu.setApplicationMenu(null);
  const runtime = require('./runtime.cjs');
  const clock = runtime.readClock();
  const voice = runtime.voiceAvailable();
  protocol.handle('pepper-app', request => content.serve(request, path.join(__dirname, '../dist')));
  const ses = session.defaultSession;
  const allowed = (page, permission, details, audioOnly) => !!page && page === win?.webContents &&
    page.getURL() === shell.appURL && details.isMainFrame &&
    (['fullscreen', 'clipboard-sanitized-write'].includes(permission) ||
      (permission === 'media' && details.requestingUrl === shell.appURL && audioOnly));
  ses.setPermissionCheckHandler((page, permission, _origin, details) =>
    allowed(page, permission, details, details.mediaType === 'audio'));
  ses.setPermissionRequestHandler((page, permission, done, details) => {
    done(allowed(page, permission, details, details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'));
  });
  ses.on('will-download', event => event.preventDefault());

  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 930, height: 662, minWidth: 320, minHeight: 392,
    title: 'Pepper', show: false, backgroundColor: shell.palette(dark).background,
    ...((windows || linux) && {
      icon, titleBarStyle: 'hidden', titleBarOverlay: shell.caption(dark),
    }),
    ...(windows && { backgroundMaterial: 'mica' }),
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      webSecurity: true, devTools: !app.isPackaged, backgroundThrottling: false,
      preload: path.join(__dirname, '../dist-preload/preload.cjs'),
    },
  });
  const page = win.webContents;
  content.protect(page);
  require('./map-window.cjs').install(win);
  if (linux) page.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.shift || input.meta ||
        input.isAutoRepeat || input.isComposing) return;
    const key = input.key.toLowerCase();
    if (key !== 'q' && key !== 'w') return;
    event.preventDefault();
    if (key === 'q') app.quit();
    else win.close();
  });
  page.on('context-menu', (_event, params) => {
    const items = shell.textMenu(win, params);
    if (items.length) Menu.buildFromTemplate(items).popup({
      window: win, frame: params.frame, x: params.x, y: params.y, sourceType: params.menuSourceType,
    });
  });
  page.on('preload-error', () => fail('Unable to start the desktop bridge'));
  page.on('render-process-gone', () => fail('Desktop renderer stopped'));
  shell.install(win);
  const updater = require('./updater.cjs').install(win);
  require('./activity.cjs').install(win, updater.setForeground);
  const incoming = require('./notifications.cjs').install(win, updater);
  runtime.install(win, await clock, await voice, incoming);
  await win.loadURL(shell.appURL);
  // loadURL has committed the document and its preload. isLoadingMainFrame()
  // can still be true here, which used to strand the first invitation.
  ready = true;
  if (smoke && !app.isPackaged && process.argv.includes('--switcher-smoke')) {
    // Exercise the bundled demo in the isolated profile without taking focus.
    await require('../scripts/switcher-smoke.cjs').verify(page, screenshots, () => smokeDeadline.refresh());
    return app.exit(0);
  }
  deliverInvitation();
  win.show();
  if (smoke) await runSmoke(page);
}

async function runSmoke(page) {
  if (linux && app.isPackaged) {
    const { safeStorage } = require('electron');
    const value = require('node:crypto').randomUUID();
    if (!require('./runtime.cjs').credentialsAvailable() ||
        safeStorage.decryptString(safeStorage.encryptString(value)) !== value) {
      throw new Error('Linux credential storage unavailable');
    }
    console.log('Verified Linux desktop keyring:', safeStorage.getSelectedStorageBackend());
  }
  if (windows) {
    const { safeStorage, Notification, Tray } = require('electron');
    console.log('Checking Windows credential encryption and tray');
    const value = require('node:crypto').randomUUID();
    if (!safeStorage.isEncryptionAvailable() ||
        safeStorage.decryptString(safeStorage.encryptString(value)) !== value) {
      throw new Error('Windows credential storage unavailable');
    }
    const tray = new Tray(icon);
    tray.destroy();
    console.log('Native notification API available:', Notification.isSupported());
  }
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => page.executeJavaScript(`${query(selector)}.click()`);
  async function waitFor(condition) {
    for (let i = 0; i < 100; i++) {
      if (await page.executeJavaScript(`Boolean(${condition})`)) return;
      await delay(100);
    }
    throw new Error('View unavailable: ' + condition);
  }
  async function capture(name, selector) {
    console.log('Checking ' + name);
    await waitFor(`${query(selector)}?.getClientRects().length`);
    await delay(500);
    const image = await page.capturePage().catch(async error => {
      // A first-frame compositor copy can fail on Linux virtual displays.
      // Retry the snapshot once, without replaying any UI action.
      if (!linux || error?.message !== 'UnknownVizError') throw error;
      console.warn('Retrying Linux screenshot after UnknownVizError:', name);
      page.invalidate();
      await delay(250);
      await waitFor(`${query(selector)}?.getClientRects().length`);
      return page.capturePage();
    });
    if (image.isEmpty()) throw new Error('Missing screenshot');
    await fs.promises.writeFile(path.join(screenshots, name + '.png'), image.toPNG());
  }
  const firstChat = '[data-testid="chat-list"] button[data-peer]';
  const composer = 'textarea[aria-label="Message"]';
  const back = 'button.chat-back';
  console.log(linux ? 'Checking Linux phone pairing' : 'Checking cold-start invitation');
  await waitFor('window.pepper?.shell && !window.require && !window.process');
  if (!linux) await waitFor(`${query('form code')}?.textContent === '${smokeNode}'`);
  if (process.argv.includes('--webgl-smoke')) {
    // Exercise the installed renderer even when reduced motion suppresses the glass lens.
    const failure = await page.executeJavaScript(`(() => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const gl = canvas.getContext('webgl2', { antialias: false });
        if (!gl) throw new Error('WebGL2 unavailable');
        const program = gl.createProgram();
        function attach(type, source) {
          const shader = gl.createShader(type);
          gl.shaderSource(shader, '#version 300 es\\n' + source);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
          gl.attachShader(program, shader);
        }
        attach(gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(0., 0., 0., 1.); gl_PointSize = 1.; }');
        attach(gl.FRAGMENT_SHADER, 'out highp vec4 color; void main() { color = vec4(0., 1., 0., 1.); }');
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
        gl.useProgram(program);
        gl.drawArrays(gl.POINTS, 0, 1);
        const pixel = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        if (gl.getError() !== gl.NO_ERROR || pixel.join() !== '0,255,0,255') {
          throw new Error('Unexpected WebGL2 pixel: ' + pixel);
        }
      } catch (error) { return error.message; }
    })()`);
    if (failure) throw new Error(failure);
    console.log('WebGL2 draw and readback passed');
    return app.exit(0);
  }
  if (windows) {
    console.log('Checking the Windows Share bridge without launching the picker');
    await page.executeJavaScript(`(async () => {
      const { stage } = window.pepper.shell.shareBridge;
      const id = await stage('begin', '', '', '', 0, 0);
      try {
        await stage('append', id, 'file-1.txt', 'YWJj', 0, 6);
        await stage('append', id, 'file-1.txt', 'ZGVm', 3, 6);
      } finally {
        await stage('abort', id, '', '', 0, 0);
      }
    })()`);
    console.log('Checking Windows passkey provider list from the installed helper');
    await waitFor(`Array.from(document.querySelectorAll('select[aria-label="Passkey provider"] option'),
      o => o.textContent).join('|') === 'Choose in Windows|Windows Hello|Test Manager|Test Vault (locked)'`);
    await capture('providers', 'form select');
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log('Checking the native photo clipboard bridge on the Windows runner');
      const { clipboard, nativeImage } = require('electron');
      await page.executeJavaScript(`(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 37;
        canvas.height = 19;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#00ff00';
        ctx.fillRect(0, 0, 37, 19);
        return window.pepper.shell.copyPhoto(canvas.toDataURL('image/jpeg'));
      })()`);
      const [item] = await clipboard.read();
      if (!item?.types.includes('image/png')) throw new Error('Missing clipboard PNG');
      const png = await item.getType('image/png');
      const image = nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer()));
      const { width, height } = image.getSize();
      if (width !== 37 || height !== 19 || image.toBitmap()[1] < 245) throw new Error('Clipboard image missing');
      // A file drop must round-trip through the Windows clipboard without
      // flattening the clip into a still image or pasting its path as text.
      const clip = Buffer.from('\0\0\0\x18ftypisom\0\0\0\x08avcC\0\0\0\x10mdat\0\xff', 'latin1');
      await page.executeJavaScript(`window.pepper.shell.copyClip('data:video/mp4;base64,${clip.toString('base64')}', 'gif')`);
      const [drop] = await clipboard.read();
      if (!drop?.types.includes('text/uri-list')) throw new Error('Missing clipboard file');
      const file = new URL((await (await drop.getType('text/uri-list')).text()).trim());
      if (!(await fs.promises.readFile(file)).equals(clip)) throw new Error('Clipboard video changed');
    }
  }
  if (linux) {
    // A spinner is also an SVG; require the rendered pairing code.
    await waitFor(`${query('.win-link-frame svg title')}?.textContent === 'Phone sign-in QR code' &&
      ${query('[data-testid="demo"]')} && !${query('[aria-label="Passkey provider"]')} &&
      !Array.from(document.querySelectorAll('button')).some(b => /passkey/i.test(b.textContent))`);
    await capture('node-link', '.win-auth-request button');
    await click('.win-auth-request button');
    await waitFor(`!${query('.win-auth-request')}`);
  } else {
    await click('form button[type="button"]');
  }
  await capture('initial', '.win-link-frame svg');
  await click('[data-testid="demo"]');
  await capture('demo', firstChat);
  console.log('Checking the chat back badge with the sidebar hidden');
  const toggleSidebar = () => page.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown', {key:'b', ctrlKey:true}))");
  await toggleSidebar();
  await waitFor(`${query(back + ' .win-badge')}?.textContent === '2' && ${query(back)}.ariaLabel.includes('2 unread')`);
  await toggleSidebar();
  await waitFor(`${query(firstChat)} && !${query(back)}`);
  await click(firstChat + ':nth-child(2)');
  await capture('conversation', composer);
  await click(firstChat);
  console.log('Checking local send and echo');
  await waitFor(`${query(firstChat)}?.getAttribute('aria-current') === 'true' && ${query(composer)}`);
  await page.executeJavaScript(`${query(composer)}.focus()`);
  console.log('Checking mention selection, send and profile');
  const message = 'See you on Saturday! River';
  const option = '[role="option"][aria-label="Mention River Park"]';
  // A runner can focus the textarea without activating the window. Suggestions
  // only appear in the foreground, so emulate focus for this interaction.
  page.debugger.attach('1.3');
  try {
    await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.executeJavaScript(`${query(composer)}.focus()`);
    await waitFor(`document.visibilityState === 'visible' && document.hasFocus() && document.activeElement === ${query(composer)}`);
    const typed = 'See you on Saturday! @ri';
    for (const text of typed) {
      await page.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'char', text });
    }
    await waitFor(`${query(composer)}.value === ${JSON.stringify(typed)} && ${query(composer)}.selectionStart === ${typed.length}`);
    await waitFor(query(option));
    await click(option);
    await waitFor(`${query(composer)}.value === ${JSON.stringify(message + ' ')} && !${query(option)}`);
  } finally { page.debugger.detach(); }
  const send = 'button[aria-label="Send"]:enabled';
  await waitFor(query(send));
  await click(send);
  await waitFor(`Array.from(document.querySelectorAll('[role="log"] .chat-text'))
    .filter(el => el.textContent === ${JSON.stringify(message)}).length === 2`);
  await waitFor('document.querySelectorAll(".chat-mention").length === 2');
  await click('.chat-mention');
  await waitFor(`${query('dialog.chat-member[open]')}?.ariaLabel === 'River Park'`);
  await page.executeJavaScript(`${query('dialog.chat-member')}.requestClose()`);
  await waitFor(`!${query('dialog.chat-member')}`);
  win.setContentSize(540, 620);
  await capture('compact', '.win-inbox.rail ' + composer);
  win.setContentSize(380, 620);
  await waitFor(query(back + ' .win-badge'));
  await click(back);
  await capture('compact-list', firstChat);
  await click(firstChat);
  await capture('compact-chat', back);
  console.log('Checking profile navigation preserves the thread and draft');
  await page.executeJavaScript(`${query(composer)}.focus()`);
  await page.insertText('Draft');
  await click('.chat-person');
  await waitFor(`${query('.win-peer-profile')} && ${query('.chat-scroll')}?.inert && !${query('dialog[open]')}`);
  await click('.win-peer-profile button[aria-label="Back to chat"]');
  await waitFor(`!${query('.win-peer-profile')} && ${query(composer)}?.value === 'Draft' && !${query('.chat-scroll')}.inert`);
  await page.executeJavaScript(`${query(composer)}.select()`);
  page.delete();
  await waitFor(`${query(composer)}?.value === '' && !document.activeViewTransition`);

  console.log('Checking an outside click cancels deletion without opening the profile underneath');
  const count = await page.executeJavaScript(`(() => {
    const bubbles = document.querySelectorAll('.chat-bubble');
    const last = bubbles[bubbles.length - 1];
    const rect = last.getBoundingClientRect();
    last.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, button: 2, clientX: rect.right - 4, clientY: rect.bottom - 6,
    }));
    return bubbles.length;
  })()`);
  await waitFor(query('.chat-delete'));
  await click('.chat-delete');
  await waitFor(query('.chat-confirm[open]'));
  const point = await page.executeJavaScript(`(() => {
    const r = ${query('.chat-person')}.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  page.debugger.attach('1.3');
  try {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  } finally { page.debugger.detach(); }
  await waitFor(`!${query('dialog[open]')} && !${query('.win-peer-profile')} &&
    document.querySelectorAll('.chat-bubble').length === ${count}`);
  console.log('Checking chat toolbar hit targets and arrow cursor');
  const cursorError = await page.executeJavaScript(`(() => {
    const buttons = document.querySelectorAll('.chat-head button');
    if (!buttons.length) return 'Missing chat toolbar';
    for (const button of buttons) {
      const { x, y, width, height } = button.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      if (!button.contains(hit) || getComputedStyle(hit).cursor !== 'default') {
        return 'Unexpected chat toolbar cursor on ' + (button.title || button.ariaLabel);
      }
    }
  })()`);
  if (cursorError) throw new Error(cursorError);
  // Right-clicking a word must leave the native Copy menu available.
  const rangePreserved = await page.executeJavaScript(`(() => {
    const text = Array.from(document.querySelectorAll('.chat-text')).at(-1);
    const range = window.getSelection();
    range.setBaseAndExtent(text.firstChild, 0, text.firstChild, 3);
    const native = text.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
    const selected = range.toString();
    range.removeAllRanges();
    return native && selected === 'See';
  })()`);
  if (!rangePreserved) throw new Error('Message actions intercepted a selected word');
  console.log('Checking photo selection, dismissal and draft preservation');
  await page.executeJavaScript(`(async () => {
    const input = ${query('.chat-compose input[type=file]')};
    const files = new DataTransfer();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    for (const color of ['teal', 'royalblue', 'coral']) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (color === 'royalblue') {
        ctx.clearRect(0, 0, 2, 1);
        ctx.globalAlpha = 0.5;
        ctx.fillRect(1, 0, 1, 1);
        ctx.globalAlpha = 1;
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      files.items.add(new File([blob], color + '.png', {type:'image/png'}));
    }
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(`document.querySelectorAll('.chat-strip img').length === 3 && ${query(send)}`);
  const fillComposer = async text => {
    await page.executeJavaScript(`(() => {
      const field = ${query(composer)};
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    })()`);
    await waitFor(`${query(composer)}?.value === ${JSON.stringify(text)}`);
  };
  await fillComposer('Shared album caption');
  console.log('Checking individual and batch thumbnail edits, keyboard, backdrop and caption focus');
  const previewFirst = 'button[aria-label="Preview photo 1"]';
  const highQuality = '.draft-quality[open] input[value="high"]';
  const scope = '.draft-quality-scope input[type=checkbox]';
  const expectQuality = labels => waitFor(`!${query('.draft-quality[open]')} &&
    Array.from(document.querySelectorAll('.draft-thumb-preview'), b => b.getAttribute('aria-description')).join() === ${JSON.stringify(labels)} &&
    ${query('.chat-strip')}?.nextElementSibling?.classList.contains('chat-caption') &&
    document.activeElement === ${query(composer)} && ${query(composer)}.value === 'Shared album caption'`);
  function press(keyCode) {
    page.sendInputEvent({ type: 'keyDown', keyCode });
    page.sendInputEvent({ type: 'keyUp', keyCode });
  }
  const defaults = 'Standard,Standard,Standard';
  await expectQuality(defaults);
  await click(previewFirst);
  await waitFor(`${query(scope)}?.checked === false && ${query(scope)}.labels[0].textContent.includes('Apply to all 3')`);
  await click(scope);
  await click(highQuality);
  for (const type of ['mouseDown', 'mouseUp']) {
    page.sendInputEvent({ type, x: 5, y: 160, button: 'left', clickCount: 1 });
  }
  await expectQuality(defaults);
  await click(previewFirst);
  await waitFor(`${query(scope)}?.checked === false && document.activeElement === ${query('.draft-quality input:checked')}`);
  press('Down');
  await waitFor(`${query(highQuality)}?.checked`);
  press('Enter');
  await expectQuality('High,Standard,Standard');
  await click(previewFirst);
  await waitFor(`${query(highQuality)}?.checked`);
  press('Tab');
  await waitFor(`document.activeElement === ${query(scope)}`);
  press('Space');
  await waitFor(`${query(scope)}.checked && ${query(highQuality)}.checked`);
  press('Escape');
  await expectQuality('High,Standard,Standard');
  await click(previewFirst);
  await waitFor(`${query(scope)}?.checked === false`);
  await click(scope);
  await click('button[aria-label="Apply quality"]');
  await expectQuality('High,High,High');
  await click(send);
  await waitFor(`document.querySelectorAll('.chat-stack').length === 2`);
  await fillComposer('Keep this draft');
  const album = '.chat-row[data-mine=false] ';
  await click(album + 'button[aria-label="Next photo"]');
  await waitFor(`${query(album + '.chat-page-count')}?.textContent === '2 / 3'`);
  const photo = query(album + '.chat-slide:not([inert]) .chat-photo img');
  await waitFor(`${photo}?.naturalWidth`);
  const alpha = await page.executeJavaScript(`(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(${photo}, 0, 0);
    const pixels = ctx.getImageData(0, 0, 3, 1).data;
    return [pixels[3], pixels[7], pixels[11]];
  })()`);
  if (alpha[0] !== 0 || Math.abs(alpha[1] - 128) > 1 || alpha[2] !== 255) {
    throw new Error('Album photo transparency lost in transcript');
  }
  console.log('Checking the shared caption on slide two cannot delete or copy a hidden photo');
  await page.executeJavaScript(`${query(album + '.chat-group[data-stack] .chat-text')}.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'F10', shiftKey: true, bubbles: true}))`);
  await waitFor(`${query('.chat-select-album')} && !${query('.chat-delete')} &&
    !${query('dialog.chat-menu[open] .chat-actions')}.textContent.includes('Copy photo')`);
  await click('.chat-quick button');
  await waitFor(query(album + 'button[aria-label^="Caption · "]'));
  const albumMenu = () => page.executeJavaScript(`${query(album + '.chat-group[data-stack] .chat-bubble')}.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'F10', shiftKey: true, bubbles: true}))`);
  await albumMenu();
  await waitFor(`${query('.chat-select-album')} && ${query('.chat-delete')} &&
    ${query('dialog.chat-menu[open] .chat-actions')}.textContent.includes('Copy photo') && !${query('.chat-quick [aria-pressed=true]')}`);
  // Selection hides the editor but reserves its height to keep the transcript still.
  const editor = query(composer);
  const editorHeight = await page.executeJavaScript(`${editor}.offsetHeight`);
  if (!editorHeight) throw new Error('Missing composer before selection');
  await click('.chat-select');
  const gutter = album + '.chat-row-check[aria-label="Select all 3 items"]';
  const tiles = album + '.chat-select-grid button[role=checkbox]';
  await waitFor(`document.querySelectorAll('${tiles}')[1]?.ariaChecked === 'true' &&
    ${query(gutter)}?.ariaChecked === 'false' && ${editor}?.offsetHeight === ${editorHeight} &&
    getComputedStyle(${editor}).visibility === 'hidden'`);
  if (await page.executeJavaScript(`${editor}.focus(); document.activeElement === ${editor}`)) {
    throw new Error('Hidden composer accepted focus during selection');
  }
  await click(gutter);
  await waitFor(`document.querySelectorAll('${tiles}[aria-checked=true]').length === 3`);
  await capture('album-selection', '.chat-select-head');
  await click('button[aria-label="Delete selected messages"]');
  await waitFor(query('.chat-confirm[open]'));
  await page.executeJavaScript(`Array.from(document.querySelectorAll('.chat-confirm[open] button'))
    .find(button => button.textContent.trim() === 'Cancel').click()`);
  await click(gutter);
  await waitFor(`document.querySelectorAll('.chat-select-actions button:disabled').length === 3`);
  await waitFor(`!${query('dialog[open]')}`);
  await page.executeJavaScript("document.body.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))");
  await capture('album-return', '.chat-pane:not([data-selecting])');
  await waitFor(`${editor}?.value === 'Keep this draft' && ${editor}.offsetHeight === ${editorHeight} &&
    ${editor}.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
    ${query(album + '.chat-page-count')}?.textContent === '2 / 3'`);
  win.setContentSize(960, 680);
  await waitFor(`innerWidth > 800 && !${query(back)}`);
  await albumMenu();
  await waitFor(query('.chat-select-album'));
  await click('.chat-select-album');
  await waitFor(`${query(gutter)}?.ariaChecked === 'true'`);
  await click(tiles);
  await waitFor(`document.querySelectorAll('${tiles}[aria-checked=true]').length === 2`);
  await capture('album-partial', '.chat-select-head');
  await click('button[aria-label="Delete selected messages"]');
  await waitFor(query('.chat-confirm[open] .danger'));
  await click('.chat-confirm .danger');
  await waitFor(`!${query('.chat-select-head')} && !${query(album + '.chat-stack')} &&
    ${query(album + '.chat-photo')} && ${query(composer)}?.value === 'Keep this draft'`);
  win.setContentSize(380, 620);
  await waitFor(query(back));
  console.log('Checking scoped search, global results and return to selection');
  await click('button[aria-label="Search this chat"]');
  await waitFor(query('.win-search input:focus'));
  await page.insertText('pier');
  await waitFor(query('.chat-row[data-search-hit] .chat-text mark'));
  await click('.win-chat-nav button[aria-expanded=false]');
  await waitFor(`document.querySelectorAll('.win-result mark').length === 1`);
  await click('button[aria-label="Search all chats"]');
  await waitFor(`document.querySelectorAll('.win-result mark').length === 2`);
  for (const key of ['ArrowDown', 'Enter']) {
    await page.executeJavaScript(`${query('.win-search input')}.dispatchEvent(
      new KeyboardEvent('keydown', { key: '${key}', bubbles: true }))`);
  }
  await waitFor(`${query('.chat-person strong')}?.textContent === 'Jo Bennett'`);
  await waitFor(`${query(back)}?.ariaLabel === 'Back to search results' && !${query(back + ' .win-badge')}`);
  await click(back);
  await waitFor(`${query('.win-search input')}?.value === 'pier' &&
    ${query('.win-result[aria-current=true] bdi')}?.textContent === 'Jo Bennett'`);
  if (linux) {
    const probe = await require('./linux-video.cjs').probe();
    if (!probe.send || !probe.receive) throw new Error('Linux sandboxed H.264 loopback failed');
    console.log('Verified Linux sandboxed H.264 loopback');
  }
  console.log('Pepper smoke test passed');
  app.exit(0);
}

if (!smoke && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const link = shell.invitation(argv);
    if (link && pending.length < 8) pending.push(link);
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    deliverInvitation();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start).catch(error => {
    if (smoke) console.error(error);
    fail('Pepper startup or smoke test failed');
  });
}
