'use strict';

const { spawn } = require('node:child_process');
const { readdir, rm } = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { isTrusted } = require('./shell.cjs');
const { checkUpdate, stageUpdate } = require('./update-download.cjs');
const { releaseKey, verifyInstaller } = require('./update-manifest.cjs');

async function prune(cache, keepVersion) {
  const folder = path.join(cache, 'signed');
  const files = await readdir(folder).catch(() => []);
  for (const name of files) {
    const match = /^Pepper-Setup-([\d.]+)-x64\.exe(\.partial)?$/.exec(name);
    if (match && (match[2] || match[1] !== keepVersion)) {
      await rm(path.join(folder, name), { force: true });
    }
  }
}

async function launchUpdate({ file, manifest }, canInstall, start = spawn, relaunch = true) {
  // Nothing from the feed or renderer is ever interpreted as a command line.
  await verifyInstaller(file, manifest);
  if (!canInstall()) return false;
  const args = ['--updated', '/S'];
  if (relaunch) args.push('--force-run');
  const child = start(file, args, {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  await once(child, 'spawn');
  child.unref();
  return true;
}

function install(win) {
  const electron = require('electron');
  const { app } = electron;
  const enabled =
    app.isPackaged &&
    process.platform === 'win32' &&
    process.arch === 'x64' &&
    !process.argv.includes('--smoke-test') &&
    Boolean(process.env.LOCALAPPDATA);

  const current = app.getVersion();
  const source = {
    async check(signal) {
      const key = await releaseKey();
      return checkUpdate({ current, key, signal });
    },
    async stage(manifest, signal) {
      const cache = path.join(process.env.LOCALAPPDATA, 'pepper-windows-updater');
      await prune(cache, manifest.version).catch(() => {});
      return stageUpdate({ current, cache, key: await releaseKey(), manifest, signal });
    },
  };
  return attach(win, electron, enabled ? source : null, (update, safe, relaunch) =>
    launchUpdate(update, safe, spawn, relaunch));
}

function attach(win, { app, dialog, ipcMain }, source, launch) {
  const current = app.getVersion();
  const title = 'Pepper';
  const stop = new AbortController();
  let busy = false;
  let workRevision = 0;
  let nodeGate = null;
  let offer = null;
  let phase = 'available';
  let checking;
  let preparing;
  let staged;
  let attempted = false;
  let manual;
  let lastCheck = -Infinity;
  let timer;
  const state = () => offer && { version: offer.version, phase };
  function announce(next) {
    phase = next;
    if (!win.isDestroyed()) win.webContents.send('updates:changed', state());
  }

  // Share the exact signed download with a click while it's still in flight.
  function prepare(manifest, signal) {
    if (staged) return Promise.resolve(staged);
    return preparing ??= source.stage(manifest, signal).then(update => {
      if (!signal.aborted) {
        staged = update;
        if (phase !== 'installing') announce('ready');
      }
      return update;
    }).finally(() => { preparing = undefined; });
  }

  function stageInBackground() {
    if (!offer || attempted || preparing || phase !== 'available' || stop.signal.aborted) return;
    // Only a changed signed offer or an explicit retry warrants another download.
    attempted = true;
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(15 * 60_000)]);
    void prepare(offer, signal).catch(() => {
      if (!stop.signal.aborted) console.warn('Background update download failed');
    });
  }

  function refresh() {
    if (phase === 'installing' || preparing) return Promise.resolve();
    if (!checking) lastCheck = Date.now();
    return checking ??= source.check(stop.signal).then(manifest => {
      if (phase === 'installing' || preparing || stop.signal.aborted) return;
      if (manifest?.version === offer?.version && manifest?.signature === offer?.signature) return;
      staged = undefined;
      attempted = false;
      offer = manifest;
      announce('available');
      if (!win.isDestroyed() && !win.isFocused()) stageInBackground();
    }).finally(() => { checking = undefined; });
  }

  // Reuse the native presence observer. No polling while idle, in the tray,
  // locked or asleep, and no burst of checks when switching windows.
  function setForeground(active, watchIdle) {
    clearTimeout(timer);
    if (!active || !source || stop.signal.aborted || win.isDestroyed()) return;
    const elapsed = Date.now() - lastCheck;
    const due = elapsed < 0 || elapsed >= 30_000;
    if (due) void refresh().catch(() => console.warn('Background update check failed'));
    if (watchIdle) timer = setTimeout(setForeground, 120_000 - (due ? 0 : elapsed), true, true);
  }

  async function apply(version) {
    if (nodeGate === 'waiting' || (version !== undefined && version !== offer?.version)) return;
    if (!offer || phase === 'installing' || stop.signal.aborted || win.isDestroyed() || !win.isFocused()) return;
    const manifest = offer;
    const approved = busy ? workRevision : undefined;
    // Reserve the attempt before opening a modal. Never clear the draft gate:
    // approval expires on any new work and never reaches the quit path.
    announce('installing');
    const safeWindow = () => nodeGate !== 'waiting' && !stop.signal.aborted && !win.isDestroyed() && win.isFocused();
    const safeWork = () => !busy || approved === workRevision;
    if (busy) {
      const result = await dialog.showMessageBox(win, {
        title, type: 'warning', message: 'Update Pepper?', detail: 'You may lose unsent changes.',
        buttons: ['Cancel', 'Update anyway'], defaultId: 0, cancelId: 0,
      }).catch(() => null);
      if (result?.response !== 1 || !safeWindow() || !safeWork()) {
        announce(staged ? 'ready' : 'available');
        return;
      }
    }
    // Leaving the window during a download defers restart until another
    // click. A verified direct installer can also finish on normal quit.
    let deferred = false;
    const defer = () => { deferred = true; };
    win.once('blur', defer);
    win.setProgressBar(2);
    try {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(15 * 60_000)]);
      const update = await prepare(manifest, signal);
      const safe = () => !deferred && safeWork() && !signal.aborted && safeWindow();
      if (await launch(update, safe, true)) app.quit();
      else announce('ready');
    } catch {
      staged = undefined;
      announce('available');
      if (!stop.signal.aborted && !win.isDestroyed() && win.isFocused()) {
        await dialog.showMessageBox(win, {
          title, type: 'warning', message: 'Couldn’t install the update.',
          detail: 'Check your connection and try again.',
        });
      }
    } finally {
      win.off('blur', defer);
      if (!win.isDestroyed()) win.setProgressBar(-1);
    }
  }

  async function showStatus() {
    if (nodeGate === 'waiting') return;
    if (!source) {
      await dialog.showMessageBox(win, { title, message: 'Update checks are available in the installed Windows app.' });
      return;
    }
    if (phase === 'installing') return;
    win.setProgressBar(2);
    try {
      await refresh();
    } catch {
      if (!win.isDestroyed()) {
        await dialog.showMessageBox(win, {
          title, type: 'warning', message: 'Couldn’t check for updates.',
          detail: 'Check your connection and try again later.',
        });
      }
      return;
    } finally {
      if (!win.isDestroyed() && phase !== 'installing') win.setProgressBar(-1);
    }
    if (win.isDestroyed() || phase === 'installing') return;
    if (!offer) {
      await dialog.showMessageBox(win, { title, message: 'Pepper is up to date.', detail: `Version ${current}` });
      return;
    }
    const version = offer.version;
    if (busy) return apply(version);
    const result = await dialog.showMessageBox(win, {
      title, message: `Pepper ${version} is available.`,
      detail: 'Pepper will restart to finish updating.',
      buttons: ['Later', 'Update and restart'], defaultId: 0, cancelId: 0,
    });
    if (result.response === 1) await apply(version);
  }

  function checkForUpdates() {
    return manual ??= showStatus().finally(() => { manual = undefined; });
  }

  function handle(channel, handler) {
    ipcMain.handle(channel, (event, value) => {
      if (!isTrusted(event, win)) throw new Error('Untrusted request');
      return handler(value);
    });
  }
  handle('updates:version', () => current);
  // A public, fixed metadata endpoint for node versions only. Leave the
  // renderer network policy and the signed Windows release path independent.
  handle('updates:releases', async () => {
    // Linux packages update externally, but connected nodes still need
    // their own release metadata.
    if (!source && !(process.platform === 'linux' && app.isPackaged && !process.argv.includes('--smoke-test'))) return {};
    const response = await fetch('https://updates.peppermessenger.com/releases', {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok || !response.body) throw new Error('No release information');
    const parts = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 16384) throw new Error('Oversized release information');
      parts.push(chunk);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  });
  handle('updates:check', checkForUpdates);
  handle('updates:state', state);
  handle('updates:install', apply);
  handle('updates:busy', value => {
    busy = value === true;
    if (busy) workRevision++;
  });
  handle('updates:node', value => {
    nodeGate = value === 'waiting' || value === 'failed' ? value : null;
  });

  // Close quits on Linux even on systems that do not provide a tray.
  // Reuse the same pending-work signal as restart, including local media.
  if (process.platform === 'linux' && !source && !process.argv.includes('--smoke-test')) {
    // A synchronous prompt can starve the native call and screen leases.
    // Cancel this attempt immediately, then issue one fresh close on approval.
    let confirming = false;
    let approval;
    win.on('close', async event => {
      const approved = approval === workRevision;
      approval = undefined;
      if (approved || (!busy && !confirming)) return;
      event.preventDefault();
      if (confirming) return;
      confirming = true;
      const revision = workRevision;
      try {
        const choice = await dialog.showMessageBox(win, {
          type: 'question', message: 'Quit Pepper?',
          detail: 'Unsent attachments and changes in progress may be lost.',
          buttons: ['Keep open', 'Quit'], defaultId: 0, cancelId: 0,
        });
        if (choice.response !== 1 || win.isDestroyed() || (busy && revision !== workRevision)) return;
        approval = workRevision;
        win.close();
      } catch {
        approval = undefined;
      } finally { confirming = false; }
    });
  }
  if (source) {
    win.on('blur', stageInBackground);
    win.on('hide', stageInBackground);
    app.once('will-quit', event => {
      clearTimeout(timer);
      win.off('blur', stageInBackground);
      win.off('hide', stageInBackground);
      stop.abort();
      // Closing to the tray is not a quit. At actual quit, never wait for
      // the network or launch a second installer.
      if (!staged || busy || nodeGate || phase !== 'ready') return;
      event.preventDefault();
      const signal = AbortSignal.timeout(15_000);
      void launch(staged, () => !busy && !signal.aborted, false)
        .catch(() => console.warn('Could not apply update on quit'))
        .finally(() => app.quit());
    });
  }
  return { checkForUpdates, setForeground };
}

module.exports = { install, launchUpdate, attach, prune };
