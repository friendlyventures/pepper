'use strict';

// Dedicated synthetic test for an unprivileged Linux CI VM under Xvfb.
// No network, account renderer, microphone, portal or hardware camera.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, Menu, session } = require('electron');
const video = require('../electron/linux-video.cjs');

assert.equal(process.platform, 'linux');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pepper-camera-'));
const y4m = path.join(home, 'motion.y4m');
const plane = 320 * 240;
const frames = Array.from({ length: 30 }, (_, index) => {
  const [y, u, v] = index < 15 ? [81, 90, 240] : [145, 54, 34];
  const luma = Buffer.alloc(plane, y);
  for (let row = 0; row < 240; row++) {
    const left = row * 320 + 10 * index;
    luma.fill(200, left, left + 20);
  }
  return Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc(plane / 4, u), Buffer.alloc(plane / 4, v)]);
});
fs.writeFileSync(y4m, Buffer.concat([Buffer.from('YUV4MPEG2 W320 H240 F15:1 Ip A1:1 C420\n'), ...frames]));
app.setPath('userData', home);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-video-capture', y4m);
require('../electron/content.cjs').register();

async function wait(check, message) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail(message);
}

async function run() {
  Menu.setApplicationMenu(null);
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !request.url.startsWith('data:') }));
  assert.equal(app.commandLine.getSwitchValue('use-file-for-fake-video-capture'), y4m);
  assert.equal(app.commandLine.hasSwitch('use-fake-device-for-media-stream'), true);
  const win = new BrowserWindow({ width: 540, height: 440, webPreferences: { sandbox: true } });
  await win.loadURL('data:text/html,<title>Video test</title>');
  win.focus();
  await wait(() => win.isFocused(), 'Test window did not receive focus');
  const proof = await video.probe();
  assert.equal(proof.send && proof.receive, true, 'Synthetic encoder or decoder unavailable');
  assert.equal(proof.camera, true, 'No synthetic camera');
  const faults = [];
  let received = 0;
  let lastStamp = -1;
  let changed = 0, previous;
  const media = video.create({
    window: win, keyframe() { media.forceKeyFrame(); },
    send(meta, data) {
      assert.ok(meta.timestamp > lastStamp && data.length > 0);
      lastStamp = meta.timestamp;
      if (previous && !previous.equals(data)) changed++;
      previous = data;
      received++;
      media.frame(meta, data);
      return true;
    },
    fault(kind) { faults.push(kind); },
  });
  const rect = { x: 15, y: 20, width: 480, height: 320, zoom: 1, panX: 0, panY: 0,
    preview: { x: 350, y: 165, width: 100, height: 130 } };
  const keep = setInterval(() => media.scene(rect), 500);
  try {
    assert.equal(await media.acquire('camera'), true, 'Camera acquire');
    assert.equal(received, 0);
    media.remote(1);
    assert.equal(media.scene(rect), true);
    assert.equal(media.start('camera'), true);
    await wait(() => received > 2, 'No Annex B frames');
    const [display, camera] = win.contentView.children;
    assert.ok(camera && display);
    assert.notEqual(display.webContents.getOSProcessId(), camera.webContents.getOSProcessId());
    assert.notEqual(win.webContents.getOSProcessId(), camera.webContents.getOSProcessId());
    // A fresh timestamp on a stale frame is insufficient. Both native
    // surfaces must change colour repeatedly through the end of the run.
    const states = [camera, display].map(view => ({ view, colour: '', flips: 0, at: 0 }));
    const start = performance.now();
    let checked = 0, before = 0;
    while (performance.now() - start < 10000) {
      await delay(180);
      for (const state of states) {
        const image = await state.view.webContents.capturePage();
        if (image.isEmpty()) continue;
        const [b, g, r] = image.resize({ width: 1, height: 1 }).toBitmap();
        const colour = r > 160 && g < 90 && b < 90 ? 'red' : g > 160 && r < 90 && b < 90 ? 'green' : '';
        if (colour && state.colour !== colour) {
          if (state.colour) state.flips++;
          state.colour = colour;
          state.at = performance.now();
        }
      }
      const now = performance.now();
      if (now - checked > 2000 && checked) {
        assert.ok(changed - before >= 5, 'Encoded camera stopped changing');
        before = changed;
        checked = now;
      }
      checked ||= now;
      for (const state of states) assert.ok(now - (state.at || start) < 2700, 'Frozen camera surface');
    }
    console.log('Camera packets / changed / preview flips / remote flips:', received, changed, ...states.map(s => s.flips));
    assert.ok(states.every(s => s.flips >= 7));
    assert.ok(changed >= 40);
    assert.equal(camera.getBounds().x, 365);
    media.scene({ ...rect, preview: { ...rect.preview, x: 20 } });
    assert.equal(camera.getBounds().x, 35);
    assert.deepEqual(faults, []);
    media.stop();
    assert.equal(win.contentView.children.length, 1);
    assert.equal(win.contentView.children[0], display);
    media.remote(0);
    assert.equal(win.contentView.children.length, 0);
    console.log('Synthetic Linux camera, H.264 sandbox presentation, preview move and teardown passed');
  } finally {
    clearInterval(keep);
    media.close();
    win.destroy();
  }
}

app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
