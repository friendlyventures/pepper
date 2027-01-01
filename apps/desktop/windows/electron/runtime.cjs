'use strict';

const { app, ipcMain, powerMonitor, powerSaveBlocker, systemPreferences, safeStorage: nativeSafeStorage } = require('electron');
const { DatabaseSync } = require('node:sqlite');
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');
const { appURL, isTrusted } = require('./shell.cjs');
const catalog = require('./statements.json');

const smoke = process.argv.includes('--smoke-test');
const maxClip = Math.ceil(4 * 1024 * 1024 / 3) * 4;
const maxCachedPhoto = Math.ceil(8 * 1024 * 1024 / 3) * 4;
const { chunk } = require('./large-files.cjs');
const maxMetadata = 32 * 1024;
const idPattern = /^[0-9a-f]{64}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const secretKey = /^passkey-account-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const route = /^\/v1\/(?:sync\?after=\d{1,16}(?:&unreadRevision=\d{1,16})?|(?:guests|recover|account\/delete)\/(?:start|finish)|guests\/(?:invite|cancel)|node\/updates|bots\/(?:block|group|group-posting|profile|ui)|activity|calls|pins|mutes|pin-layout|news|forwarding|media-quality|drafts|presence|profile|photo|image|file-preview|forward|messages(?:\/(?:image|edit|delete|transcript|transcript-sharing))?|groups|logout|contacts|push)$/;

function check(valid) {
  if (!valid) throw new Error('Invalid request.');
}

function matches(value, regex) {
  return typeof value === 'string' && regex.test(value);
}

function bounded(value, max) {
  return typeof value === 'string' && value.length <= max && Buffer.byteLength(value) <= max;
}

function database(directory, name) {
  return new DatabaseSync(smoke ? ':memory:' : path.join(directory, name), {
    allowExtension: false, enableDoubleQuotedStringLiterals: false,
  });
}

// Electron may select basic_text on Linux when no desktop password manager
// can be opened. Never persist a credential with that shared fallback key.
const keyrings = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);
function credentialsAvailable(safeStorage = nativeSafeStorage, platform = process.platform) {
  try {
    return safeStorage.isEncryptionAvailable() &&
      (platform !== 'linux' || keyrings.has(safeStorage.getSelectedStorageBackend()));
  } catch {
    return false;
  }
}

// Credentials live outside the mailbox. A mailbox copy contains only a
// random reference. Never treat a decryption failure as a missing account.
function storage(directory, safeStorage = nativeSafeStorage, platform = process.platform) {
  let mailbox, secrets;
  function credential(op, key, value) {
    // Only the one pending, expiring contact can be replaced. Account
    // credentials keep their existing append-only, token-only contract.
    const contact = key === 'pepper-pending-contact';
    const validValue = token => contact ? bounded(token, 4096) : matches(token, tokenPattern);
    if (smoke && contact && op === 'readSecret') return null;
    check(!smoke && (contact || matches(key, secretKey)));
    if (!secrets) {
      secrets = database(directory, 'credentials.db');
      secrets.exec('PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS tokens (key TEXT PRIMARY KEY, encrypted BLOB NOT NULL)');
    }
    if (op === 'deleteSecret') {
      secrets.prepare('DELETE FROM tokens WHERE key=?').run(key);
      return;
    }
    check(credentialsAvailable(safeStorage, platform));
    if (op === 'writeSecret') {
      check(validValue(value));
      secrets.prepare(contact ? 'INSERT OR REPLACE INTO tokens VALUES (?,?)' : 'INSERT INTO tokens VALUES (?,?)')
        .run(key, safeStorage.encryptString(value));
      return;
    }
    const row = secrets.prepare('SELECT encrypted FROM tokens WHERE key=?').get(key);
    if (!row) return null;
    const token = safeStorage.decryptString(Buffer.from(row.encrypted));
    check(validValue(token));
    return token;
  }

  function execute(op, index, values) {
    if (op === 'credentialsAvailable') return smoke || credentialsAvailable(safeStorage, platform);
    if (op === 'readSecret' || op === 'writeSecret' || op === 'deleteSecret') return credential(op, index, values);
    check(op === 'exec' || op === 'run' || op === 'rows');
    check(Number.isInteger(index) && index >= 0 && index < catalog[op].length);
    const sql = catalog[op][index];
    check(Array.isArray(values) && values.length === (sql.match(/\?/g)?.length ?? 0));
    // Extended stills arrive in chunks, then the shared mailbox stores a
    // validated image. All other bindings retain the inline transfer cap.
    const photoCache = op === 'run' && sql === 'INSERT OR REPLACE INTO message_images VALUES (?,?,?)';
    for (const [i, value] of values.entries()) {
      check(value === null || Number.isSafeInteger(value) || bounded(value, photoCache && i === 2 ? maxCachedPhoto : maxClip));
    }
    mailbox ??= database(directory, 'passkey-mailbox.db');
    if (op === 'exec') return mailbox.exec(sql);
    const stmt = mailbox.prepare(sql);
    return op === 'rows' ? stmt.all(...values) : { changes: stmt.run(...values).changes };
  }

  function close() {
    mailbox?.close();
    secrets?.close();
    mailbox = secrets = undefined;
  }

  return { execute, close };
}

function binary(name) {
  const filename = 'pepper-' + name + (process.platform === 'win32' ? '.exe' : '');
  if (app.isPackaged && process.platform === 'linux') return path.join(process.resourcesPath, filename);
  if (app.isPackaged) return path.join(process.resourcesPath, 'bin', filename);
  const directory = name === 'transport' ? 'transport/target/release' : 'passkeys';
  return path.resolve(__dirname, '..', directory, filename);
}

function command(op, endpoint, payload, sequence, calls) {
  if (op === 'transfer' || op === 'progress' || op === 'route' || op === 'cancel') {
    check(Number.isSafeInteger(sequence) && sequence > 0);
    if (op !== 'transfer') {
      check(endpoint === '' && payload === '');
      return { op, payload, transferId: sequence };
    }
  }
  if (op === 'preview') {
    check(endpoint === '' && bounded(payload, 2048) && /^https:\/\//i.test(payload));
  } else {
    const local = endpoint === 'desktop-link';
    check(local ? op === 'request' : matches(endpoint, idPattern));
    if (op === 'wake') {
      const revision = sequence;
      check(matches(payload, tokenPattern) && Number.isSafeInteger(revision) && revision >= 0);
      payload = JSON.stringify({ token: payload, revision });
    } else {
      check((op === 'request' || op === 'transfer') && bounded(payload, local ? 256 : maxMetadata + maxClip));
      let frame;
      try { frame = JSON.parse(payload); } catch { throw new Error('Invalid request.'); }
      const upload = frame?.path === '/v1/messages/image' ||
        (frame?.path === '/v1/groups' && frame.body?.action === 'send');
      const part = frame?.body?.largeFile;
      const image = frame?.body?.image;
      if (part !== undefined) {
        check(frame.path === '/v1/messages/image' && !image);
        if (part?.action === 'probe') {
          // Only the metadata request may check the destination before upload.
          const group = /^group:[0-9a-f]{64}:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
          check(op === 'request' && part.largeVideo === true && Object.keys(part).length === 3 &&
            Object.keys(frame.body).length === 1 && (matches(part.peer, idPattern) || matches(part.group, group)));
        } else check(['put', 'status', 'get'].includes(part?.action));
        if (part.action === 'put') {
          const { size, offset, data } = part;
          check(Number.isSafeInteger(size) && size > 4 * chunk && size <= 4096 * chunk);
          check(Number.isSafeInteger(offset) && offset >= 0 && offset < size && offset % chunk === 0);
          const length = Math.min(chunk, size - offset);
          check(typeof data === 'string' && data.length === Math.ceil(length / 3) * 4);
          check(Buffer.byteLength(payload) - data.length <= maxMetadata);
        } else check(bounded(payload, maxMetadata));
      }
      if (op === 'transfer') {
        const visualLimit = image?.kind === 'video' ? (image.hdrSize === undefined ? 4096 : 64) : 8;
        const stagedVisual = (image?.kind === 'video' || image?.kind === undefined) &&
          Number.isSafeInteger(image?.size) && image.size > 4 * chunk && image.size <= visualLimit * chunk;
        const final = (image?.kind === 'file' || stagedVisual) && typeof image.uploadId === 'string' &&
          image.uploadId === frame.body.submissionId;
        check(part || (upload && (typeof image?.jpeg === 'string' || final)) || frame?.path === '/v1/image' ||
          (frame?.path === '/v1/groups' && frame.body?.action === 'image'));
      }
      // Listener control stays in the local helper. Only redemption goes to
      // the account endpoint, and neither request can carry a device token.
      if (local || frame?.path === '/v1/link/redeem') {
        check(bounded(payload, 256) && typeof frame?.path === 'string' &&
          frame.body && Object.keys(frame).length === 2);
        const { path, body } = frame;
        if (local) {
          check(Object.keys(body).length === 1);
          check(path === '/local/link/begin' ? body.platform === (process.platform === 'linux' ? 'linux' : 'windows')
            : (path === '/local/link/poll' || path === '/local/link/cancel') && matches(body.endpoint, idPattern));
        } else {
          check(Object.keys(body).length === 2 && matches(body.grant, tokenPattern) && matches(body.secret, idPattern));
        }
        return { op, endpoint, payload: JSON.stringify({ path, body }) };
      }
      check(matches(frame?.path, route));
      if (!part && !bounded(payload, maxMetadata)) {
        check(upload);
        const large = ['gif', 'video', 'file', 'voice'].includes(image?.kind) ||
          (image?.kind === undefined && Number.isSafeInteger(image?.size) && image.size <= 4 * chunk &&
           typeof image.jpeg === 'string' && image.jpeg.length === Math.ceil(image.size / 3) * 4 &&
           Buffer.byteLength(image.jpeg, 'base64') === image.size);
        check(bounded(image?.jpeg, large ? maxClip : 512 * 1024));
        check(Buffer.byteLength(payload) - image.jpeg.length <= maxMetadata);
      }
      check(/^\/v1\/(guests|recover)\/(start|finish)$/.test(frame.path)
        ? frame.token === undefined : matches(frame.token, tokenPattern));
      if (frame.path === '/v1/calls') calls?.(frame.body, frame.token);
      if (op === 'transfer') {
        const sending = part ? part.action === 'put' : upload;
        return { op: sending ? 'upload' : 'request', endpoint, payload, transferId: sequence };
      }
    }
  }
  return { op, endpoint, payload };
}

// Multiplex long-poll, preview and mailbox requests over independent lanes
// in one Rust process. A stuck or malformed stream fails all pending calls.
// The next sync starts a fresh process without replaying any requests here.
function transport(observe) {
  let active;
  let nextId = 0;
  function start() {
    const proc = spawn(binary('transport'), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const pending = new Map();
    const instance = { send, stop };
    const parts = [];
    let size = 0;

    function stop() {
      if (active !== instance) return;
      active = undefined;
      proc.kill();
      for (const { reject, timeout } of pending.values()) {
        clearTimeout(timeout);
        reject(new Error('Transport stopped.'));
      }
      pending.clear();
    }

    function send(frame) {
      check(pending.size < 16);
      const id = ++nextId;
      const line = JSON.stringify({ id, ...frame }) + '\n';
      check(bounded(line, maxClip + 2 * maxMetadata + 1024));
      return new Promise((resolve, reject) => {
        // Media runs on separate workers. Give the native 420s cap time to
        // settle before treating a missing response as a broken helper.
        const media = frame.op === 'upload' || (frame.op === 'request' && frame.transferId !== undefined);
        const timeout = media ? 425_000 : frame.op === 'request' ? 90_000 : 30_000;
        pending.set(id, { resolve, reject, timeout: setTimeout(stop, timeout) });
        proc.stdin.write(line);
      });
    }

    function reply(line) {
      const { id, value, error } = JSON.parse(line);
      const call = pending.get(id);
      check(call && (typeof value === 'string' || typeof error === 'string'));
      pending.delete(id);
      clearTimeout(call.timeout);
      if (error !== undefined) call.reject(new Error('Node unavailable.'));
      else call.resolve(value);
    }

    proc.stdout.on('data', chunk => {
      try {
        while (chunk.length) {
          const lf = chunk.indexOf(10);
          const part = lf < 0 ? chunk : chunk.subarray(0, lf);
          size += part.length;
          check(size <= 25 * 1024 * 1024);
          parts.push(part);
          if (lf < 0) break;
          reply(Buffer.concat(parts, size).toString('utf8'));
          size = parts.length = 0;
          chunk = chunk.subarray(lf + 1);
        }
      } catch { stop(); }
    });
    for (const stream of [proc, proc.stdin, proc.stdout]) stream.on('error', stop);
    proc.once('close', stop);
    return instance;
  }

  return {
    async call(op, endpoint, payload, sequence) {
      let calls;
      let key;
      const frame = command(op, endpoint, payload, sequence, (body, token) => {
        calls = body;
        if (body?.action === 'sync')
          key = require('node:crypto').createHash('sha256').update(endpoint).update(token).digest('hex');
      });
      if (smoke) {
        // Exercise the real renderer and IPC without starting a listener in CI.
        check(frame.endpoint === 'desktop-link');
        const { path } = JSON.parse(frame.payload);
        const body = path === '/local/link/begin' ? { endpoint: '0'.repeat(64) }
          : path === '/local/link/poll' ? { state: 'waiting' } : { ok: true };
        return JSON.stringify({ status: 200, body });
      }
      active ??= start();
      const sent = calls && performance.now();
      const value = await active.send(frame);
      if (observe && calls && frame.op === 'request') observe(frame.endpoint, calls, value, sent, key);
      if (frame.op === 'progress' || frame.op === 'route') return Number(value);
      if (frame.op === 'cancel') return value === 'true';
      return frame.op === 'wake' ? value === 'ok' : value;
    },
    async networkChange() {
      // A wake hint never starts a new helper or retries an in-flight write.
      await active?.send({ op: 'networkChange', payload: '' });
    },
    close() { active?.stop(); },
  };
}

function passkeys(win, runHelper = (...args) => execFile(binary('passkeys'), ...args)) {
  let active;
  const unavailable = { error: 'ERR_PASSKEY_UNAVAILABLE' };
  const provider = id => matches(id, tokenPattern);
  function perform(action, nodeId, options, providerId) {
    const listing = action === 'providers';
    if (smoke ? !listing || process.platform !== 'win32' : !win.isFocused()) return unavailable;
    // Reopening sign-in can outlive its first listener. Share only an active
    // lookup, never a credential ceremony or an already completed list.
    if (listing && active?.discovery) return active.discovery;
    if (active) return { error: 'ERR_PASSKEY_BUSY' };
    if (!listing && ((action !== 'get' && action !== 'create') || !matches(nodeId, idPattern)
        || !bounded(options, 32768) || (providerId !== undefined && !provider(providerId)))) {
      return { error: 'ERR_PASSKEY_INVALID' };
    }
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE().toString();
    const operation = {};
    const pending = new Promise(resolve => {
      const child = runHelper(smoke ? ['--test-providers'] : [], {
        windowsHide: true, timeout: listing ? 5000 : 125_000, maxBuffer: 256 * 1024, encoding: 'utf8',
      }, (error, stdout) => {
        if (active !== operation) return resolve(unavailable);
        active = undefined;
        if (error?.killed) return resolve({ error: 'ERR_PASSKEY_TIMEOUT' });
        try {
          const result = JSON.parse(stdout);
          if (listing) {
            const { providers, reported } = result?.value ?? {};
            if (error || !Array.isArray(providers) || !Number.isSafeInteger(reported) || reported < providers.length
              || !providers.every(p => provider(p?.id) && bounded(p.name, 512) && p.name.trim()
                && typeof p.locked === 'boolean')) return resolve(unavailable);
            return resolve({ value: { reported, providers: providers.map(({ id, name, locked }) => ({ id, name, locked })) } });
          }
          if (matches(result?.error, /^ERR_PASSKEY_(CANCELLED|TIMEOUT|NODE|INVALID|BUSY|UNAVAILABLE)$/)) {
            return resolve({ error: result.error });
          }
          if (!error && result?.value && typeof result.value === 'object') return resolve({ value: result.value });
        } catch {}
        resolve(unavailable);
      });
      operation.child = child;
      active = operation;
      child.stdin.on('error', () => child.kill());
      if (smoke) child.stdin.end();
      else child.stdin.end(JSON.stringify(listing ? { action, hwnd } : { action, nodeId, options, hwnd, providerId }) + '\n');
    });
    if (listing) operation.discovery = pending;
    return pending;
  }
  return { perform, close() { active?.child.kill(); active = undefined; } };
}

// Chromium's locale doesn't include Windows' custom short time pattern.
// Read it outside the render path, ignoring any quoted literals.
function shortTimeClock(output) {
  const pattern = output.match(/^\s*sShortTime\s+REG_SZ\s+(.+)$/mi)?.[1];
  const hour = pattern?.replace(/'[^']*'/g, '').match(/[hH]/)?.[0];
  return hour ? hour === 'H' : null;
}

function readClock() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return null;
  const reg = path.join(process.env.SystemRoot, 'System32', 'reg.exe');
  return new Promise(resolve => {
    execFile(reg, ['query', 'HKCU\\Control Panel\\International', '/v', 'sShortTime'],
      { windowsHide: true, timeout: 1000 }, (err, output) => resolve(err ? null : shortTimeClock(output)));
  });
}

async function voiceAvailable() {
  if (!['win32', 'linux'].includes(process.platform) || smoke) return false;
  const file = binary('transport');
  const mode = await require('./voice.cjs').probe(file);
  // Linux audio requires the helper's device preflight.
  if (process.platform === 'linux' && !['audio', 'visual'].includes(mode)) return false;
  if (mode !== 'audio' && mode !== 'visual') return mode;
  return { mode, group: await require('./voice-group.cjs').groupProbe(file) };
}

function visualHost(win, linux) {
  const { screen, dialog, Menu } = require('electron');
  const visible = () => !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  return {
    visible,
    focused: () => visible() && win.isFocused(),
    cameraAllowed: () => linux ? linux.camera : systemPreferences.getMediaAccessStatus('camera') === 'granted',
    owner: () => linux ? { linux: true } :
      { hwnd: win.getNativeWindowHandle().readBigUInt64LE().toString(), pid: process.pid },
    broker: linux ? (stdio, control) => require('./linux-visual.cjs').broker(win, stdio, control) : undefined,
    viewer: (...args) => require('./call-window.cjs').open(win, ...args),
    destination: target => linux ? target : target.getNativeWindowHandle().readBigUInt64LE().toString(),
    size(target = win) {
      const area = target.getContentBounds();
      return { ...area, scale: linux ? 1 : screen.getDisplayMatching(area).scaleFactor, zoomFactor: target.webContents.getZoomFactor() };
    },
    async confirmCamera() {
      if (!linux) return require('./voice.cjs').confirmCamera(binary('transport'), win, visible, { Menu, dialog });
      if (!visible() || !win.isFocused()) return false;
      const choice = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Cancel', 'Use camera'], defaultId: 0, cancelId: 0,
        message: 'Use your camera for this call?',
      });
      return choice.response === 1 && visible() && win.isFocused();
    },
  };
}

function install(win, clock = null, capabilities = false, incoming) {
  const voiceEnabled = capabilities.mode ?? capabilities;
  const linux = process.platform === 'linux' && voiceEnabled === 'visual' &&
    { camera: false, screen: false, encode: false };
  const visuals = voiceEnabled === 'visual' && require('./voice-visual.cjs').readiness(
    async () => {
      if (!await require('./voice.cjs').visualProbe(binary('transport'))) return false;
      if (!linux) return true;
      const proof = await require('./linux-video.cjs').probe();
      linux.encode = proof.send === true;
      linux.screen = linux.encode && proof.screen === true;
      return proof.receive === true;
    },
    (ready, camera) => {
      if (linux && !ready) voice?.hide();
      if (!win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents.getURL() === appURL)
        win.webContents.send('runtime:visual-ready', ready, camera === true, !linux || linux.screen);
    },
    async () => {
      if (linux) {
        linux.camera = linux.encode && await require('./linux-video.cjs').cameraPresent() === true;
        return linux.camera;
      }
      return systemPreferences.getMediaAccessStatus('camera') === 'granted' &&
        require('./voice.cjs').cameraProbe(binary('transport'));
    });
  let stopLockWatch;
  const voice = voiceEnabled && require('./voice.cjs').createVoice(binary('transport'),
    () => process.platform === 'linux' || systemPreferences.getMediaAccessStatus('microphone') === 'granted',
    () => win.isFocused() && win.isVisible() && !win.isMinimized(),
    live => {
      stopLockWatch?.();
      stopLockWatch = undefined;
      if (win.isDestroyed()) return;
      if (live && process.platform === 'linux')
        stopLockWatch = require('./linux-lock.cjs').watch(app.isPackaged, voice.reset);
      // Keep the unread-count overlay and avoid exposing the caller's name.
      win.setTitle(live ? 'Pepper · Voice call' : 'Pepper');
      if (process.platform === 'win32') win.setThumbnailToolTip(live ? 'Voice call in progress' : '');
    }, spawn, ['audio', 'visual'].includes(voiceEnabled) ? require('./voice.cjs').audioControls(binary('transport'), win, incoming) : undefined,
    voiceEnabled === 'visual' ? visualHost(win, linux) : undefined, capabilities.group === true, powerSaveBlocker);
  function onVoiceReady(event) {
    event.returnValue = isTrusted(event, win) && capabilities;
  }
  ipcMain.on('runtime:voice-ready', onVoiceReady);
  if (voice) {
    ipcMain.handle('runtime:voice', (event, ...args) => {
      check(isTrusted(event, win));
      if (['mediaPermission', 'openMedia', 'adoptVisual', 'cameraIntent', 'screenIntent', 'screen', 'camera', 'scene', 'viewer', 'visualStatus'].includes(args[0]))
        check(visuals && visuals.ready());
      if (args[0] === 'mediaPermission' || args[0] === 'cameraIntent' || (args[0] === 'camera' && args[2] === true))
        check(visuals && visuals.camera());
      if (linux && (args[0] === 'screenIntent' || (args[0] === 'screen' && args[2] === true)))
        check(linux.screen);
      return voice.call(...args);
    });
    powerMonitor.on('suspend', voice.reset);
    powerMonitor.on('lock-screen', voice.reset);
    // Windows hides to the tray on close. On Linux a pending transfer can
    // cancel the close, so only the existing 'closed' teardown ends the call.
    if (process.platform === 'win32') win.on('close', voice.tray);
    win.on('blur', voice.background);
    win.on('minimize', voice.background);
    win.on('hide', voice.background);
    if (voiceEnabled === 'visual') {
      win.on('minimize', voice.hide);
      win.on('hide', voice.hide);
    }
  }
  const db = storage(app.getPath('userData'));
  const client = transport(['observation', 'home', 'audio', 'visual'].includes(voiceEnabled) &&
    ((endpoint, command, raw, sent, key) => {
      if (visuals && key) visuals.sync(key, sent, raw);
      voice.accountReply(endpoint, command, raw, sent);
    }));
  const keys = passkeys(win);
  // Iroh already watches native IP and route changes. Resume can leave
  // those unchanged even if the previous NAT mapping has expired.
  function resume() {
    if (win.isDestroyed() || win.webContents.getURL() !== appURL) return;
    void client.networkChange().catch(() => {});
    win.webContents.send('runtime:resume');
  }
  function online(event) {
    if (isTrusted(event, win)) void client.networkChange().catch(() => {});
  }
  powerMonitor.on('resume', resume);
  ipcMain.on('runtime:online', online);
  function onClock(event) {
    event.returnValue = isTrusted(event, win) ? clock : null;
  }
  ipcMain.on('runtime:clock', onClock);
  let pending;
  if (process.platform === 'win32') {
    win.hookWindowMessage(0x001A, () => { // WM_SETTINGCHANGE
      clearTimeout(pending);
      pending = setTimeout(async () => { clock = await readClock(); }, 100);
    });
  }
  function onStorage(event, ...args) {
    try {
      check(isTrusted(event, win));
      event.returnValue = { value: db.execute(...args) };
    } catch {
      event.returnValue = { error: true };
    }
  }
  ipcMain.on('runtime:storage', onStorage);
  ipcMain.handle('runtime:transport', async (event, ...args) => {
    check(isTrusted(event, win));
    try { return await client.call(...args); } catch { throw new Error('Transport unavailable.'); }
  });
  ipcMain.handle('runtime:passkey', (event, ...args) => {
    check(isTrusted(event, win));
    if (process.platform !== 'win32') return { error: 'ERR_PASSKEY_UNAVAILABLE' };
    return keys.perform(...args);
  });
  function reset() {
    if (visuals) visuals.reset();
    if (voice) voice.reset();
    client.close();
    keys.close();
    db.close(); // also rolls back a transaction interrupted by renderer loss
  }
  win.webContents.on('render-process-gone', reset);
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) reset();
  });
  win.once('closed', () => {
    clearTimeout(pending);
    powerMonitor.off('resume', resume);
    ipcMain.off('runtime:online', online);
    ipcMain.removeListener('runtime:clock', onClock);
    ipcMain.removeListener('runtime:storage', onStorage);
    ipcMain.removeHandler('runtime:transport');
    ipcMain.removeHandler('runtime:passkey');
    ipcMain.off('runtime:voice-ready', onVoiceReady);
    if (voice) {
      ipcMain.removeHandler('runtime:voice');
      powerMonitor.off('suspend', voice.reset);
      powerMonitor.off('lock-screen', voice.reset);
      win.off('minimize', voice.hide);
      win.off('hide', voice.hide);
    }
    reset();
  });
}

module.exports = { install, credentialsAvailable, storage, passkeys, command, readClock, shortTimeClock, voiceAvailable };
