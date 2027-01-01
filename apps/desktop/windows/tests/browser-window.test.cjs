const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { appURL, install } = require('../electron/shell.cjs');
const { isolate, guard, redactNavigation } = require('../electron/browser-window.cjs');

test('untrusted frames, stale invocations and cancelled confirmations cannot open a browser', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: page.mainFrame };
  let browse;
  let dismiss;
  let prompts = 0;
  install(win, {
    ipcMain: { handle(key, fn) { if (key === 'shell:browse') browse = fn; } },
    dialog: { showMessageBox(parent, options) {
      prompts++;
      assert.equal(parent, win);
      assert.equal(options.message, 'Open example.org?');
      assert.equal(options.buttons[options.defaultId], 'Open');
      assert.equal(options.cancelId, 0);
      return new Promise(resolve => { dismiss = () => resolve({ response: 0 }); });
    } },
  });
  const input = { confirm: 'https://example.org/private' };
  assert.throws(() => browse({ ...event, senderFrame: { ...page.mainFrame } }, input), /Untrusted/);
  await assert.rejects(browse(event, { confirm: 'file:///secret' }), { message: 'Could not open the link' });
  const pending = browse(event, input);
  await assert.rejects(browse(event, input), /already open/);
  dismiss();
  assert.equal(await pending, true); // No fallback to the system browser.
  assert.equal(prompts, 1);
});

test('holding a link key requires a fresh press in the native prompt, even after auto-repeat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = new EventEmitter();
  target.addEventListener = target.on;
  const confirm = require('../electron/link-activation.cjs').linkActivation(target);
  function key(type, code, repeat = false) {
    let consumed = false;
    target.emit(type, { isTrusted: true, key: code === 'Space' ? ' ' : code, code, repeat,
      preventDefault() { consumed = true; }, stopImmediatePropagation() {} });
    return consumed;
  }
  let prompts = 0;
  const show = () => { prompts++; return true; };
  assert.equal(key('keydown', 'Enter'), false);
  const pending = confirm(show);
  assert.equal(key('keydown', 'Enter', true), true);
  assert.equal(prompts, 0);
  key('keyup', 'Enter');
  await pending;
  assert.equal(prompts, 1);
  assert.equal(key('keydown', 'Enter', true), true);

  for (const reason of ['escape', 'blur', 'missing keyup']) {
    assert.equal(key('keydown', 'Space'), false);
    const cancelled = confirm(show);
    if (reason === 'escape') assert.equal(key('keydown', 'Escape'), true);
    if (reason === 'blur') target.emit('blur');
    if (reason === 'missing keyup') t.mock.timers.tick(5000);
    assert.equal(await cancelled, true); // Don't fall back to an external browser.
    assert.equal(key('keydown', 'Space', true), true);
    key('keyup', 'Space');
    assert.equal(prompts, 1);
  }
  await confirm(show);
  assert.equal(prompts, 2);
});

test('a web page cannot request app capabilities or redirect to a non-web destination', () => {
  const page = new EventEmitter();
  page.setWindowOpenHandler = handler => { page.popup = handler; };
  const session = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(fn) { this.check = fn; },
    setPermissionRequestHandler(fn) { this.request = fn; },
    setDevicePermissionHandler(fn) { this.device = fn; },
    setDisplayMediaRequestHandler(fn) { this.display = fn; },
    webRequest: { onBeforeRequest(fn) { this.before = fn; } },
  });
  guard(page);
  isolate(session);
  const result = receive => {
    let value;
    receive(answer => { value = answer; });
    return value;
  };
  assert.equal(session.device({}), false);
  assert.equal(result(done => session.display({}, done)), null);
  for (const permission of ['clipboard-read', 'media', 'fullscreen', 'openExternal', 'fileSystem']) {
    assert.equal(session.check(page, permission), false);
    assert.equal(result(done => session.request(page, permission, done)), false);
  }
  const cancelled = (sender, event, url) => {
    let denied = false;
    sender.emit(event, { url, preventDefault() { denied = true; } });
    return denied;
  };
  assert.equal(cancelled(session, 'will-download'), true);
  assert.equal(cancelled(page, 'will-attach-webview'), true);
  for (const url of ['https://example.org', appURL, 'pepper://invite', 'https://user@example.org',
    'javascript:void(0)', 'file:///example', 'data:text/html,example']) {
    const blocked = url !== 'https://example.org';
    assert.equal(cancelled(page, 'will-redirect', url), blocked);
    assert.equal(cancelled(page, 'will-frame-navigate', url), blocked);
    assert.equal(result(done => session.webRequest.before({ url, resourceType: 'mainFrame' }, done)).cancel, blocked);
    assert.deepEqual(page.popup({ url }), { action: 'deny' });
  }
});

test('Electron load failure warnings retain the reason without disclosing the URL', () => {
  const warning = new Error('Failed to load URL: https://example.org/private with error: ERR_EMPTY_RESPONSE');
  warning.name = 'electron';
  redactNavigation(warning);
  assert.match(warning.message, /ERR_EMPTY_RESPONSE/);
  assert.doesNotMatch(warning.message + warning.stack, /example|private/);
  const unrelated = new Error('Other warning');
  redactNavigation(unrelated);
  assert.equal(unrelated.message, 'Other warning');
});
