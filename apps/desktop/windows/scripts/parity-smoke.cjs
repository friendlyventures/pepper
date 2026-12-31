'use strict';
// node scripts/parity-smoke.cjs [scenario-file|all [case ...]]
// Build the fixtures separately, with the product Vite config. Neither the
// fixture bundle nor the disposable Chromium profile can reach the installer.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const project = path.join(__dirname, '..');

async function run() {
  const [group, ...ids] = process.argv.slice(2);
  const liveMap = group === 'location' && ids[0] === '--live-map';
  if (group && !/^[\w-]+$/.test(group)) throw new Error('Expected a scenario name such as shell');
  const temp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || require('node:os').tmpdir(), 'pepper-smoke-'));
  const buildDir = path.join(temp, 'build');
  try {
    const { build } = await import('vite');
    await build({
      root: project, publicDir: false, logLevel: 'error', base: liveMap ? '/' : './',
      build: { outDir: buildDir, rolldownOptions: { input: path.join(__dirname, 'parity/index.html') } },
      // Only compile the requested group while other scenarios are under development.
      plugins: group && group !== 'all' ? [{
        name: 'parity-group', enforce: 'pre',
        transform(code, id) {
          if (id.endsWith('/scripts/parity/index.ts')) return code.replace('./*.tsx', './' + group + '.tsx');
        },
      }] : [],
    });
    const args = liveMap ? [require.resolve('./map-smoke.cjs'), temp] : [__filename, temp, ...ids];
    require('node:child_process').execFileSync(require('electron'), args, {
      cwd: project, stdio: 'inherit', timeout: 540_000,
    });
  } finally {
    for (const name of ['build', 'profile']) fs.rmSync(path.join(temp, name), { recursive: true, force: true, maxRetries: 4 });
  }
}

// Window sizes follow the desktop reference gallery. Named extras use a
// width suffix. Screens include the app content and omit platform chrome.
function viewport(id) {
  const n = Number(id);
  if (n === 2 || n === 104 || id.endsWith('-540')) return [540, 630];
  if (n >= 134 && n <= 140) return [n <= 136 ? 375 : 930, 740];
  if (n === 112) return [375, 630];
  const compact = [1, 4, 43, 70, 95, 103].includes(n)
    || (n >= 6 && n <= 12) || (n >= 34 && n <= 37) || (n >= 44 && n <= 50)
    || (n >= 20 && n <= 33 && !(n % 2)) || (n >= 58 && n <= 67 && !(n % 2))
    || (n >= 72 && n <= 87 && !(n % 2)) || (n >= 89 && n <= 94 && n % 2)
    || (n >= 97 && n <= 102 && n % 2) || (n >= 107 && n <= 110 && n % 2)
    || (n >= 113 && n <= 116 && n % 2) || (n >= 118 && n <= 133 && !(n % 2));
  return compact || id.endsWith('-375') ? [375, 540] : [930, 630];
}

async function capture() {
  const { app, BrowserWindow } = require('electron');
  const [temp, ...filter] = process.argv.slice(2);
  const output = path.join(temp, 'screenshots', 'parity');
  fs.mkdirSync(output, { recursive: true });
  console.log('Parity captures:', output);
  const profile = path.join(temp, 'profile');
  fs.mkdirSync(profile);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  // A hosted Windows runner has no interactive accelerated display. Keep
  // its compositor visible for Chromium's frame acknowledgements and test
  // the same CSS material used on PCs without WebGL. Local runs keep WebGL.
  const hosted = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
  if (hosted) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  }
  await app.whenReady();
  const win = new BrowserWindow({
    show: hosted, width: 930, height: 630, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const page = win.webContents;
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.session.setPermissionRequestHandler((_, __, done) => done(false));
  page.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_, done) => done({ cancel: true }));
  const entry = path.join(temp, 'build/scripts/parity/index.html');
  const cdp = (name, params) => page.debugger.sendCommand(name, params);
  const errors = [];
  await page.loadURL('about:blank');
  page.debugger.attach();
  page.debugger.on('message', (_, method, args) => {
    if (method === 'Runtime.exceptionThrown') {
      const detail = args.exceptionDetails;
      errors.push(detail.exception?.description || detail.text);
    }
  });
  await cdp('Runtime.enable');
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.loadFile(entry);
  const cases = await page.executeJavaScript('window.parityCases');
  if (!cases?.length) throw new Error(errors[0] || 'No parity cases found');
  const ids = filter.length ? filter : cases;
  const frames = ids.map(id => ({ id, name: id, size: viewport(id), scale: 1 }));
  // The Mac gallery reference is full-screen. Keep both originating window
  // sizes and also verify layout at the reference's full display size.
  if (ids.includes('17')) frames.push({ id: '17', name: 'gallery-1080', size: [1920, 1080], scale: 1 });
  if (!filter.length && ['1', '2', '3'].every(id => cases.includes(id))) {
    // Exercise both edges of the single / rail / split layout breakpoints.
    for (const width of [540, 375, 439, 440, 679, 680, 930]) {
      for (const scale of [1, 1.25, 1.5, 2]) {
        const id = width < 440 ? '1' : width < 680 ? '2' : '3';
        frames.push({ id, name: 'scale-' + width + '-' + scale * 100, size: [width, 630], scale });
      }
    }
  }
  const failed = [];
  for (const { id, name, size: [width, height], scale } of frames) {
    if (!cases.includes(id) || !/^[\w-]+$/.test(id)) throw new Error('Invalid parity case ' + id);
    console.log('Capturing', name, width, height, scale);
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    await cdp('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-color-scheme', value: id === '5' || id.endsWith('-dark') ? 'dark' : 'light' },
    ] });
    await page.loadFile(entry, { query: { id } });
    await page.executeJavaScript('document.fonts.ready.then(() => true)');
    await delay(800);
    if (id.startsWith('new-message-')) await page.executeJavaScript(`(() => {
      const sheet = document.querySelector('dialog[open][aria-label="New message"]');
      const list = sheet?.querySelector('.win-center');
      const title = sheet?.querySelector('h1');
      const search = sheet?.querySelector('input[aria-label="Search contacts"]');
      if (!title || !search || document.activeElement !== search || !list || list.scrollTop !== 0 ||
          title.getBoundingClientRect().top < sheet.getBoundingClientRect().top) throw Error('Clipped or unfocused New message');
      const fixed = search.getBoundingClientRect().top;
      list.scrollTop = list.scrollHeight;
      if (!list.scrollTop || search.getBoundingClientRect().top !== fixed) throw Error('Search moved with recipients');
      list.scrollTop = 0;
    })()`);
    if (id.startsWith('settings-nav-')) await page.executeJavaScript('window.verifySettings()');
    if (id.startsWith('network-')) await page.executeJavaScript('window.verifyNetwork()');
    if (id.startsWith('sidebar-')) await page.executeJavaScript('window.verifySidebar()');
    if (id.startsWith('calls-')) await page.executeJavaScript('window.verifyCalls()');
    const result = await page.executeJavaScript(`({
      content: !!document.querySelector('.win-app > *, dialog[open]'),
      // The transcript stays mounted underneath group details. Compare the
      // actual hit targets, including compact and split sidebar layouts.
      groupNavStable: Array.from(document.querySelectorAll('.win-peer-profile:not([inert]) .win-group-overview')).every(header => {
        const chat = header.closest('.chat-pane').querySelector('.chat-head');
        if (!chat) return true;
        function aligned(source, target) {
          if (!source) return true;
          if (!target) return false;
          const a = source.getBoundingClientRect(), b = target.getBoundingClientRect();
          return ['x','y','width','height'].every(key => a[key] === b[key]);
        }
        return aligned(chat.querySelector('.chat-back'), header.querySelector(':scope > button')) &&
          aligned(chat.querySelector('.chat-find'), header.querySelector('.chat-find'));
      }),
      glass: document.querySelectorAll('.win-glass-layer').length,
      rendered: document.querySelectorAll('.win-glass-layer[data-ready]').length,
    })`);
    if (result.glass) console.log('Glass layers drawn', name, result.rendered, 'of', result.glass);
    if (!result.content) errors.push('Empty parity screen');
    if (!result.groupNavStable) errors.push('Group details moved the chat navigation controls');
    if (errors.length) {
      // Still collect the rest of the gallery to diagnose independent failures.
      console.error('Failed capture', name, errors.splice(0).join('\n'));
      failed.push(name);
    }
    const timeout = setTimeout(() => {
      console.error('No compositor frame for', name);
      app.exit(1);
    }, 20_000);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    clearTimeout(timeout);
    const png = Buffer.from(data, 'base64');
    if (Math.abs(png.readUInt32BE(16) - width * scale) > 1 || Math.abs(png.readUInt32BE(20) - height * scale) > 1) {
      throw new Error('Unexpected image size for ' + name);
    }
    fs.writeFileSync(path.join(output, name + '.png'), png);
  }
  if (failed.length) throw new Error('Invalid parity screens: ' + failed.join(', '));
  console.log('Captured', frames.length, 'desktop screens');
}

if (process.versions.electron) {
  const { app } = require('electron');
  capture().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
} else {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}
