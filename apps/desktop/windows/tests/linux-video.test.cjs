'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: next } = require('node:timers/promises');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setup(t, env = { DISPLAY: ':1' }) {
  const tasks = [], sent = [], faults = [], choices = [], drags = [];
  const requests = [];
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true,
    getContentSize: () => [375, 510], webContents: {
      send(...args) { drags.push(args); }, focus() {}, getZoomFactor: () => 1.25,
    },
    contentView: {
      children: [],
      removeChildView(view) { this.children = this.children.filter(c => c !== view); },
      addChildView(view) { this.removeChildView(view); this.children.push(view); },
    },
  });
  class WebContentsView {
    constructor({ webPreferences }) {
      const session = Object.assign(new EventEmitter(), {
        webRequest: { onBeforeRequest() {} }, protocol: { handle() {}, unhandle() {} },
        setPermissionCheckHandler(check) { this.check = check; },
        setPermissionRequestHandler(request) { this.permission = request; },
        setDisplayMediaRequestHandler(request) { this.display = request; },
      });
      const wc = this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, session, webPreferences, pending: [], ipc: new EventEmitter(),
        loadURL: async url => { wc.url = url; }, getURL: () => wc.url, isDestroyed: () => wc.closed,
        close() { wc.closed = true; }, focus() {}, setWindowOpenHandler() {},
        executeJavaScript: async code => {
          if (wc.url.includes('camera')) {
            if (!wc.context) {
              const ipc = Object.assign(new EventEmitter(), { send() {} });
              const bridge = { exposeInMainWorld(key, fn) { wc.context[key] = fn; } };
              wc.context = vm.createContext({
                require: () => ({ ipcRenderer: ipc, contextBridge: bridge }),
                process: { sandboxed: true }, window: { isSecureContext: true, addEventListener() {} },
                location: { protocol: 'pepper-app:', hostname: 'camera' },
                document: { querySelector: () => ({ style: {} }) },
                navigator: { mediaDevices: {
                  enumerateDevices: async () => env.cameras ?? [{ kind: 'videoinput', deviceId: '', label: '' }],
                  getUserMedia: async params => {
                    requests.push(params);
                    const deviceId = params.video.deviceId?.exact;
                    const track = { readyState: 'live', getSettings: () => ({ deviceId }), stop() {} };
                    return { getVideoTracks: () => [track] };
                  },
                } },
              });
              vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../electron/linux-video-preload.cjs'),
                'utf8'), wc.context);
            }
            return vm.runInContext(code, wc.context);
          }
          if (wc.url.includes('screen')) return new Promise(resolve => session.display({
            userGesture: true, frame: wc.mainFrame, videoRequested: true, audioRequested: false,
          }, result => resolve(!!result?.video)));
          return true;
        },
        send(...args) { this.pending.push(args); },
        emitPicture(...args) { wc.ipc.emit('picture', { senderFrame: wc.mainFrame }, ...args); },
      });
      tasks.push(wc);
    }
    setBounds(b) { this.bounds = b; }
    setBorderRadius(r) { this.radius = r; }
  }
  const electron = { WebContentsView, app: { commandLine: { getSwitchValue: () => env.ozone } },
    desktopCapturer: {
      getSources: async options => {
        assert.equal(options.thumbnailSize.width, 0);
        env.portal?.(window);
        return [{ id: 'window:17:0', name: 'Shared window' }];
      },
    },
    Menu: { buildFromTemplate(items) {
      return { popup({ callback }) { choices.push({ items, callback }); }, closePopup() {} };
    } },
  };
  const filename = path.resolve(__dirname, '../electron/linux-video.cjs');
  const load = createRequire(filename);
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: name => name === 'electron' ? electron : load(name), module: mod, __dirname,
    process: { env }, Buffer, Uint8Array, AbortController, setImmediate, setTimeout, clearTimeout,
  });
  const picture = mod.exports.create({ window, send(meta, bytes) { sent.push([meta, bytes]); return true; },
    fault: kind => faults.push(kind), keyframe() {} });
  t.after(() => picture.close());
  return { tasks, sent, faults, choices, picture, window, drags, requests, create: mod.exports.create };
}

const metadata = { timestamp: 9, width: 640, height: 480, keyframe: true, kind: 1 };
const bytes = Buffer.alloc(8, 7);

test('Screen drag distances are in the same CSS coordinates as the zoomed chat', t => {
  const { picture, tasks, drags } = setup(t);
  picture.remote(2);
  picture.scene({ x: 20, y: 40, width: 320, height: 280, zoom: 2, panX: 0, panY: 0 });
  for (const [type, x] of [['mouseDown', 125], ['mouseMove', 175], ['mouseUp', 175]]) {
    tasks[0].emit('before-mouse-event', { preventDefault() {} }, { type, x, y: 100, button: 'left' });
  }
  assert.deepEqual(drags, [['picture:pan', 'mouseDown', 100, 80], ['picture:pan', 'mouseMove', 140, 80],
    ['picture:pan', 'mouseUp', 140, 80]]);
});

test('The pop-out moves the same decoder, never the camera, and releases it on close or withdrawal', async t => {
  const { picture, tasks, window, drags, requests } = setup(t);
  const pan = [];
  const viewer = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true,
    getContentSize: () => [900, 620],
    webContents: { send: (...args) => pan.push(args), focus() {}, getZoomFactor: () => 2 },
    contentView: { ...window.contentView, children: [] },
  });
  const inline = { x: 0, y: 0, width: 320, height: 280, zoom: 1, panX: 0, panY: 0 };
  const large = { ...inline, width: 890, height: 600, zoom: 2 };
  await picture.acquire('camera');
  picture.start('camera');
  picture.remote(2);
  picture.scene(inline);
  const [decoder] = window.contentView.children;
  assert.equal(picture.scene(large, viewer), true);
  assert.deepEqual(window.contentView.children, []);
  assert.deepEqual(viewer.contentView.children, [decoder]);
  window.isFocused = () => false;
  decoder.webContents.emit('before-mouse-event', { preventDefault() {} },
    { type: 'mouseDown', x: 40, y: 20, button: 'left' });
  assert.deepEqual(pan, [['picture:pan', 'mouseDown', 20, 10]]);
  assert.deepEqual(drags, []);
  viewer.emit('close');
  assert.deepEqual(viewer.contentView.children, []);
  picture.scene(inline);
  assert.deepEqual(window.contentView.children, [decoder]);
  assert.equal(tasks.length, 2);
  assert.equal(requests.length, 1);
  picture.scene(large, viewer);
  picture.remote(0);
  assert.deepEqual(viewer.contentView.children, []);
  assert.deepEqual(window.contentView.children, []);
  assert.equal(decoder.webContents.closed, true);
  assert.equal(picture.scene(inline, viewer), false);
  assert.deepEqual(viewer.contentView.children, []);
});

test('A Wayland portal may restore focus late but cannot revive a withdrawn picker', async t => {
  const { picture, choices, window } = setup(t, { WAYLAND_DISPLAY: 'wayland-0',
    portal(win) { win.isFocused = () => false; } });
  const launch = picture.acquire('screen');
  await next();
  assert.equal(choices.length, 0);
  window.isFocused = () => true;
  for (let i = 0; i < 15 && !choices.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(choices.length, 1);
  choices[0].items[2].click();
  assert.equal(await launch, true);
  picture.stop();
  const withdrawn = picture.acquire('screen');
  await next();
  picture.stop();
  window.isFocused = () => true;
  assert.equal(await withdrawn, false);
  assert.equal(choices.length, 1);
});

test('Linux selects an exact camera before opening it and ignores abandoned picker actions', async t => {
  const cameras = [
    { kind: 'videoinput', deviceId: 'private-a', label: 'Desk' },
    { kind: 'audioinput', deviceId: 'private-mic', label: 'Mic' },
    { kind: 'videoinput', deviceId: 'private-b', label: 'USB & HDMI\n' },
  ];
  const { picture, requests, choices, sent, tasks } = setup(t, { cameras });
  const cancelled = picture.acquire('camera');
  await next();
  assert.equal(requests.length, 0);
  const attempted = tasks[0];
  const permission = task => new Promise(resolve => task.session.permission(task, 'media', resolve,
    { isMainFrame: true, mediaTypes: ['video'] }));
  assert.equal(await permission(attempted), false);
  picture.stop();
  assert.equal(await cancelled, false);
  choices[0].items[1].click();
  const opening = picture.acquire('camera');
  await next();
  assert.equal(requests.length, 0);
  const { items } = choices[1];
  assert.doesNotMatch(JSON.stringify(items), /private|Mic/);
  assert.equal(items[2].label, '2. USB && HDMI');
  items[2].click();
  assert.equal(await opening, true);
  assert.equal(requests.length, 1);
  assert.equal(await permission(tasks[1]), true);
  assert.equal(await permission(tasks[1]), false);
  assert.equal(requests[0].video.deviceId.exact, 'private-b');
  assert.equal(requests[0].audio, false);
  assert.equal(sent.length, 0);
  picture.stop();
});

test('Linux isolates decode from capture and never publishes a prior camera after reentry', async t => {
  const { tasks, sent, faults, picture, window, drags } = setup(t);
  assert.equal(await picture.acquire('camera'), true);
  const [old] = tasks;
  old.emitPicture('packet', metadata, bytes);
  assert.equal(sent.length, 0);
  assert.equal(picture.start('camera'), true);
  picture.remote(1);
  const receiver = tasks[1];
  assert.equal(receiver.webPreferences.sandbox, true);
  assert.notEqual(receiver.webPreferences.partition, old.webPreferences.partition);
  for (const type of ['video', 'audio']) {
    assert.equal(receiver.session.check(receiver, 'media', '', { isMainFrame: true, mediaType: type }), false);
  }
  assert.equal(old.session.check(old, 'media', '', { isMainFrame: true, mediaType: 'audio' }), false);
  assert.equal(old.session.check(receiver, 'media', '', { isMainFrame: true, mediaType: 'video' }), false);
  picture.stop();
  assert.equal(old.closed, true);
  assert.equal(await picture.acquire('camera'), true);
  assert.equal(picture.start('camera'), true);
  old.emitPicture('packet', metadata, bytes);
  old.emitPicture('end');
  receiver.emitPicture('packet', metadata, bytes);
  assert.equal(sent.length, 0);
  assert.deepEqual(faults, []);
  tasks[2].emitPicture('packet', metadata, bytes);
  assert.equal(sent.length, 1);
  picture.frame({ ...metadata, keyframe: false }, bytes);
  picture.frame(metadata, bytes);
  await next();
  assert.equal(receiver.pending.filter(([, type]) => type === 'frame').length, 1);
  assert.equal(picture.scene({ x: 0, y: 0, width: 375, height: 200, zoom: 2, panX: 50, panY: 0 }), true);
  assert.equal(window.contentView.children[0].webContents, receiver);
  picture.scene(null);
  assert.equal(window.contentView.children.length, 0);
  picture.remote(0);
  assert.equal(receiver.closed, true);
  assert.deepEqual(drags, []);
});

test('A movable camera tile stays inside the remote camera and cannot overlap call actions', async t => {
  const { picture, window, tasks, drags } = setup(t);
  await picture.acquire('camera');
  picture.start('camera');
  const scene = { x: 5, y: 40, width: 350, height: 350, zoom: 1, panX: 0, panY: 0 };
  const preview = { x: 240, y: 200, width: 100, height: 140 };
  const stack = () => window.contentView.children.map(v => tasks.indexOf(v.webContents));
  picture.scene(scene);
  assert.deepEqual(stack(), [0]);
  picture.remote(1);
  picture.scene({ ...scene, preview });
  assert.deepEqual(stack(), [1, 0]);
  const tile = window.contentView.children[1];
  assert.equal(tile.bounds.x, 245);
  assert.equal(tile.bounds.y, 240);
  tile.webContents.emit('before-mouse-event', { preventDefault() {} },
    { type: 'mouseDown', button: 'left', x: 10, y: 5 });
  assert.deepEqual(drags, [['picture:preview', 'mouseDown', 200, 164]]);
  picture.scene({ ...scene, preview: { ...preview, y: 220 } });
  assert.deepEqual(stack(), [1]);
  picture.remote(2);
  picture.scene({ ...scene, preview });
  assert.deepEqual(stack(), [2]);
  picture.scene(null);
  assert.deepEqual(stack(), []);
});

test('Linux keeps the camera through picker cancellation and two independent live tracks', async t => {
  const { PassThrough } = require('node:stream');
  const { broker } = require('../electron/linux-visual.cjs');
  const { tasks, choices, window, requests, create } = setup(t);
  const input = new PassThrough(), output = new PassThrough();
  const packets = [];
  input.on('data', data => packets.push(data));
  const command = async ({ source }) => JSON.stringify({ ok: true, epoch: source === 'camera' ? 4 : 7 });
  const { request, close } = broker(window, [,,, input, output], command, create);
  t.after(close);
  const source = (source, track) => request({ op: 'source', generation: 5, source, track }).then(JSON.parse);
  const status = (camera, screen) => {
    const state = { ready: true, generation: 5, dual: true, local: 'screen', localCamera: true,
      remote: screen ? 'screen' : 'camera', remoteCamera: true,
      tracks: { camera: { epoch: 4, remoteEpoch: camera }, screen: { epoch: 7, remoteEpoch: screen } } };
    request.status(state, state);
  };
  request.status({ ready: true }, { generation: 5, dual: true });
  assert.equal((await source('camera')).ok, true);
  const camera = tasks[0];
  const cancelled = source('screen');
  await next();
  choices[0].callback();
  assert.equal((await cancelled).ok, false);
  camera.emitPicture('packet', metadata, bytes);
  const accepted = source('screen');
  await next();
  choices[1].items[2].click();
  assert.equal((await accepted).ok, true);
  const screen = tasks[2];
  screen.emitPicture('packet', metadata, bytes);
  camera.emitPicture('packet', { ...metadata, keyframe: false }, bytes);
  assert.deepEqual(packets.map(b => [b[32], b.readBigUInt64LE(12)]), [[1, 4n], [2, 7n], [1, 4n]]);

  const rect = { x: 5, y: 30, width: 350, height: 360, zoom: 1, panX: 0, panY: 0,
    preview: { x: 210, y: 210, width: 124, height: 140 } };
  await request({ op: 'scene', rect });
  status(4, 0);
  const stack = () => window.contentView.children.map(v => tasks.indexOf(v.webContents));
  assert.deepEqual(stack(), [3, 0]);
  status(4, 7);
  assert.deepEqual(stack(), [4, 3, 0]);
  const [share, remote, local] = window.contentView.children;
  assert.equal(share.bounds.width, rect.width);
  assert.ok(remote.bounds.x + remote.bounds.width < local.bounds.x);
  assert.equal(new Set([camera, screen, tasks[3], tasks[4]].map(w => w.webPreferences.partition)).size, 4);
  output.write(Buffer.concat(packets));
  await next();
  const frames = i => tasks[i].pending.filter(([, type]) => type === 'frame').map(([, , m]) => m.kind);
  assert.deepEqual(frames(3), [1, 1]);
  assert.deepEqual(frames(4), [2]);

  const viewer = Object.assign(new EventEmitter(), { ...window, contentView: { ...window.contentView, children: [] } });
  await request({ op: 'scene', rect, viewer });
  assert.deepEqual(viewer.contentView.children, [share]);
  assert.deepEqual(stack(), []);
  status(8, 7); // New camera epoch cannot tear down the detached screen.
  assert.equal(tasks[3].closed, true);
  assert.deepEqual(viewer.contentView.children, [share]);
  output.write(Buffer.concat(packets));
  await next();
  assert.deepEqual(frames(5), []); // previous camera epoch was dropped
  assert.deepEqual(frames(4), [2, 2]);
  status(8, 9); // Same screen, fresh decoder, no new scene event.
  assert.equal(tasks[4].closed, true);
  assert.deepEqual(viewer.contentView.children.map(v => v.webContents), [tasks[6]]);
  await request({ op: 'scene', rect });
  status(8, 0);
  assert.deepEqual(stack(), [5, 0]);
  assert.equal((await source('off', 'screen')).ok, true);
  screen.emitPicture('packet', metadata, bytes);
  camera.emitPicture('packet', metadata, bytes);
  assert.deepEqual(packets.map(b => b[32]), [1, 2, 1, 1]);
  assert.equal(requests.length, 1);
  assert.equal(screen.closed, true);
  await source('off');
  assert.equal(camera.closed, true);
  close();
  assert.ok(tasks.every(w => w.closed));
});

test('A single desktop source still requires explicit choice and cannot be released after stop', async t => {
  const { choices, picture } = setup(t);
  const pending = picture.acquire('screen');
  await next();
  assert.equal(choices.length, 1);
  picture.stop();
  choices[0].items[2].click();
  assert.equal(await pending, false);
  const second = picture.acquire('screen');
  await next();
  choices[1].callback();
  assert.equal(await second, false);
  const third = picture.acquire('screen');
  await next();
  choices[2].items[2].click();
  assert.equal(await third, true);
  assert.equal(picture.start('screen'), true);
});

test('Wayland cannot fall back to X11 source selection', async t => {
  const { choices, picture } = setup(t, { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', ozone: 'x11' });
  assert.equal(await picture.acquire('screen'), false);
  assert.equal(choices.length, 0);
});

test('A static screen blocked on the last frame retries as a fresh IDR without another capture', async () => {
  const file = path.resolve(__dirname, '../electron/linux-video-preload.cjs');
  const packets = [], ipc = new EventEmitter();
  ipc.send = (_channel, event, meta) => { if (event === 'packet') packets.push(meta); };
  const track = { readyState: 'live', stop() {} };
  const reader = { index: 0, read() {
    if (++this.index > 3) return new Promise(() => {});
    return Promise.resolve({ done: false, value: { displayWidth: 1920, displayHeight: 1080, close() {} } });
  } };
  const canvas = { getContext: () => ({ drawImage() {} }) };
  let acquire, repair;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: () => ({ ipcRenderer: ipc, contextBridge: { exposeInMainWorld(_, claim) { acquire = claim; } } }),
    process: { sandboxed: true }, window: { isSecureContext: true },
    location: { protocol: 'pepper-app:', hostname: 'screen' },
    navigator: { mediaDevices: { async getDisplayMedia({ audio }) {
      assert.equal(audio, false);
      return { getVideoTracks: () => [track] };
    } } },
    document: { querySelector: () => canvas }, performance,
    setTimeout(fn) { repair = fn; }, clearTimeout() {},
    MediaStreamTrackProcessor: class { readable = { getReader: () => reader }; },
    VideoFrame: class { constructor(_, options) { this.timestamp = options.timestamp; } close() {} },
    VideoEncoder: class {
      constructor({ output }) { this.output = output; }
      configure() {}
      encode(frame, { keyFrame }) {
        this.output({ type: keyFrame ? 'key' : 'delta', timestamp: frame.timestamp, byteLength: 4, copyTo() {} });
      }
    },
  });
  assert.equal(await acquire(), true);
  assert.equal(packets.length, 0);
  ipc.emit('picture', {}, 'start');
  await next();
  assert.equal(packets.length, 2);
  ipc.emit('picture', {}, 'ack');
  repair();
  assert.equal(packets.length, 3);
  assert.equal(packets[2].keyframe, true);
  assert.ok(packets[2].timestamp > packets[1].timestamp);
  assert.equal(packets[2].width, 1280);
});

test('Inline cameras fit across rotations and detached and shared frames stay uncropped', () => {
  const preload = path.resolve(__dirname, '../electron/linux-video-preload.cjs');
  const ipc = new EventEmitter();
  const target = { width: 1280, height: 720, style: {} };
  let resized;
  const window = {
    isSecureContext: true, innerWidth: 375, innerHeight: 510,
    addEventListener(type, fn) { if (type === 'resize') resized = fn; },
  };
  vm.runInNewContext(fs.readFileSync(preload, 'utf8'), {
    require: () => ({ ipcRenderer: ipc }), process: { sandboxed: true }, window,
    location: { protocol: 'pepper-app:', hostname: 'display' }, document: { querySelector: () => target },
  });
  const scene = cover => ipc.emit('picture', {}, 'scene', { cover, zoom: 1, panX: 0, panY: 0 });
  scene(true);
  assert.equal(target.style.objectFit, 'contain');
  window.innerWidth = 930;
  resized();
  assert.equal(target.style.objectFit, 'cover');
  scene(false);
  assert.equal(target.style.objectFit, 'contain');
  resized();
  assert.equal(target.style.objectFit, 'contain');
});
