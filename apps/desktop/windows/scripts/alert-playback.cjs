'use strict';

// Node launches a disposable, hidden Electron page. OfflineAudioContext never
// touches a playback device. Pass the packaged, voice-enabled transport to
// check the actual incoming WAV linked into the installer as well.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pepper-alert-'));
  try {
    const incoming = fs.readFileSync(path.join(__dirname, '../../../../packages/call-tones/incoming.wav'));
    if (process.argv[2]) {
      const offset = fs.readFileSync(process.argv[2]).indexOf(incoming);
      assert.ok(offset >= 0, 'Installed helper is missing the Pepper ringtone');
      console.log('Verified packaged ringtone bytes:', incoming.length);
    }
    fs.writeFileSync(path.join(profile, 'incoming.wav'), incoming);
    if (process.platform === 'win32') {
      // Some Windows Server images have no desktop sound scheme. Do not
      // enable sounds or mistake an absent scheme for playback evidence.
      const media = path.join(process.env.SystemRoot, 'Media');
      for (const event of ['Notification.Default', 'Notification.Looping.Call']) {
        const file = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          '(Get-Item -ErrorAction SilentlyContinue "HKCU:\\AppEvents\\Schemes\\Apps\\.Default\\' +
          event + '\\.Current") | ForEach-Object { $_.GetValue("") }'], {encoding: 'utf8'}).trim();
        if (!file || path.dirname(file).toLowerCase() !== media.toLowerCase() ||
            path.extname(file).toLowerCase() !== '.wav' || !fs.existsSync(file)) {
          console.log(event, 'no Windows Media mapping on this runner, unmeasured');
          continue;
        }
        fs.copyFileSync(file, path.join(profile, event + '.wav'));
      }
    }
    execFileSync(require('electron'), [__filename, profile, '--mute-audio'], { stdio: 'inherit', timeout: 30000 });
  } finally {
    fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5});
  }
} else {
  const { app, BrowserWindow } = require('electron');
  const profile = process.argv[2];
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.dock?.hide();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false } });
    await win.loadURL('about:blank');
    for (const file of fs.readdirSync(profile).filter(name => name.endsWith('.wav'))) {
      const bytes = fs.readFileSync(path.join(profile, file)).toString('base64');
      const loop = file !== 'Notification.Default.wav';
      const result = await win.webContents.executeJavaScript('(' + measure + ')("' + bytes + '",' + loop + ')');
      console.log(file, result);
      assert.ok(result.firstRms > 0.0001, 'No measurable playback');
      if (loop) assert.ok(result.secondRms > 0.0001, 'No repeated ring');
      assert.equal(result.afterStopPeak, 0);
    }
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}

async function measure(bytes, loop) {
  const rate = 48000;
  const data = Uint8Array.from(atob(bytes), c => c.charCodeAt(0));
  const buffer = await new OfflineAudioContext(1, 1, rate).decodeAudioData(data.buffer);
  const size = buffer.length;
  const stop = size * (loop ? 2 : 1);
  const context = new OfflineAudioContext(1, stop + 4800, rate);
  const source = new AudioBufferSourceNode(context, { buffer, loop });
  source.connect(context.destination);
  source.start();
  source.stop(stop / rate);
  const samples = (await context.startRendering()).getChannelData(0);
  const rms = start => Math.sqrt(samples.subarray(start, start + size).reduce((sum, x) => sum + x*x, 0) / size);
  const afterStopPeak = samples.subarray(stop + 1).reduce((peak, x) => Math.max(peak, Math.abs(x)), 0);
  return { rate, size, firstRms: rms(0), secondRms: loop ? rms(size) : 0, afterStopPeak };
}
