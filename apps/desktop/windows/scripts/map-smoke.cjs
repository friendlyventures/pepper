'use strict';
// Opt-in network check. Only synthetic locations, with the same origin,
// CSP and navigation restrictions as the packaged renderer.
const { app, BrowserWindow, nativeTheme, protocol } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const content = require('../electron/content.cjs');
const { appURL } = require('../electron/shell.cjs');

const temp = process.argv[2];
const build = path.join(temp, 'build');
const profile = path.join(temp, 'profile');
const output = path.join(temp, 'screenshots', 'maps');
fs.mkdirSync(profile);
fs.mkdirSync(output, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', profile);
content.register();
if (process.env.GITHUB_ACTIONS === 'true') app.commandLine.appendSwitch('use-angle', 'swiftshader');

async function verify() {
  protocol.handle('pepper-app', request => content.serve(request, build));
  const win = new BrowserWindow({
    width: 375, height: 540, useContentSize: true, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const page = win.webContents;
  await page.loadURL('about:blank');
  content.protect(page);
  page.debugger.attach();
  const cdp = (method, params) => page.debugger.sendCommand(method, params);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  page.session.setPermissionRequestHandler((_, __, done) => done(false));
  let requests = 0;
  page.session.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_, done) => {
    requests++;
    done({});
  });
  const js = expression => page.executeJavaScript(expression);
  const composer = 'document.querySelector(\'textarea[aria-label="Message"]\')';
  const html = fs.readFileSync(path.join(build, 'scripts/parity/index.html'), 'utf8');
  for (const [theme, width, height, index] of [['light', 375, 540, 0], ['dark', 930, 630, 1]]) {
    fs.writeFileSync(path.join(build, 'index.html'), html.replace('<html ', '<html data-window-hidden data-scenario="location-375" '));
    win.setContentSize(width, height);
    nativeTheme.themeSource = theme;
    requests = 0;
    await win.loadURL(appURL);
    await delay(800);
    assert.equal(requests, 0, 'A hidden chat contacted the map service');
    await js(`document.documentElement.removeAttribute('data-window-hidden');
      document.dispatchEvent(new Event('pepper-window-visibility'))`);
    for (let i = 0; i < 180; i++) {
      if (await js("document.querySelectorAll('.chat-location-art iframe[inert]').length === 2 && !document.querySelector('.chat-location-art .win-location-placeholder')")) break;
      await delay(100);
    }
    const previews = [...page.mainFrame.frames];
    assert.equal(previews.length, 2);
    const positions = await Promise.all(previews.map(async frame => {
      assert.equal(frame.url, 'https://maps.peppermessenger.com/');
      return frame.executeJavaScript('[pin.coordinate.latitude, pin.coordinate.longitude]');
    }));
    assert.deepEqual(positions.toSorted(), [[51.5007, -0.1246], [51.5072, -0.1276]]);
    const live = previews[positions.findIndex(([lat]) => lat === 51.5007)];
    await js(composer + '.focus()');
    await cdp('Input.insertText', { text: 'Meet at the park' });
    await delay(3500);
    fs.writeFileSync(path.join(output, theme + '-cards.png'), (await page.capturePage()).toPNG());
    const top = await js("document.querySelector('.chat-location-card').getBoundingClientRect().top");
    await js("window.dispatchEvent(new Event('move-live-pin'))");
    await delay(1200);
    assert.ok(await live.executeJavaScript('pin.coordinate.latitude === 51.508 && Math.abs(map.center.longitude + 0.122) < 0.00001'));
    const key = { code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 };
    await js(`document.querySelectorAll('.chat-location')[${index}].focus()`);
    await cdp('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: '\r' });
    await cdp('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
    await delay(200);
    assert.ok(await js("!!document.querySelector('dialog.win-location-viewer[open]')"));
    for (let i = 0; i < 180; i++) {
      if (await js("!!document.querySelector('.win-location-map iframe:not([inert])')")) break;
      await delay(100);
    }
    const frame = page.mainFrame.frames.find(item => !previews.includes(item));
    assert.ok(frame, 'MapKit failed to load');
    const inspect = expression => frame.executeJavaScript(expression);
    assert.ok(await inspect("typeof pepper === 'undefined' && typeof require === 'undefined'"));
    assert.ok(await inspect(`map.annotations.includes(pin) && Math.abs(pin.coordinate.latitude - ${index ? 51.508 : 51.5072}) < 0.00001`));
    await delay(5000);
    fs.writeFileSync(path.join(output, theme + '.png'), (await page.capturePage()).toPNG());
    await inspect("document.getElementById('map').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}))");
    await delay(500);
    assert.ok(await inspect('Math.abs(map.center.longitude - pin.coordinate.longitude) > 0.0001'));
    await js(`document.querySelector('.win-location-viewer [aria-label="Center on pin"]').click()`);
    await delay(1200);
    assert.ok(await inspect('Math.abs(map.center.longitude - pin.coordinate.longitude) < 0.00001'));
    await inspect("window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))");
    await delay(300);
    assert.ok(await js("!document.querySelector('dialog.win-location-viewer')"));
    assert.equal(await js(composer + '.value'), 'Meet at the park');
    assert.equal(await js("document.querySelector('.chat-location-card').getBoundingClientRect().top"), top);
    await js("document.querySelector('.chat-location-card').style.transform = 'translateY(-200vh)'");
    await delay(250);
    assert.equal(page.mainFrame.frames.length, 1, 'Offscreen preview kept its browsing context');
    await js(`document.documentElement.setAttribute('data-window-hidden', '');
      document.dispatchEvent(new Event('pepper-window-visibility'))`);
    await delay(250);
    assert.equal(page.mainFrame.frames.length, 0, 'Hidden preview kept its browsing context');
    console.log('Verified Apple Maps', theme, width, height);
  }
}

app.whenReady().then(verify).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
