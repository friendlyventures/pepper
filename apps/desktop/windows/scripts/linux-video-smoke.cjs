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
const y4m = path.join(home, 'red.y4m');
const plane = 320 * 240;
const frame = Buffer.concat([Buffer.from('FRAME\n'), Buffer.alloc(plane, 81),
  Buffer.alloc(plane / 4, 90), Buffer.alloc(plane / 4, 240)]);
fs.writeFileSync(y4m, Buffer.concat([Buffer.from('YUV4MPEG2 W320 H240 F15:1 Ip A1:1 C420\n'), ...Array(15).fill(frame)]));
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
  const media = video.create({
    window: win, keyframe() { media.forceKeyFrame(); },
    send(meta, data) {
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
    for (const surface of [camera, display]) {
      await wait(async () => {
        const image = await surface.webContents.capturePage();
        if (image.isEmpty()) return false;
        const [b, g, r] = image.resize({ width: 1, height: 1 }).toBitmap();
        return r > 175 && b < 60 && g < 60;
      }, 'Expected red capture and isolated decode surfaces');
    }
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
