'use strict';

// Only the dedicated, blank Xvfb instance in a GitHub-hosted VM may be
// captured. Never inspect sources from an existing login session.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, Menu, session } = require('electron');
const video = require('../electron/linux-video.cjs');
const exec = promisify(execFile);

assert.equal(process.platform, 'linux');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.XDG_SESSION_TYPE, 'x11');
assert.ok(!process.env.WAYLAND_DISPLAY);
assert.match(process.env.DISPLAY, /^:\d+$/);
assert.match(process.env.XAUTHORITY, /^\/tmp\/xvfb-run\.[^/]+\/Xauthority$/);
const pid = fs.readFileSync('/tmp/.X' + process.env.DISPLAY.slice(1) + '-lock', 'utf8').trim();
assert.match(pid, /^\d+$/);
assert.equal(fs.realpathSync('/proc/' + pid + '/exe'), '/usr/bin/Xvfb');
const command = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
assert.ok(command.includes(process.env.DISPLAY) && command.includes(process.env.XAUTHORITY));

const title = 'Pepper synthetic X11 window';
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pepper-share-')));
app.commandLine.appendSwitch('disable-background-networking');
require('../electron/content.cjs').register();

async function wait(test, message) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await test()) return;
    await delay(100);
  }
  assert.fail(message);
}

async function launch(target) {
  Menu.setApplicationMenu(null);
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !request.url.startsWith('data:') }));
  const win = new BrowserWindow({
    x: target ? 620 : 40, y: 40, width: 500, height: 400,
    title: target ? title : 'Pepper synthetic viewer',
    webPreferences: { sandbox: true, backgroundThrottling: false },
  });
  await win.loadURL('data:text/html,<title>' + (target ? title : 'Viewer') + '</title><body></body>');
  if (target) {
    await win.webContents.executeJavaScript(`{
      let phase = false;
      setInterval(() => { document.body.style.background = (phase = !phase) ? 'red' : 'lime'; }, 700);
    }`);
    console.log('Synthetic source ready');
    return;
  }

  // Keep the source outside the Electron process so the OS offers it as
  // an ordinary external window, separate from the receiving surface.
  const source = spawn(process.execPath, [__filename, '--source'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let ready = false;
  source.stdout.on('data', bytes => { if (bytes.includes('Synthetic source ready')) ready = true; });
  let opened, packets = 0;
  const faults = [];
  const media = video.create({
    window: win, keyframe() { media.forceKeyFrame(); },
    send(meta, bytes) {
      assert.equal(meta.kind, 2);
      packets++;
      media.frame(meta, bytes);
      return true;
    },
    fault(kind) { faults.push(kind); },
  });

  // Observe menu order, then exercise the real popup through trusted X11
  // input. Do not call a menu callback or substitute a source token.
  const build = Menu.buildFromTemplate.bind(Menu);
  Menu.buildFromTemplate = items => {
    const menu = build(items);
    if (items[0]?.label === 'Share with your caller') {
      const choices = menu.items.filter(item => item.enabled && item.type !== 'separator');
      opened = choices.findIndex(item => item.label.includes(title));
    }
    return menu;
  };
  async function choose(cancel) {
    win.focus();
    await wait(() => win.isFocused(), 'Could not focus synthetic viewer');
    opened = undefined;
    const task = media.acquire('screen');
    await wait(() => opened !== undefined, 'Native selection menu missing');
    assert.ok(opened >= 0, 'Synthetic target missing from menu');
    await delay(300);
    const keys = cancel ? ['Escape'] : ['Home', ...Array(opened).fill('Down'), 'Return'];
    await exec('xdotool', ['key', '--delay', '100', ...keys]);
    return task;
  }

  const rect = { x: 10, y: 10, width: 440, height: 300, zoom: 1, panX: 0, panY: 0 };
  const renew = setInterval(() => media.scene(rect), 500);
  try {
    await wait(() => ready, 'Synthetic target did not launch');
    await delay(500);
    assert.equal(await choose(true), false, 'Dismissed picker granted capture');
    assert.equal(packets, 0);
    console.log('Verified X11 cancellation');
    assert.equal(await choose(false), true, 'Selected window was not granted');
    assert.equal(packets, 0);
    media.remote(2);
    media.scene(rect);
    assert.equal(media.start('screen'), true);
    await wait(() => packets >= 2, 'Missing screen frames');
    const [display] = win.contentView.children;
    let prior, flips = 0;
    const start = performance.now();
    while (performance.now() - start < 5500) {
      await delay(180);
      const image = await display.webContents.capturePage();
      if (image.isEmpty()) continue;
      const [b, g, r] = image.resize({ width: 1, height: 1 }).toBitmap();
      const value = b < 90 && r > 140 && g < 90 ? 'red' : b < 90 && g > 140 && r < 90 ? 'green' : null;
      if (value && value !== prior) {
        if (prior) flips++;
        prior = value;
      }
    }
    console.log('X11 frames / colour changes', packets, flips);
    assert.ok(flips >= 5, 'Remote view did not reproduce the changing screen');
    assert.deepEqual(faults, []);
    source.kill();
    await wait(() => faults.includes('screen'), 'Closing the source did not revoke capture');
    const stopped = packets;
    media.forceKeyFrame();
    await delay(800);
    assert.equal(packets, stopped);
    console.log('Verified X11 native selection, moving pixels and source revocation');
  } finally {
    clearInterval(renew);
    media.close();
    source.kill();
    win.destroy();
  }
}

app.whenReady().then(async () => {
  const target = process.argv.includes('--source');
  await launch(target);
  if (!target) app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
