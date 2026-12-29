// Run with node scripts/gallery/smoke.cjs. No installer, preload or account required.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pepper-gallery-'));
  try {
    require('esbuild').buildSync({
      entryPoints: [path.join(__dirname, 'playback.jsx')], outfile: path.join(dir, 'gallery.js'),
      bundle: true, jsx: 'automatic', tsconfigRaw: {}, loader: { '.mp4': 'base64' },
      nodePaths: [path.resolve(__dirname, '../../node_modules')],
      alias: Object.fromEntries(Object.entries(require('../../tsconfig.json').compilerOptions.paths)
        .filter(([, [source]]) => source.startsWith('./src/adapters/'))
        .map(([name, [source]]) => [name, path.resolve(__dirname, '../..', source)])),
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    fs.writeFileSync(path.join(dir, 'index.html'),
      '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
      'script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src data:; media-src blob:">' +
      '<link rel="stylesheet" href="gallery.css"><div id="root"></div><script src="gallery.js"></script>');
    require('node:child_process').execFileSync(require('electron'), [__filename, dir],
      { stdio: 'inherit', timeout: 120_000 });
    // Also catch early exits without a failed process status.
    console.log(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const { app, BrowserWindow } = require('electron');
  const dir = process.argv[2];
  app.setPath('userData', dir);
  app.dock?.hide();
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 800, height: 560, show: false,
      webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true } });
    const page = win.webContents;
    page.on('render-process-gone', (_, info) => { console.error(info.reason); app.exit(1); });
    await page.loadFile(path.join(dir, 'index.html'));
    const peak = { workingSetSize: 0 };
    const sample = () => {
      const pid = page.getOSProcessId();
      const renderer = app.getAppMetrics().find(process => process.pid === pid);
      if (!renderer) return {}; // Reload may briefly replace the renderer.
      const { memory } = renderer;
      peak.workingSetSize = Math.max(peak.workingSetSize, memory.workingSetSize);
      if (memory.privateBytes !== undefined) peak.privateBytes = Math.max(peak.privateBytes ?? 0, memory.privateBytes);
      return { workingSetSize: memory.workingSetSize, privateBytes: memory.privateBytes };
    };
    const samples = { baseline: sample() };
    const timer = setInterval(sample, 75);
    for (const [step, color] of Object.entries({ poster: null, photos: null, first: 'red', next: 'blue', back: 'red',
      warm1: 'red', warm2: 'red', cancel: 'blue', switchAccount: 'blue', reopen: 'blue',
      reload: 'blue', evict: 'blue', close: null })) {
      if (step === 'reload') await page.loadFile(path.join(dir, 'index.html'));
      const state = await page.executeJavaScript('window.steps.' + step + '()', true);
      if (color) {
        // Check the compositor too. A decoded clip behind an opaque poster is not playback.
        const deadline = Date.now() + 4000;
        for (;;) {
          const image = await page.capturePage(undefined, { stayHidden: true });
          if (!image.isEmpty()) {
            const center = 4 * (4 * 9 + 4); // BGRA center of the 9 by 9 thumbnail.
            const [blue, green, red] = image.resize({ width: 9, height: 9 }).toBitmap().subarray(center);
            state.rgb = [red, green, blue];
            if (green < 85 && (color === 'red' ? red - blue : blue - red) > 140) break;
          }
          assert(Date.now() < deadline, step + ' expected ' + color + ', saw ' + state.rgb);
          await delay(75);
        }
      }
      samples[step] = { ...sample(), ...state };
    }
    await delay(1200);
    samples.settled = sample();
    clearInterval(timer);
    assert(peak.workingSetSize && (process.platform !== 'win32' || peak.privateBytes), 'Missing renderer metrics');
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({
      platform: process.platform, electron: process.versions.electron, rendererUnits: 'KiB', peak, samples,
    }, null, 2));
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
