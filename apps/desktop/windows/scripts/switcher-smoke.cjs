'use strict';
// Run after npm run build. Launch the real Electron host with a disposable
// profile and exercise the bundled demo through Chromium's input pipeline.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const viewports = [[930, 630], [375, 540]];

if (require.main === module) {
  require('node:child_process').execFileSync(require('electron'), ['.', '--smoke-test', '--switcher-smoke'], {
    // Allow one host deadline per viewport plus time to launch and exit.
    cwd: path.join(__dirname, '..'), stdio: 'inherit', timeout: viewports.length * 45_000 + 15_000,
  });
}
exports.verify = verify;

async function verify(page, screenshots, nextViewport) {
  const cdp = (method, params) => page.debugger.sendCommand(method, params);
  const evaluate = source => page.executeJavaScript(source);
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const composer = query('textarea[aria-label="Message"]');
  const panel = query('[data-testid="quick-panel"][open]');
  const search = query('[data-testid="quick-switch"]');
  const result = query('[role="option"][aria-selected="true"]');
  const active = name => `${query('.chat-person strong')}?.textContent === '${name}'`;

  async function wait(condition) {
    for (let i = 0; i < 120; i++) {
      if (await evaluate(`Boolean(${condition})`)) return;
      await delay(50);
    }
    await capture('failure');
    throw Error('Timed out waiting for ' + condition);
  }

  async function key(key, windowsVirtualKeyCode, modifiers = 0) {
    const code = key === 'k' ? 'KeyK' : key;
    const event = { code, key, windowsVirtualKeyCode, modifiers };
    await cdp('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
    await cdp('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  }
  async function slash(hold = false) {
    const event = { code: 'Slash', key: '/', windowsVirtualKeyCode: 191 };
    await cdp('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text: '/' });
    if (hold) await cdp('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text: '/', autoRepeat: true });
    await cdp('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  }
  const open = () => key('k', 75, 2);
  const type = text => cdp('Input.insertText', { text });
  const escape = () => key('Escape', 27);
  const enter = () => key('Enter', 13);

  async function capture(name) {
    await evaluate('document.fonts.ready.then(() => true)');
    await delay(300);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(screenshots, name + '.png'), Buffer.from(data, 'base64'));
  }

  console.log('Switcher captures:', screenshots);
  require('electron').nativeTheme.themeSource = 'light';
  const errors = [];
  page.debugger.attach();
  page.debugger.on('message', (_, method, args) => {
    if (method === 'Runtime.exceptionThrown') {
      const { exception, text } = args.exceptionDetails;
      errors.push(exception?.description || text);
    }
  });
  await cdp('Runtime.enable');
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await wait(query('[data-testid="demo"]:enabled'));
  // The smoke window stays offscreen. CDP emulates Chromium focus but
  // the preload also needs the same host visibility event as a real show.
  const hidden = "document.documentElement.hasAttribute('data-window-hidden')";
  await wait(hidden);
  page.send('shell:visibility', true);
  await wait(`!${hidden} && !document.hidden && document.hasFocus()`);
  await evaluate(query('[data-testid="demo"]') + '.click()');
  for (const [index, [width, height]] of viewports.entries()) {
    // Refresh only after all assertions at the previous size passed.
    if (index > 0) nextViewport();
    console.log('Checking switcher at', width, height);
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
    await wait(`innerWidth === ${width} && innerHeight === ${height} && ${active('River Park')} &&
      ${query('[role="log"]')}?.textContent.includes('See you at the pier!')`);
    await capture('chat-' + width);
    await evaluate(composer + '.focus()');
    const draft = '/See you there ' + width;
    await slash();
    await type(draft.slice(1));
    const restored = `!${panel} && ${active('River Park')} && ${composer}?.value === '${draft}' &&
      document.activeElement === ${composer}`;
    await wait(restored);

    // Browsing Chats should not open rows, mark them read or edit a draft.
    const row = 'document.activeElement.dataset.peer';
    await key('j', 74);
    await wait(restored);
    await escape();
    await wait(`!${composer} && !${row}`);
    await enter();
    await wait(`!${composer} && !${row}`);

    // Holding the shortcut leaves search empty. A fresh slash can repeat normally.
    const inboxSearch = query('input[aria-label="Search chats and messages"]');
    await slash(true);
    await wait(`document.activeElement === ${inboxSearch} && ${inboxSearch}.value === ''`);
    await slash(true);
    await wait(`${inboxSearch}.value === '//'`);
    await escape();
    await wait(`${inboxSearch}.value === ''`);
    await escape();
    await wait(`document.activeElement === document.body`);
    await key('ArrowDown', 40);
    await wait(`${row} === 'jo' && !${composer}`);
    // Tab takes native button focus away from the expiring arrow cursor.
    await key('Tab', 9);
    await wait(`${row} === 'milo' && document.activeElement.matches(':focus-visible')`);
    await key('k', 75);
    await wait(`${row} === 'jo'`);
    const unread = await evaluate('document.activeElement.querySelector(".win-badge")?.textContent');
    await key('j', 74);
    await wait(`${row} === 'milo' && !${composer}`);
    await key('k', 75);
    await wait(`${row} === 'jo' && !${composer}`);
    assert.equal(await evaluate('document.activeElement.querySelector(".win-badge")?.textContent'), unread);
    await wait(`!${row}`);
    await enter();
    await wait(`!${composer} && !${row}`);
    await key('ArrowUp', 38);
    await wait(`${row} === 'river'`);
    await enter();
    await wait(restored);

    // No wait between shortcut, query and commit. A lost key here either
    // picks the wrong peer or edits/sends the previous chat's draft.
    await open();
    await type('m');
    await type('i');
    await enter();
    await wait(`!${panel} && ${active('Milo Rivera')} && ${composer}?.value === '' &&
      document.activeElement === ${composer} && ${query('[role="log"]')}?.textContent.includes('great spot')`);

    await open();
    await wait(`${panel} && document.activeElement === ${search} && ${result}`);
    await capture('switcher-' + width);
    const first = await evaluate(result + '.dataset.testid');
    for (const [next, previous] of [[['ArrowDown', 40], ['ArrowUp', 38]], [['Tab', 9, 8], ['Tab', 9]]]) {
      await key(...next);
      await wait(`${result} && ${result}.dataset.testid !== '${first}'`);
      await key(...previous);
      await wait(`${result}?.dataset.testid === '${first}'`);
    }
    await type('rvp');
    await wait(`${result}?.dataset.testid === 'quick-result-river'`);
    await capture('filtered-' + width);
    await enter();
    await wait(restored);

    await open();
    await type('zzzzzz');
    await wait(`${search}?.value === 'zzzzzz' && !${query('[role="option"]')}`);
    await enter();
    await capture('empty-' + width);
    assert.ok(await evaluate(`Boolean(${panel} && document.activeElement === ${search})`));
    await escape();
    await wait(restored);

    await open();
    await wait(`${panel} && document.activeElement === ${search}`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, x: 5, y: height - 5, button: 'left', clickCount: 1 });
    }
    await wait(restored);
    await evaluate(composer + '.select()');
    await key('Backspace', 8);
    await wait(composer + "?.value === ''");

    // The composer stays focused while the user filters and commits a
    // suggestion. Return must consume the shortcode without sending it.
    const strip = query('[data-testid="emoji-suggestions"]');
    const before = await evaluate(composer + '.getBoundingClientRect().top');
    await type('Hi :');
    await wait(`${strip} && ${result} && document.activeElement === ${composer}`);
    await type('sm');
    await wait(`${strip}?.querySelectorAll('[role="option"]').length > 1`);
    assert.equal(await evaluate(composer + '.getBoundingClientRect().top'), before);
    await key('ArrowRight', 39);
    await wait(`${result}?.id.endsWith('-1')`);
    const emoji = await evaluate(result + '.textContent');
    await capture('emoji-' + width);
    await enter();
    await wait(`!${strip} && ${composer}.value === 'Hi ${emoji}' && document.activeElement === ${composer}`);
    await type(' :heart');
    await wait(strip);
    await escape();
    await wait(`!${strip} && ${composer}.value === 'Hi ${emoji} :heart'`);
    await evaluate(composer + '.select()');
    // Completing inside an existing draft preserves the suffix and caret.
    await type('Hi  there');
    await evaluate(composer + '.setSelectionRange(3, 3)');
    await type(':+1');
    await wait(`${strip} && ${result}?.textContent === '👍'`);
    const pos = await evaluate(`(() => {
      const box = ${result}.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, ...pos, button: 'left', clickCount: 1 });
    }
    await wait(`!${strip} && document.activeElement === ${composer} && ${composer}.value === 'Hi 👍 there'
      && ${composer}.selectionStart === 'Hi 👍'.length`);
    // Type through Chromium's editor. The converted smile is shorter than
    // its spelling, so the suffix, caret and undo must all survive the swap.
    await evaluate(composer + '.select()');
    await type('Hi  there');
    await evaluate(composer + '.setSelectionRange(3, 3)');
    for (const char of ':-)') await type(char);
    await wait(`!${strip} && ${composer}.value === 'Hi 😊 there' && ${composer}.selectionStart === 5`);
    await key('Backspace', 8);
    await wait(`${composer}.value === 'Hi :-) there' && ${composer}.selectionStart === 6`);
    await type('!');
    await wait(`${composer}.value === 'Hi :-)! there'`);
    await evaluate(composer + '.select()');
    await type('<');
    await type('3');
    await wait(`${composer}.value === '<3'`);
    await type(' ');
    await wait(`${composer}.value === '❤️ '`);
    await key('Backspace', 8);
    await wait(`${composer}.value === '<3'`);
    // Moving away dismisses undo, even if the cursor returns to the emoji.
    await evaluate(composer + '.select()');
    await type(':');
    await type(')');
    await wait(`${composer}.value === '🙂'`);
    await key('ArrowLeft', 37);
    await key('ArrowRight', 39);
    await key('Backspace', 8);
    await wait(`${composer}.value === ''`);
    // A short face may also be the start of an emoji search.
    await type(':');
    await type('p');
    await wait(`${strip} && ${composer}.value === ':p'`);
    for (const char of 'ray') await type(char);
    await wait(`${strip} && ${composer}.value === ':pray'`);
    const prayer = await evaluate(result + '.textContent');
    await enter();
    await wait(`!${strip} && ${composer}.value === '${prayer}'`);
    await evaluate(composer + '.select()');
    await type(':');
    await type('p');
    await type(' ');
    await wait(`!${strip} && ${composer}.value === '😛 '`);
    await key('Backspace', 8);
    await wait(`${strip} && ${composer}.value === ':p'`);
    await key('ArrowRight', 39);
    await wait(`${result}?.id.endsWith('-1')`);
    const picked = await evaluate(result + '.textContent');
    await enter();
    await wait(`!${strip} && ${composer}.value === '${picked}'`);
    await evaluate(composer + '.select()');
    await key('Backspace', 8);
    await wait(composer + "?.value === ''");
  }

  // The short demo only overflows reliably in a compact window. Switch
  // away from the middle and back to catch snaps to the latest message.
  console.log('Checking compact scroll restoration and multiline editing');
  const log = query('[role="log"]');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 392, deviceScaleFactor: 2, mobile: false });
  await wait(`${log}.scrollHeight - ${log}.clientHeight > 48`);
  await evaluate(`${log}.scrollTop = 24`);
  await wait(`${log}.scrollTop === 24`);
  await open();
  await type('mi');
  await enter();
  await wait(active('Milo Rivera'));
  await open();
  await type('rvp');
  await enter();
  await wait(`${active('River Park')} && Math.abs(${log}.scrollTop - 24) <= 1`);

  // Exercise Chromium's native textarea editing, including the empty last
  // line. A synthetic DOM keydown alone never performs the default edit.
  await evaluate(composer + '.focus()');
  await type('First');
  const height = await evaluate(composer + '.clientHeight');
  const line = await evaluate(`parseFloat(getComputedStyle(${composer}).lineHeight)`);
  for (let i = 1; i <= 2; i++) {
    const event = { code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 };
    await cdp('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text: '\r' });
    await cdp('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
    const expected = 'First' + '\n'.repeat(i);
    assert.equal(await evaluate(composer + '.value'), expected);
    assert.equal(await evaluate(composer + '.selectionStart'), expected.length);
    assert.ok(await evaluate(composer + '.clientHeight') >= height + i * line - 1);
  }
  await type('Last');
  await enter();
  await wait(`${composer}.value === '' && ${log}.textContent.includes('First\\n\\nLast')`);
  // Return sends a pending face even with suggestions open until navigation.
  // A deliberate undo stays literal on submission.
  for (const [mode, token, sent] of [
    ['enter', '<3', '❤️'], ['button', '<3', '❤️'], ['undo', '<3', '<3'],
    ['face', ':p', '😛'], ['literal', ':p', ':p'],
  ]) {
    await type(mode + ' ');
    for (const char of token) await type(char);
    await wait(`${composer}.value === '${mode} ${token}'`);
    if (token === sent) {
      await type(' ');
      await key('Backspace', 8);
    }
    if (mode === 'button') {
      const send = query('button[aria-label="Send"]');
      await evaluate(`${send}.focus(); ${send}.click()`);
    } else await enter();
    const expected = mode + ' ' + sent;
    await wait(`${composer}.value === '' && ${log}.textContent.includes('${expected}')`);
  }
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log('Switcher smoke passed');
}
