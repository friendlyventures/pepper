'use strict';

// Sandboxed, isolated world. No app preload, Pepper IPC or network. A page
// has exactly one role for its lifetime and sees no call or account IDs.
const { contextBridge, ipcRenderer: ipc } = require('electron');
const codec = 'avc1.42E01F';
const decoderConfig = { codec, optimizeForLatency: true };
const limit = 512 * 1024;
const report = (...args) => ipc.send('picture', ...args);
const canvas = () => document.querySelector('canvas');
function encoderConfig(width, height) {
  return { codec, width, height, avc: { format: 'annexb' }, latencyMode: 'realtime',
    bitrate: 2_000_000, framerate: 30 };
}

async function testCodec() {
  // A supported configuration can still fail to open an actual encoder.
  // Require a constrained-baseline Annex B key frame with in-band SPS/PPS,
  // then independently decode and sample the result. No sensors involved.
  const config = encoderConfig(1280, 720);
  if (!(await VideoEncoder.isConfigSupported(config)).supported ||
      !(await VideoDecoder.isConfigSupported(decoderConfig)).supported) return false;
  const patch = new OffscreenCanvas(1280, 720);
  const ctx = patch.getContext('2d');
  ctx.fillStyle = 'red';
  ctx.fillRect(0, 0, 1280, 720);
  let good = false;
  const encodeSet = [];
  const encoder = new VideoEncoder({ output: chunk => encodeSet.push(chunk), error() {} });
  const decoder = new VideoDecoder({
    output(frame) {
      try {
        ctx.drawImage(frame, 0, 0);
        const [r, g, b] = ctx.getImageData(320, 240, 1, 1).data;
        good = frame.displayWidth === 1280 && frame.displayHeight === 720 && r > 200 && g < 40 && b < 40;
      } finally { frame.close(); }
    }, error() {},
  });
  try {
    encoder.configure(config);
    const frame = new VideoFrame(patch, { timestamp: 1000 });
    try { encoder.encode(frame, { keyFrame: true }); } finally { frame.close(); }
    await encoder.flush();
    const [key] = encodeSet;
    if (key?.type !== 'key' || key.byteLength > limit) return false;
    const bytes = new Uint8Array(key.byteLength);
    key.copyTo(bytes);
    const units = new Set();
    for (let i = 3; i < bytes.length; i++) {
      if (bytes[i - 3] || bytes[i - 2] || bytes[i - 1] !== 1) continue;
      const type = bytes[i] & 31;
      if (type === 7 && (bytes[i + 1] !== 66 || !(bytes[i + 2] & 64))) return false;
      units.add(type);
    }
    if (![7, 8, 5].every(type => units.has(type))) return false;
    ctx.clearRect(0, 0, 1280, 720);
    decoder.configure(decoderConfig);
    decoder.decode(key);
    await decoder.flush();
    return good;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    if (decoder.state !== 'closed') decoder.close();
  }
}

function fit(w, h) {
  const ratio = Math.min(1, 1280 / Math.max(w, h), 720 / Math.min(w, h));
  return [w, h].map(n => Math.floor(n * ratio / 2) * 2);
}

// Match cameraFit in mobile/callPreview.ts without importing app code
// into the sandbox. Re-evaluate on resize even with a stationary picture.
function fitCamera(target, tile, inline) {
  const close = Math.abs(window.innerWidth / window.innerHeight - target.width / target.height) < 0.15;
  target.style.objectFit = tile || (inline && close) ? 'cover' : 'contain';
}

function capture(camera) {
  let tile = false;
  let stream, encoder, reader, started = false, pending = 0, nextKey = true, at = 0;
  let lastKey = -Infinity, repair, dead = false;
  const reset = () => {
    if (dead) return;
    dead = true;
    clearTimeout(repair);
    stream?.getTracks().forEach(track => track.stop());
    reader?.cancel().catch(() => {});
    if (encoder && encoder.state !== 'closed') encoder.close();
    report('end');
  };
  const output = chunk => {
    if (dead) return;
    if (pending >= 2 || chunk.byteLength > limit) {
      requestKey();
      return;
    }
    const keyframe = chunk.type === 'key';
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    pending++;
    report('packet', { width: canvas().width, height: canvas().height,
      timestamp: chunk.timestamp, keyframe }, data);
  };
  function flush() {
    clearTimeout(repair);
    if (dead || !encoder || !started) return;
    if (encoder.encodeQueueSize >= 2 || pending >= 2) {
      // The final, stationary frame must survive transient queue pressure.
      nextKey = true;
      repair = setTimeout(flush, 120);
      return;
    }
    at = Math.max(at + 1, Math.floor(performance.now() * 1000));
    const keyFrame = nextKey || at - lastKey >= 2_000_000;
    const frame = new VideoFrame(canvas(), { timestamp: at });
    try {
      encoder.encode(frame, { keyFrame });
      nextKey = false;
      if (keyFrame) lastKey = at;
    } catch { reset(); } finally { frame.close(); }
  }
  // A static shared window can stop generating capture events entirely.
  function requestKey() {
    nextKey = true;
    clearTimeout(repair);
    if (!dead && started) repair = setTimeout(flush, 100);
  }
  async function run(track) {
    reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
    const target = canvas();
    const ctx = target.getContext('2d', { alpha: false });
    let last = 0;
    while (!dead) {
      const { done, value: frame } = await reader.read();
      if (done) break;
      try {
        if (dead || track.readyState !== 'live' || track.muted) break;
        const now = performance.now();
        if (camera && !nextKey && now - last < 30) continue;
        last = now;
        const [width, height] = fit(frame.displayWidth, frame.displayHeight);
        if (Math.min(width, height) < 16) break;
        if (!encoder || width !== target.width || height !== target.height) {
          encoder?.close();
          target.width = width;
          target.height = height;
          if (camera) fitCamera(target, tile, true);
          const active = new VideoEncoder({
            output(chunk) { if (encoder === active) output(chunk); },
            error() { if (encoder === active) reset(); },
          });
          encoder = active;
          encoder.configure(encoderConfig(width, height));
          nextKey = true;
        }
        ctx.drawImage(frame, 0, 0, width, height);
        flush();
      } finally { frame.close(); }
    }
    reset();
  }

  // Keep per-origin device IDs in this isolated world. The picker gets
  // labels only, and can refer back to this one snapshot by index.
  let claimed = false, cameras;
  if (camera) contextBridge.exposeInMainWorld('cameraOptions', async () => {
    if (dead || claimed || cameras) return [];
    cameras = [];
    const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    if (dead || claimed || !list.length || list.length > 16) return [];
    const ids = list.map(d => d.deviceId);
    if (ids.length > 1 && (ids.some(id => !id) || new Set(ids).size !== ids.length)) return [];
    cameras = ids;
    return list.map(d => d.label.slice(0, 96));
  });
  contextBridge.exposeInMainWorld('acquire', async index => {
    if (dead || claimed) return false;
    claimed = true;
    try {
      if (camera && (!Number.isInteger(index) || index < 0 || !cameras || index >= cameras.length)) return false;
      const device = camera && cameras[index];
      cameras = undefined;
      const video = { frameRate: { max: 30 } };
      if (device) video.deviceId = { exact: device };
      stream = camera
        ? await navigator.mediaDevices.getUserMedia({ audio: false,
          video: { ...video, width: { ideal: 1280 }, height: { ideal: 720 } } })
        : await navigator.mediaDevices.getDisplayMedia({ audio: false, video });
      const [track] = stream.getVideoTracks();
      if (dead || !track || track.readyState !== 'live' ||
          (device && track.getSettings().deviceId !== device)) {
        stream.getTracks().forEach(t => t.stop());
        return false;
      }
      track.onended = reset;
      track.onmute = reset;
      ipc.on('picture', (_, action) => {
        if (action === 'start' && !started) {
          started = true;
          run(track).catch(reset);
        } else if (action === 'force') requestKey();
        else if (action === 'ack') pending = Math.max(0, pending - 1);
      });
      if (camera) {
        canvas().style.transform = 'scaleX(-1)';
        window.addEventListener('resize', () => fitCamera(canvas(), tile, true));
        ipc.on('picture', (_, action, inset) => {
          if (action !== 'preview') return;
          tile = inset;
          fitCamera(canvas(), tile, true);
          canvas().style.cursor = tile ? 'grab' : 'default';
        });
      }
      return true;
    } catch {
      // A dismissed picker is an ungranted acquisition, not withdrawal
      // of an active track. The caller closes this single-use worker.
      stream?.getTracks().forEach(track => track.stop());
      return false;
    }
  });
}

function display() {
  let decoder, width, height, inline = false;
  window.addEventListener('resize', () => fitCamera(canvas(), false, inline));
  const reset = () => {
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = undefined;
    report('repair');
  };
  ipc.on('picture', (_, op, meta, bytes) => {
    const target = canvas();
    if (op === 'scene') {
      const { panX, panY, zoom } = meta;
      // The detached viewer fits the whole image, even before another
      // frame arrives. Only the inline camera fills its stage.
      inline = meta.cover;
      fitCamera(target, false, inline);
      target.style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + zoom + ')';
      target.style.cursor = zoom > 1 ? 'grab' : 'default';
      return;
    }
    if (op !== 'frame') return;
    try {
      if (!decoder || width !== meta.width || height !== meta.height) {
        if (!meta.keyframe) return reset();
        decoder?.close();
        ({ width, height } = meta);
        const active = new VideoDecoder({
          output(frame) {
            try {
              if (active !== decoder) return;
              if (frame.displayWidth !== width || frame.displayHeight !== height) return reset();
              if (target.width !== width || target.height !== height) {
                target.width = width;
                target.height = height;
                fitCamera(target, false, inline);
              }
              target.getContext('2d', { alpha: false }).drawImage(frame, 0, 0);
            } finally { frame.close(); }
          }, error() { if (decoder === active) reset(); },
        });
        decoder = active;
        decoder.configure(decoderConfig);
      }
      if (decoder.decodeQueueSize >= 3) return reset();
      decoder.decode(new EncodedVideoChunk({ data: bytes, timestamp: meta.timestamp,
        type: meta.keyframe ? 'key' : 'delta' }));
    } catch { reset(); } finally { report('ack'); }
  });
}

if (process.sandboxed && window.isSecureContext && location.protocol === 'pepper-app:') {
  switch (location.hostname) {
    case 'probe':
      contextBridge.exposeInMainWorld('probe', async (test) => {
        const devices = await Promise.race([
          navigator.mediaDevices.enumerateDevices().catch(() => []),
          new Promise(resolve => setTimeout(() => resolve([]), 850)),
        ]);
        const camera = devices.some(device => device.kind === 'videoinput');
        const codec = !!test && !!window.MediaStreamTrackProcessor && await testCodec().catch(() => false);
        return { camera, codec };
      });
      break;
    case 'camera': capture(true); break;
    case 'screen': capture(false); break;
    case 'display': display(); break;
  }
}
