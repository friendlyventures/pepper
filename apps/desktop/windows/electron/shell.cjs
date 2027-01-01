'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');

const appURL = 'pepper-app://local/index.html';

// Electron's native menus need a bitmap, unlike the renderer's Lucide SVGs.
function menuIcon(nativeImage, name) {
  return nativeImage?.createFromPath(path.join(__dirname, 'menu', name + '.png')).resize({ width: 16 });
}

const jpegPrefix = 'data:image/jpeg;base64,';
const pngPrefix = 'data:image/png;base64,';
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');
const mp4Prefix = 'data:video/mp4;base64,';
const internetZone = '[ZoneTransfer]\r\nZoneId=3\r\n';
const maxPhoto = 8 * 1024 * 1024;
const maxMovie = 64 * 1024 * 1024;
const maxFile = 4 * 1024 * 1024;

// The main frame of this one window is the only principal with IPC access.
function isTrusted(event, win) {
  const frame = event.senderFrame;
  return !win.isDestroyed() && event.sender === win.webContents &&
    !!frame && frame === win.webContents.mainFrame && frame.url === appURL;
}

function textMenu(win, params) {
  const { frame, editFlags: flags, formControlType } = params;
  const current = () => !win.isDestroyed() && frame && frame === win.webContents.mainFrame && frame.url === appURL;
  if (!current()) return [];
  // Leave message and media actions to the renderer unless text is selected.
  if (!params.isEditable) return params.selectionText && flags.canCopy ? [{ role: 'copy' }] : [];

  const items = [];
  const password = formControlType === 'input-password';
  if (!password && params.misspelledWord) {
    for (const word of params.dictionarySuggestions.slice(0, 5)) {
      items.push({
        label: word.replaceAll('&', '&&'),
        click: () => {
          // Let Chromium replace its marked range and notify the controlled editor.
          if (current()) win.webContents.replaceMisspelling(word);
        },
      });
    }
    if (!items.length) items.push({ label: 'No suggestions', enabled: false });
    items.push({ type: 'separator' });
  }
  return items.concat([
    { role: 'undo', enabled: flags.canUndo },
    { role: 'redo', enabled: flags.canRedo },
    { type: 'separator' },
    { role: 'cut', enabled: !password && flags.canCut },
    { role: 'copy', enabled: !password && flags.canCopy },
    { role: 'paste', enabled: flags.canPaste },
    { role: 'delete', enabled: flags.canDelete },
    { type: 'separator' },
    { role: 'selectAll', enabled: flags.canSelectAll },
  ]);
}

function invitation(args) {
  // A canonicalized URI may include a root slash before the query.
  for (const value of args) {
    if (typeof value !== 'string' || value.length > 600) continue;
    const link = value.replace(/^pepper:\/\/(connect|contact|invite|pair)\/\?/, 'pepper://$1?');
    // Only forward recognized activation hosts. The renderer validates the
    // complete payload, including malformed links that need a visible error.
    if (/^pepper:\/\/(?:connect|contact|invite|pair)(?:\?[^\s\\#"<>\p{Cc}]*)?$/u.test(link)) return link;
  }
}

function externalURL(value) {
  if (typeof value !== 'string' || value.length > 8192 || !/^https?:\/\/[^/]/i.test(value)
    || /[\x00-\x20\x7f\\"]/.test(value)) return null;
  const url = URL.parse(value);
  if (!url || !url.hostname || url.username || url.password) return null;
  return url.href;
}

function decodePhoto(value) {
  if (typeof value !== 'string') return null;
  // Both portraits and chat photos can be PNG. Bound IHDR before native decoding.
  if (value.startsWith(pngPrefix)) {
    if (value.length > pngPrefix.length + Math.ceil(maxPhoto / 3) * 4) return null;
    const payload = value.slice(pngPrefix.length);
    const bytes = Buffer.from(payload, 'base64');
    if (bytes.length < 57 || bytes.length > maxPhoto || !bytes.subarray(0, 16).equals(pngHeader) ||
      !bytes.subarray(-12).equals(pngEnd) || bytes.toString('base64') !== payload) return null;
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    return width && height && Math.max(width, height) <= 2560 ? bytes : null;
  }
  if (!value.startsWith(jpegPrefix + '/9j/') ||
    value.length > jpegPrefix.length + Math.ceil(maxPhoto / 3) * 4) return null;
  const payload = value.slice(jpegPrefix.length);
  const bytes = Buffer.from(payload, 'base64');
  return bytes.length <= maxPhoto && bytes.toString('base64') === payload && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9
    ? bytes : null;
}

function palette(dark) {
  const colors = require('electron').app?.isPackaged
    ? require('./pepper.json') : require('../../../../packages/brand/pepper.json');
  return dark ? colors.ember : colors.cayenne;
}

function appIcon(app) {
  if (process.platform === 'linux') return app.isPackaged
    ? path.join(process.resourcesPath, 'assets/pepper.png')
    : path.resolve(__dirname, '../../../mobile/assets/icon.png');
  return app.isPackaged ? path.join(process.resourcesPath, 'bin/pepper.ico')
    : path.join(__dirname, '../assets/pepper.ico');
}

function caption(dark) {
  return { color: '#00000000', symbolColor: palette(dark).text, height: 32 };
}

// Even the suggested name is untrusted. Never let it choose a directory,
// device, alternate data stream, or a misleading right-to-left extension.
function validLeaf(name) {
  return typeof name === 'string' && !!name && name === name.trim() && !name.endsWith('.') &&
    !/[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufffd]/.test(name) &&
    !/^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/i.test(name);
}

// Native Save As bypasses Chromium's download protection. Tag the temporary
// file as Internet content before exposing it under the chosen name.
async function saveDownload(win, dialog, filePath, bytes) {
  const temp = path.join(path.dirname(filePath), '.pepper-' + randomUUID() + '.tmp');
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(bytes).finally(() => handle.close());
    return await publishDownload(win, dialog, temp, filePath);
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
}

async function publishDownload(win, dialog, temp, filePath) {
  if (process.platform === 'win32') {
    try {
      await fs.writeFile(temp + ':Zone.Identifier', internetZone);
    } catch (error) {
      // FAT/exFAT cannot store named streams. libuv maps Windows'
      // ERROR_INVALID_NAME to ENOENT. Check that the base file still exists.
      if (!['ENOTSUP', 'EINVAL', 'ENOENT'].includes(error.code) || !(await fs.stat(temp)).isFile()) throw error;
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', message: 'Save without Windows download protection?',
        detail: 'This drive cannot store the security label Windows uses to warn you before opening a downloaded file. Only continue if you trust the sender and the file.',
        buttons: ['Cancel', 'Save anyway'], defaultId: 0, cancelId: 0,
      });
      if (response !== 1) {
        await fs.unlink(temp);
        return false;
      }
    }
  }
  await fs.rename(temp, filePath);
  return true;
}

// Chromium may supply just a flattened PNG for registered clipboard formats.
// Never return arbitrary native formats, filenames, HTML or remote URLs.
async function pastedClip(clipboard) {
  const [item] = await clipboard.read();
  if (!item) return null;
  let png;
  for (const format of item.types) {
    const raw = /^electron application\/osclipboard;format="([^"]+)"$/i.exec(format)?.[1] ?? format;
    // Prefer the original registered Windows PNG over a flattened bitmap
    // preview, but only after checking for an animated source.
    if (/^png$/i.test(raw) || (raw !== format && raw === 'image/png')) png = format;
    const type = /^(?:gif|image\/gif)$/i.test(raw) ? 'image/gif' :
      /^(?:webp|image\/webp)$/i.test(raw) ? 'image/webp' :
      /^(?:video\/mp4|video\/quicktime)$/i.test(raw) ? 'video/mp4' : undefined;
    if (!type) continue;
    const blob = await item.getType(format);
    if (blob.size > 20 * 1024 * 1024) return { tooLarge: true };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const prefix = String.fromCharCode(...bytes.subarray(0, 12));
    if ((type === 'image/gif' && /^GIF8[79]a/.test(prefix)) ||
        (type === 'image/webp' && prefix.startsWith('RIFF') && prefix.endsWith('WEBP')) ||
        (type === 'video/mp4' && prefix.slice(4, 8) === 'ftyp')) return { type, bytes };
  }
  if (png) {
    const blob = await item.getType(png);
    if (blob.size > 40 * 1024 * 1024) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (pngHeader.equals(bytes.subarray(0, 16))) return { type: 'image/png', bytes };
  }
  return null;
}

// Windows CF_HDROP needs a real file that outlives the menu and the app.
// Keep it in the app profile and expire only files created by this bridge.
async function pruneClips(folder) {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of await fs.readdir(folder)) {
    if (!/^Pepper-(GIF|Video)-[0-9a-f-]{36}\.mp4$/.test(name)) continue;
    const file = path.join(folder, name);
    const stat = await fs.lstat(file).catch(() => null);
    if (stat?.isFile() && stat.mtimeMs < cutoff) await fs.unlink(file).catch(() => {});
  }
}

function install(win, { app, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, shell } = require('electron')) {
  function handle(channel, action) {
    ipcMain.handle(channel, (event, value) => {
      if (!isTrusted(event, win)) throw new Error('Untrusted request');
      return action(value);
    });
  }
  handle('shell:dark', value => {
    if (typeof value === 'boolean' && ['win32', 'linux'].includes(process.platform)) {
      win.setTitleBarOverlay(caption(value));
    }
  });
  handle('shell:paste-clip', () => pastedClip(clipboard));
  handle('shell:regular-file', async source => {
    if (typeof source !== 'string' || !path.isAbsolute(source) || source.includes('\0')) return false;
    // Reject network/device paths and alternate data streams before touching disk.
    if (process.platform === 'win32' && !/^[a-z]:\\[^:]+$/i.test(source)) return false;
    const info = await fs.lstat(source).catch(() => null);
    return !!info?.isFile();
  });
  if (process.platform === 'win32' && app) {
    const addon = () => require(app.isPackaged
      ? path.join(process.resourcesPath, 'bin', 'pepper-outgoing.node')
      : path.join(__dirname, '../outgoing/pepper-outgoing.node'));
    // Reap expired exports at startup. A missing helper in development
    // should only disable Share, never prevent opening the main window.
    try { addon(); } catch { /* report on the next explicit Share request */ }
    handle('shell:share-stage', ({ action, id, name, data, offset, size }) =>
      addon().stage(action, id, name, data, offset, size));
    handle('shell:share-present', ({ id, text }) => {
      if (!win.isFocused()) throw new Error('Return to Pepper to share.');
      addon().present(win.getNativeWindowHandle().readBigUInt64LE(), id, text);
    });
    const reader = require('./document-reader.cjs').createReader(app.getPath('userData'), internetZone, file => {
      if (!win.isFocused()) throw new Error('Return to Pepper to choose a reader.');
      addon().openDocumentWith(win.getNativeWindowHandle().readBigUInt64LE(), file);
    });
    handle('shell:open-document-with', reader);
  } else if (process.platform === 'linux' && app) {
    const profile = app.getPath('userData');
    const share = require('./linux-share.cjs').createShare(profile, win, { dialog, clipboard, ClipboardItem, shell });
    handle('shell:share-stage', share.stage);
    handle('shell:share-present', share.present);
    // Reveal the temporary file; never auto-launch a sender's document.
    handle('shell:open-document-with', require('./document-reader.cjs').createReader(profile, null, file => {
      if (!win.isFocused()) throw new Error('Return to Pepper to view the file.');
      shell.showItemInFolder(file);
    }));
  }
  const clips = app && path.join(app.getPath('userData'), 'Clipboard');
  let copySequence = 0;
  if (clips) void pruneClips(clips).catch(() => {});
  handle('shell:copy-clip', async value => {
    const { uri, kind } = value ?? {};
    let bytes;
    if (kind === 'video' && uri instanceof ArrayBuffer && uri.byteLength <= maxMovie) {
      // Explicit user copy of a gallery Blob. Never resolve a renderer URL.
      bytes = Buffer.from(uri);
    } else {
      if ((kind !== 'gif' && kind !== 'video') || typeof uri !== 'string' || !uri.startsWith(mp4Prefix) ||
          uri.length > mp4Prefix.length + Math.ceil(maxFile / 3) * 4) throw new Error('Invalid video');
      const payload = uri.slice(mp4Prefix.length);
      bytes = Buffer.from(payload, 'base64');
      if (bytes.length > maxFile || bytes.toString('base64') !== payload) throw new Error('Invalid video');
    }
    if (bytes.toString('latin1', 4, 8) !== 'ftyp' || !bytes.includes('avcC')) throw new Error('Invalid video');
    const name = 'Pepper-' + (kind === 'gif' ? 'GIF' : 'Video') + '-' + randomUUID() + '.mp4';
    const request = ++copySequence;
    const file = path.join(clips, name);
    await fs.mkdir(clips, { recursive: true, mode: 0o700 });
    const handle = await fs.open(file, 'wx', 0o600);
    try {
      await handle.writeFile(bytes).finally(() => handle.close());
      if (process.platform === 'win32') await fs.writeFile(file + ':Zone.Identifier', internetZone);
      if (request !== copySequence || win.isDestroyed()) throw new Error('Copy canceled');
      await clipboard.write([new ClipboardItem({ 'text/uri-list': pathToFileURL(file).href })]);
      void pruneClips(clips).catch(() => {});
    } catch {
      await fs.unlink(file).catch(() => {});
      throw new Error('Could not copy video');
    }
  });
  async function chooseFile(name) {
    if (!validLeaf(name) || Buffer.byteLength(name) > 180) throw new Error('Invalid file');
    const { canceled, filePath } = await dialog.showSaveDialog(win, { title: 'Save file', defaultPath: name });
    if (canceled || !filePath) return;
    if (!validLeaf(path.win32.basename(filePath)) || filePath.slice(2).includes(':')) {
      throw new Error('Choose a valid file name');
    }
    return filePath;
  }
  if (app) require('./large-files.cjs').install(win, handle, app.getPath('userData'),
    chooseFile, (temp, filePath) => publishDownload(win, dialog, temp, filePath));
  handle('shell:save-file', async value => {
    const { name, jpeg } = value ?? {};
    if (typeof jpeg !== 'string' || !jpeg || jpeg.length > Math.ceil(maxFile / 3) * 4) {
      throw new Error('Invalid file');
    }
    const bytes = Buffer.from(jpeg, 'base64');
    if (bytes.length > maxFile || bytes.toString('base64') !== jpeg) throw new Error('Invalid file');
    const filePath = await chooseFile(name);
    if (!filePath) return;
    try {
      await saveDownload(win, dialog, filePath, bytes);
    } catch {
      throw new Error('Could not save the file');
    }
  });
  async function approvedLink(value) {
    const labeled = typeof value !== 'string';
    const url = externalURL(labeled ? value?.confirm : value);
    if (!url) throw new Error('Invalid web address');
    if (labeled) {
      const { response } = await dialog.showMessageBox(win, {
        message: `Open ${new URL(url).host}?`, detail: url,
        buttons: ['Cancel', 'Open'], defaultId: 1, cancelId: 0,
      });
      if (response !== 1 || win.isDestroyed()) return;
    }
    return url;
  }
  let browsing = false;
  handle('shell:browse', async value => {
    if (browsing) throw new Error('Browser already open');
    browsing = true;
    try {
      const url = await approvedLink(value);
      if (url && !win.isDestroyed()) await require('./browser-window.cjs').open(win, url);
      // Cancelling confirmation also consumes the tap. Never fall through
      // to a second open in the system browser.
      return true;
    } catch {
      throw new Error('Could not open the link');
    } finally {
      browsing = false;
    }
  });
  handle('shell:open', async value => {
    const url = await approvedLink(value);
    if (!url) return;
    try {
      await shell.openExternal(url);
    } catch {
      // Native errors can contain private URLs including shared coordinates.
      throw new Error('Could not open the link');
    }
  });
  // Only display validated text. Never spread worker options (role, accelerator,
  // submenu, icon) into a native menu.
  function validLabels(labels) {
    return Array.isArray(labels) && labels.length > 0 && labels.length <= 8 &&
      Array.from(labels).every(s => typeof s === 'string' && s.trim() && Buffer.byteLength(s) <= 256 &&
        !/[\u0000-\u001f\u007f-\u009f]/.test(s));
  }
  function choices(labels, resolve) {
    return labels.map((label, index) => ({
      label: label.replaceAll('&', '&&'), click: () => resolve(index),
    }));
  }
  function actionMenu(value, label, icon, mutes) {
    const { x, y } = value ?? {};
    const [width, height] = win.getContentSize();
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        x < 0 || x > width || y < 0 || y > height) return false;
    return new Promise(resolve => {
      const items = [{ label, icon: icon && menuIcon(nativeImage, icon), click: () => resolve(true) }];
      if (mutes) {
        const options = choices(mutes, resolve);
        items.push(options.length === 1 ? options[0] : { label: 'Mute…', submenu: options });
      }
      Menu.buildFromTemplate(items).popup({ window: win, x, y, callback: () => resolve(false) });
    });
  }
  handle('shell:pin-menu', value => typeof value?.pinned === 'boolean' &&
    (value.mutes === undefined || validLabels(value.mutes)) &&
    actionMenu(value, value.pinned ? 'Unpin chat' : 'Pin chat', value.pinned ? 'pin-off' : 'pin', value.mutes));
  handle('shell:times-menu', value => typeof value?.visible === 'boolean' &&
    actionMenu(value, value.visible ? 'Hide Times' : 'Show Times'));
  handle('shell:shared-media-menu', value => actionMenu(value, 'Show in Chat'));
  handle('shell:choice-menu', value => {
    const { x, y, labels } = value ?? {};
    const [width, height] = win.getContentSize();
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > width || y < 0 || y > height ||
        !validLabels(labels)) return null;
    return new Promise(resolve => {
      Menu.buildFromTemplate(choices(labels, resolve)).popup({ window: win, x, y, callback: () => resolve(null) });
    });
  });
  handle('shell:search-menu', value => {
    const { x, y, options } = value ?? {};
    const [width, height] = win.getContentSize();
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        x < 0 || x > width || y < 0 || y > height) return null;
    const choices = [
      ['reply', 'Reply'], ['forward', 'Forward'], ['edit', options?.caption === true ? 'Edit caption' : 'Edit'],
      ['copyLink', 'Copy link'], ['copy', 'Copy text'], ['select', 'Select'],
    ].filter(([action]) => options?.[action] === true);
    if (!choices.length) return null;
    return new Promise(resolve => {
      Menu.buildFromTemplate(choices.map(([action, label]) => ({ label, click: () => resolve(action) })))
        .popup({ window: win, x, y, callback: () => resolve(null) });
    });
  });
  handle('shell:news-menu', value => actionMenu(value, 'Unsubscribe'));
  // Only return a fixed choice. Copy and Save As validate the photo separately.
  handle('shell:photo-menu', value => {
    const { x, y } = value ?? {};
    const [width, height] = win.getContentSize();
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        x < 0 || x > width || y < 0 || y > height) throw new Error('Unexpected menu arguments');
    return new Promise(resolve => {
      Menu.buildFromTemplate([
        ...(value.reply === true ? [{ label: 'Reply', accelerator: 'Ctrl+R', click: () => resolve('reply') }] : []),
        ...(value.showInChat === true ? [{ label: 'Show in Chat', click: () => resolve('showInChat') }] : []),
        { label: 'Copy', enabled: value.canCopy !== false, icon: menuIcon(nativeImage, 'copy'), click: () => resolve('copy') },
        { label: 'Save As…', icon: menuIcon(nativeImage, 'download'), accelerator: 'Ctrl+S', click: () => resolve('save') },
      ]).popup({ window: win, x, y, callback: () => resolve(null) });
    });
  });
  handle('shell:copy-photo', value => {
    const bytes = decodePhoto(value);
    if (!bytes) throw new Error('Photo unavailable');
    const image = nativeImage.createFromBuffer(bytes);
    const { width, height } = image.getSize();
    if (image.isEmpty() || !width || !height || Math.max(width, height) > 2560) {
      throw new Error('Invalid photo');
    }
    const png = new Blob([image.toPNG()], { type: 'image/png' });
    copySequence++;
    return clipboard.write([new ClipboardItem({ 'image/png': png })]);
  });
  handle('shell:save-photo', async value => {
    const bytes = decodePhoto(value);
    if (!bytes) throw new Error('Photo unavailable');
    const png = value.startsWith(pngPrefix);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save photo', defaultPath: png ? 'Photo.png' : 'Photo.jpg',
      filters: [png ? { name: 'PNG photo', extensions: ['png'] } : { name: 'JPEG photo', extensions: ['jpg', 'jpeg'] }],
    });
    if (canceled || !filePath) return false;
    const extension = png ? /^\.png$/i : /^\.jpe?g$/i;
    if (!extension.test(path.extname(filePath)) || filePath.slice(2).includes(':')) {
      throw new Error(png ? 'Choose a PNG file name' : 'Choose a JPEG file name');
    }
    try {
      return await saveDownload(win, dialog, filePath, bytes);
    } catch {
      throw new Error('Could not save the photo');
    }
  });
}

module.exports = { appURL, isTrusted, textMenu, invitation, externalURL, decodePhoto, palette, caption, appIcon, install };
