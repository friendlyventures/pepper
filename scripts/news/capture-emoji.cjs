// Run with apps/desktop/windows/node_modules/.bin/electron after building that app.
// Reuse Pepper's disposable, hidden Electron smoke profile. Never attach to a running app.
const path = require('node:path');
const fs = require('node:fs');
const { setTimeout: pause } = require('node:timers/promises');
const windows = path.resolve(__dirname, '../../apps/desktop/windows');
const target = process.env.PEPPER_CAPTURE_DIR;
if (!target || !process.versions.electron) throw Error('Set PEPPER_CAPTURE_DIR and run with Electron');
process.argv.push('--smoke-test', '--switcher-smoke');
require(path.join(windows, 'scripts/switcher-smoke.cjs')).verify = async page => {
  const evaluate = source => page.executeJavaScript(source);
  page.debugger.attach();
  const cdp = (method, params) => page.debugger.sendCommand(method, params);
  require('electron').nativeTheme.themeSource = 'light';
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  async function wait(source) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate('Boolean(' + source + ')')) return;
      await pause(50);
    }
    throw Error('Unexpected demo state: ' + source);
  }
  const demo = 'document.querySelector(`[data-testid=demo]:enabled`)';
  const input = 'document.querySelector(`textarea[aria-label=Message]`)';
  const choice = 'document.querySelector(`[data-testid=emoji-suggestions] [aria-selected=true]`)';
  await wait(demo);
  await evaluate(demo + '.click()');
  await wait(`document.querySelector('.chat-person strong')?.textContent === 'River Park' &&
    document.querySelector('[role="log"]')?.textContent.includes('See you at the pier!') && ${input}`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 532, deviceScaleFactor: 4, mobile: false });
  await evaluate('document.fonts.ready.then(() => true)');
  await evaluate(input + '.focus()');
  const type = text => cdp('Input.insertText', { text });
  const key = async (key, windowsVirtualKeyCode) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await cdp('Input.dispatchKeyEvent', { key, code: key, windowsVirtualKeyCode, type });
    }
  };
  const capture = async name => {
    await pause(160);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(target, name + '.png'), Buffer.from(data, 'base64'));
  };
  const text = 'Perfect ';
  await type(text);
  await pause(1100);
  await capture('start');
  for (const [index, ch] of [...':smile'].entries()) {
    await type(ch);
    await wait(choice);
    await capture('query' + index);
  }
  await key('ArrowRight', 39);
  await wait(choice + "?.id.endsWith('-1')");
  await capture('selected');
  const emoji = await evaluate(choice + '.textContent');
  await key('Enter', 13);
  await wait(`!${choice} && ${input}.value === ${JSON.stringify(text + emoji)}`);
  await capture('inserted');
  console.log('Captured', text + emoji);
};
require(path.join(windows, 'electron/main.cjs'));
