'use strict';

// Run with node scripts/media-export-smoke.cjs. Exercise the actual bundled
// renderer codecs in a disposable Electron profile, without the user's app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pepper-media-export-'));
  try {
    const { buildSync } = require('esbuild');
    buildSync({
      // Shared mobile imports must use the standalone Windows dependency, as in Vite.
      alias: { 'base64-js': require.resolve('base64-js') },
      stdin: {
        contents: 'export * from "./src/prepareMedia";export * from "../shared/desktopMedia";export { copyPhoto, savePhoto } from "./src/shell";' +
          'export { BlobSource, CanvasSink, Input, MP4 } from "mediabunny";',
        resolveDir: path.join(__dirname, '..'),
      },
      bundle: true, globalName: 'media', outfile: path.join(profile, 'media.js'),
    });
    fs.writeFileSync(path.join(profile, 'index.html'),
      '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'self\' blob:">');
    execFileSync(require('electron'), [__filename, profile], { stdio: 'inherit', timeout: 60_000 });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  }
} else {
  const { app, BrowserWindow } = require('electron');
  const profile = process.argv[2];
  app.setPath('userData', profile);
  app.dock?.hide();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false } });
    const page = win.webContents;
    await page.loadFile(path.join(profile, 'index.html'));
    // The file shell is injected before loading the module in the app.
    await page.executeJavaScript('window.pepper={shell:{isRegularFile: async file => file instanceof File}}; void 0');
    await page.executeJavaScript(fs.readFileSync(path.join(profile, 'media.js'), 'utf8'));
    const { motionPhotoFixture, still } = await import('../../../mobile/test/motionPhotoFixture.mjs');
    const live = motionPhotoFixture();
    const prefix = 'data:image/jpeg;base64,';
    const uri = JSON.stringify(prefix + live.jpeg);
    await page.executeJavaScript(`
      window.copies = [];
      window.pepper.shell.copyPhoto = source => copies.push(source);
      window.pepper.shell.savePhoto = source => copies.push(source);
      media.copyPhoto(${uri}, ${live.motionSize}).then(() => media.savePhoto(${uri}, ${live.motionSize}));
    `);
    await assert.rejects(page.executeJavaScript(`media.savePhoto(${uri}, ${live.motionSize + 1})`));
    assert.deepEqual(await page.executeJavaScript('copies'), Array(2).fill(prefix + still.toString('base64')));
    console.log('Verified Live Photo copy and save contain only the exact still, with no motion or audio.');
    const clip = fs.readFileSync(path.resolve(__dirname, '../../../node/tests/fixtures/clip.mp4'));
    const marker = 'PRIVATE-LOCATION';
    const tagged = Buffer.concat([clip, Buffer.from([0, 0, 0, 8 + marker.length]), Buffer.from('free' + marker)]);
    const result = await page.executeJavaScript('(' + check.toString() + ')(' + JSON.stringify(tagged.toString('base64')) + ')');
    assert.deepEqual(result.photo, [2560, 128, true, 0, 255]);
    if (result.video) {
      assert.deepEqual(result.video, [32, 24, 'gif']);
      console.log('Verified fresh MP4 export and removal of source metadata.');
      // The fixture's second rendition is a 10-bit, grayscale HLG ramp.
      const pair = fs.readFileSync(path.resolve(__dirname, '../../../node/tests/fixtures/hdr.mp4'));
      const uuid = pair.indexOf(Buffer.from('7b49453e797b470489184562ac3e31f0', 'hex'));
      assert.ok(uuid > 8);
      const hlg = pair.subarray(uuid + 16).toString('base64');
      const pixels = await page.executeJavaScript('(' + checkHdr.toString() + ')(' + JSON.stringify(hlg) + ')');
      if (pixels) {
        const [black, middle, white] = pixels;
        assert.ok(black < 45 && middle > black + 60 && white > middle + 8 && white > 190, String(pixels));
        console.log('Verified HLG to SDR conversion, including highlight gradation.', pixels);
      } else {
        console.warn('No Main10 decoder on this runner. Verified rejection of undecodable input.');
      }
    } else {
      console.warn('H.264 unavailable on this runner. Verified explicit rejection of the source clip.');
    }
    assert.equal(result.retained, false);
    assert.equal(result.originalAvailable, false);
    assert.equal(result.cancelled, true);
    console.log('Verified PNG alpha, sizing, cancellation and original-file permissions.');
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}

async function check(clip) {
  const controller = new AbortController();
  const render = draft => media.prepareDesktopMedia(draft, { canSendExtendedMedia: true }, controller.signal, () => true);
  const canvas = document.createElement('canvas');
  canvas.width = 3000;
  canvas.height = 150;
  const ctx = canvas.getContext('2d');
  ctx.fillRect(1500, 0, 1500, 150);
  const data = await new Promise(resolve => canvas.toBlob(resolve));
  const image = await media.prepareAttachment(new File([data], 'test.png', { type: 'image/png' }), true, false, { extended: true });
  const draft = media.selectDesktopQuality({ text: '', images: [image] }, 'high');
  const photo = (await render(draft)).images[0];
  const bytes = Uint8Array.fromBase64(photo.jpeg);
  const bitmap = await createImageBitmap(new Blob([bytes]));
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const alpha = x => ctx.getImageData(x, 20, 1, 1).data[3];
  const file = new File([Uint8Array.fromBase64(clip)], 'Pepper-GIF-' + crypto.randomUUID() + '.mp4', { type: 'video/mp4' });
  let video;
  try {
    video = await media.prepareAttachment(file, true);
    const source = await media.prepareAttachment(new File([file], 'movie.mp4', { type: 'video/mp4' }), true);
    const exported = (await render({ text: '', images: [source] })).images[0];
    if (exported.kind !== 'video' || atob(exported.jpeg).includes('PRIVATE-LOCATION')) throw new Error('Unsafe MP4 export');
    media.discardDesktopMedia([source]);
    if (media.previewVideoUrl(source)) throw new Error('Retained the local preview URL');
  } catch (error) {
    // Windows Server images can lack Media Foundation. Only allow a clear
    // rejection if Chromium independently reports missing AVC support.
    const encoder = await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 32, height: 24 });
    const decoder = await VideoDecoder.isConfigSupported({ codec: 'avc1.64000a' });
    if ((encoder.supported && decoder.supported) || !error.message.includes('playable video')) throw error;
  }
  controller.abort();
  return {
    photo: [photo.width, photo.height, photo.jpeg.startsWith('iVBOR'), alpha(1), alpha(2300)],
    video: video && [video.width, video.height, video.kind],
    retained: !!video && atob(video.jpeg).includes('PRIVATE-LOCATION'),
    originalAvailable: media.desktopMediaItems([image], true)[0].originalAvailable,
    cancelled: !(await render(draft)),
  };
}

async function checkHdr(hlg) {
  const file = new File([Uint8Array.fromBase64(hlg)], 'hlg.mp4', { type: 'video/mp4' });
  let source;
  try {
    source = await media.prepareAttachment(file, true, false, { extended: true, defaults: { videoQuality: 'high' } });
  } catch (error) {
    const decoder = await VideoDecoder.isConfigSupported({ codec: 'hvc1.2.4.L30.90' });
    if (decoder.supported || !error.message.includes('playable video')) throw error;
    return null;
  }
  const draft = { text: '', images: [source] };
  const result = await media.prepareDesktopMedia(draft, { canSendExtendedMedia: true }, new AbortController().signal, () => true);
  media.discardDesktopMedia([source]);
  const video = result.images[0];
  if (video.kind !== 'video' || video.hdrSize) throw new Error('Expected a standalone SDR clip.');
  const fileBytes = new Blob([Uint8Array.fromBase64(video.jpeg)]);
  const input = new media.Input({ formats: [media.MP4], source: new media.BlobSource(fileBytes) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (await track.getCodec() !== 'avc' || await track.hasHighDynamicRange()) throw new Error('Expected SDR AVC.');
    const { canvas } = await new media.CanvasSink(track).getCanvas(0);
    const row = canvas.getContext('2d').getImageData(0, 40, 160, 1).data;
    return [row[0], row[4 * 64], row[4 * 158]];
  } finally {
    input.dispose();
  }
}
