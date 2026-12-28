import '../parity/bridge';
import '../../src/chat.css';
import { createRoot } from 'react-dom/client';
import { ChatContext } from '../../../../mobile/chatContext';
import { GifPosterContext, GifPosters } from '../../src/gifPosters';
import { Gallery } from '../../src/chatPhotos';
import red from './red.mp4';
import blue from './blue.mp4';

// Silent AVC fixtures. Regenerate for each color with ffmpeg -f lavfi -i color=red:s=64x64:r=8:d=4
// -vf "drawbox=x=4:y=4:w=16:h=16:c=white:t=fill:enable=lt(mod(t\,1)\,0.5)" -c:v libx264
// -profile:v baseline -pix_fmt yuv420p -bsf:v filter_units=remove_types=6 -an red.mp4
const chunk = 1024 ** 2;
const size = 16 * chunk + 749;
const zeros = new Uint8Array(chunk).toBase64();
function firstChunk(data) {
  // Extend the movie with a free box to exercise deferred reads without a large fixture.
  const bytes = Uint8Array.fromBase64(data);
  const head = new Uint8Array(chunk);
  head.set(bytes);
  new DataView(head.buffer).setUint32(bytes.length, size - bytes.length);
  head.set(new TextEncoder().encode('free'), bytes.length + 4);
  return head.toBase64();
}
const items = ['A', 'B', 'C'].map(id => ({ id, body: id, sender: 'peer', recipient: 'room',
  image: { kind: 'video', width: 64, height: 64, size } }));
const reads = [];
let pending;
function check(value, reason) {
  if (!value) throw Error(reason);
}
async function until(test, reason) {
  const end = performance.now() + 8000;
  while (!test()) {
    check(performance.now() < end, reason);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

const root = createRoot(document.getElementById('root'));
function open(owner) {
  async function loadVideo(message, sink) {
    reads.push(owner + message.id);
    await sink.write(0, firstChunk(owner === 1 && message.id === 'A' ? red : blue));
    if (message.id === 'C') {
      const gate = Promise.withResolvers();
      pending = { sink, gate, rejected: false };
      await gate.promise;
      try { await sink.write(chunk, zeros); } catch { pending.rejected = true; }
      return;
    }
    for (let offset = chunk; offset < size; offset += chunk) {
      await sink.write(offset, size - offset >= chunk ? zeros : new Uint8Array(size - offset).toBase64());
    }
  }
  // Preserve the Gallery instance across an account change, even with identical message keys.
  root.render(<ChatContext.Provider value={{ account: { id: String(owner) }, loadVideo, connection: 'demo' }}>
    <GifPosterContext.Provider value={{ messages: new GifPosters(), previews: new GifPosters() }}>
      <Gallery items={items} start={{ message: items[0] }} dismiss={() => root.render(null)}/>
    </GifPosterContext.Provider>
  </ChatContext.Provider>);
}

const live = new Set();
const create = URL.createObjectURL.bind(URL);
const revoke = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = blob => {
  const url = create(blob);
  if (blob.type === 'video/mp4') live.add(url);
  return url;
};
URL.revokeObjectURL = url => { live.delete(url); revoke(url); };
const video = () => document.querySelector('.chat-viewer-stage video');
async function move(key, label) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key }));
  if (label) await until(() => video()?.getAttribute('aria-label') === label && video().readyState >= 2,
    'No AVC frame for ' + label);
}

async function play() {
  const el = video();
  check(live.has(el.src) && document.querySelectorAll('video').length === 1, 'Unexpected player');
  const ctx = document.createElement('canvas').getContext('2d');
  const blink = new Set();
  let frames = 0;
  function observe() {
    ctx.drawImage(el, 0, 0);
    blink.add(ctx.getImageData(10, 10, 1, 1).data[1] > 130);
    frames++;
    if (blink.size < 2 || frames < 3) el.requestVideoFrameCallback(observe);
  }
  el.requestVideoFrameCallback(observe);
  document.querySelector('button[aria-label="Play"]').click();
  await until(() => blink.size === 2 && frames >= 3 && !el.paused, 'No moving AVC frames');
  check(!document.querySelector('.chat-gif-poster'), 'Poster covered playback');
  return { frames, liveClips: live.size, reads: reads.length };
}

const next = () => move('ArrowRight', 'B');
const back = () => move('ArrowLeft', 'A');
async function warm() {
  for (let i = 0; i < 8; i++) { await next(); await back(); }
  check(reads.join() === '1A,1B' && live.size === 2, 'Adjacent clips were reloaded or leaked');
  return play();
}
async function slowPage() {
  pending = undefined;
  await move('ArrowRight');
  await until(() => pending, 'Slow read never began');
  check(pending.sink.active() && !video() && live.size === 1, 'Previous player or evicted clip retained');
}
async function finishLate() {
  check(!pending.sink.active(), 'Read still active');
  pending.gate.resolve();
  await until(() => pending.rejected, 'Late chunk was accepted');
}
window.steps = {
  async first() {
    check(document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"'), 'H.264 unavailable');
    open(1);
    await until(() => video()?.readyState >= 2, 'First AVC clip failed to decode');
    check(reads.join() === '1A', 'Fetched adjacent video');
    return play();
  },
  async next() { await next(); return play(); },
  async back() { await back(); return play(); },
  warm1: warm,
  warm2: warm,
  async cancel() {
    await next();
    await slowPage();
    await move('ArrowLeft', 'B');
    await finishLate();
    check(reads.join() === '1A,1B,1C' && live.size === 1, 'Lost cached B on reversal');
    return play();
  },
  async switchAccount() {
    await slowPage();
    open(2);
    await until(() => !document.querySelector('dialog'), 'Old account still visible');
    check(live.size === 0, 'Old account retained a clip');
    open(2);
    await until(() => video()?.readyState >= 2, 'Missing second account video');
    await finishLate();
    check(reads.join() === '1A,1B,1C,1C,2A' && live.size === 1, 'Stale account data');
    return play();
  },
  async close() {
    await move('Escape');
    await until(() => !document.querySelector('dialog'), 'Viewer did not close');
    check(!video() && !live.size, 'Clip leaked after dismissal');
    return { liveClips: live.size };
  },
};
