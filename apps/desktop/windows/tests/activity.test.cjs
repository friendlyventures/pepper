const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { install } = require('../electron/activity.cjs');
const { appURL } = require('../electron/shell.cjs');

function fixture(t, onVisibility) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ipcMain = new EventEmitter();
  const states = [];
  const visibility = [];
  const page = Object.assign(new EventEmitter(), {
    mainFrame: { url: appURL }, getURL: () => appURL,
    send(channel, state) {
      if (channel === 'shell:visibility') {
        visibility.push(state);
        return onVisibility?.(state);
      }
      assert.equal(channel, 'shell:activity');
      states.push(state);
    },
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: page, isDestroyed: () => false,
    isFocused: () => true, isVisible: () => true, isMinimized: () => false,
  });
  const power = Object.assign(new EventEmitter(), {
    idle: 0, getSystemIdleTime: () => power.idle,
    getSystemIdleState: threshold => power.idle >= threshold ? 'idle' : 'active',
  });
  install(win, () => {}, { ipcMain, powerMonitor: power });
  const watch = (enabled, senderFrame = page.mainFrame) =>
    ipcMain.emit('shell:watch-activity', { sender: page, senderFrame }, enabled);
  return { win, power, states, watch, visibility };
}

test('motion follows window visibility even without a session or while presence is already idle', t => {
  const { win, power, visibility, watch } = fixture(t);
  win.webContents.emit('did-finish-load');
  win.isVisible = () => false;
  win.emit('hide');
  win.isVisible = () => true;
  win.emit('show');
  watch(true);
  win.isFocused = () => false;
  win.emit('blur');
  power.idle = 31;
  win.isFocused = () => true;
  win.emit('focus');
  assert.deepEqual(visibility, [true, false, true]);
  win.isMinimized = () => true;
  win.emit('minimize');
  power.emit('lock-screen');
  win.isMinimized = () => false;
  win.emit('restore');
  power.emit('suspend');
  power.emit('resume');
  assert.equal(visibility.at(-1), false);
  power.emit('unlock-screen');
  assert.deepEqual(visibility, [true, false, true, false, true]);
});

test('presence resamples on subscription and distinguishes blur from hidden and minimized windows', t => {
  const { win, states, watch } = fixture(t);
  watch(true, { url: appURL });
  assert.deepEqual(states, []);
  watch(true);
  win.isFocused = () => false;
  win.emit('blur');
  win.isMinimized = () => true;
  win.emit('minimize');
  win.isFocused = () => true;
  win.emit('focus');
  win.isMinimized = () => false;
  win.emit('restore');
  win.isVisible = () => false;
  win.emit('hide');
  assert.deepEqual(states, ['focused', 'blurred', 'inactive', 'focused', 'inactive']);
  watch(false);
  win.isVisible = () => true;
  win.emit('show');
  assert.equal(states.at(-1), 'inactive');
  watch(true);
  assert.equal(states.at(-1), 'focused');
});

test('a locked host stops reads even if Chromium retains focus, then resumes once on unlock', async t => {
  const { trackReads } = await import('../src/trackReads.ts');
  let hidden;
  const doc = Object.assign(new EventTarget(), {
    hasFocus: () => true, hidden: false, querySelector: () => null,
    documentElement: { hasAttribute: key => key === 'data-window-hidden' && hidden },
  });
  const { power, watch } = fixture(t, visible => {
    hidden = !visible;
    doc.dispatchEvent(new Event('pepper-window-visibility'));
  });
  const list = Object.assign(new EventTarget(), {
    ownerDocument: doc, getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => [{ dataset: { incoming: 'new' },
      getBoundingClientRect: () => ({ top: 100, bottom: 130, height: 30 }) }],
  });
  const receipts = [];
  watch(true);
  const tracker = trackReads(list, { getBoundingClientRect: () => ({ top: 400 }) }, ids => receipts.push(...ids));
  t.mock.timers.tick(200);
  power.emit('lock-screen');
  power.emit('suspend');
  power.emit('resume');
  t.mock.timers.tick(500);
  assert.deepEqual(receipts, []);
  power.emit('unlock-screen');
  power.emit('lock-screen');
  power.emit('unlock-screen');
  t.mock.timers.tick(500);
  assert.deepEqual(receipts, ['new']);
  tracker.dispose();
});

test('focused but idle goes offline, and resume cannot undo a screen lock', t => {
  const { win, power, states, watch } = fixture(t);
  power.idle = 29;
  watch(true);
  power.idle = 30;
  t.mock.timers.tick(1000);
  assert.deepEqual(states, ['focused', 'inactive']);
  power.idle = 0;
  t.mock.timers.tick(900);
  power.emit('lock-screen');
  power.emit('suspend');
  power.emit('resume');
  win.emit('focus');
  t.mock.timers.tick(60_000);
  assert.deepEqual(states, ['focused', 'inactive', 'focused', 'inactive']);
  power.emit('unlock-screen');
  assert.equal(states.at(-1), 'focused');
  win.emit('closed');
  power.emit('suspend');
  assert.equal(states.at(-1), 'focused');
});
