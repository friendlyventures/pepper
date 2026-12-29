import '../parity/bridge';
import '../../src/chat.css';
import { createRoot } from 'react-dom/client';
import { ChatContext } from '../../../../mobile/chatContext';
import { GifPosterContext, GifPosters } from '../../src/gifPosters';
import { bindVideoReplay, evictVideo } from '../../../../mobile/videoReplay';
import { BubblePhoto, Gallery } from '../../src/chatPhotos';
import { createVideoDurations } from '../../../../mobile/videoDurations';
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
  const load = bindVideoReplay(loadVideo, message => String(owner).repeat(63) + message.id.toLowerCase());
  // Preserve the Gallery instance across an account change, even with identical message keys.
  root.render(<ChatContext.Provider value={{ account: { id: String(owner) }, loadVideo: load, connection: 'demo' }}>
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
  await until(() => !document.querySelector('.chat-gif-poster'), 'Waiting for B video');
  await move('ArrowRight');
  await until(() => pending, 'Slow read never began');
  check(pending.sink.active() && !video() && live.size === 1, 'Previous player or evicted clip retained');
  await until(() => document.querySelector('.chat-viewer-stage [role="progressbar"]'), 'Missing clip progress');
  check(document.querySelector('.chat-viewer-stage img')?.naturalWidth, 'Dropped video poster during transfer');
}
async function finishLate() {
  check(!pending.sink.active(), 'Read still active');
  pending.gate.resolve();
  await until(() => pending.rejected, 'Late chunk was accepted');
}
window.steps = {
  async photos() {
    const stills = items.map(({ image, ...item }, i) => ({ ...item,
      image: { width: 64, height: 64, size: [1, 2, 5][i] * chunk } }));
    const uri = ['red', 'blue', 'green'].map(color => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 64, 64);
      return canvas.toDataURL();
    });
    const cold = Promise.withResolvers();
    const fetched = [];
    const cached = [];
    const priorities = new Set();
    const chat = {
      account: { id: '1' }, connection: 'online',
      prioritizeMedia: (key, list) => {
        check(list === stills, 'Gallery not supplied for lookahead');
        priorities.add(key);
        return () => priorities.delete(key);
      },
      readCachedPhoto: async message => { cached.push(message.id); },
      loadImage: async message => {
        fetched.push(message.id);
        return message.id === 'C' ? cold.promise : uri[stills.indexOf(message)];
      },
    };
    const image = i => [...document.images].find(el => el.src === uri[i] && el.naturalWidth);
    const stage = () => document.querySelector('.chat-viewer-stage');
    const connect = nodePath => root.render(<ChatContext.Provider value={{ ...chat, nodePath }}>
      <Gallery items={stills} start={{ message: stills[0], uri: uri[0] }} dismiss={() => root.render(null)}/>
    </ChatContext.Provider>);
    connect('relay');
    await until(() => cached.length, 'No relay cache lookup');
    check(!fetched.length, 'Fetched medium neighbor on relay');
    connect('direct');
    await until(() => image(0) && image(1), 'Direct path did not preheat adjacent photo');
    const a = image(0), b = image(1);
    await move('ArrowRight');
    await until(() => stage()?.querySelector('img')?.src === uri[1], 'No B');
    check(stage().children.length === 1 && stage().firstElementChild === b, 'Dropped decoded B');
    await move('ArrowLeft');
    await until(() => stage()?.firstElementChild === a, 'Dropped decoded A on reversal');
    await move('ArrowRight');
    await until(() => stage()?.firstElementChild === b, 'B missing on reversal');
    await move('ArrowRight');
    await until(() => stage()?.querySelector('[role="progressbar"]'), 'Missing cold download progress');
    const outgoing = stage().querySelector('img');
    check(outgoing?.src === uri[1], 'Blanked the viewer during a cold transfer');
    check(outgoing.inert && outgoing.alt === '', 'Exposed the previous photo as current');
    check(document.querySelector('button[aria-label="More actions"]').disabled, 'Wrong image actionable');
    await move('+');
    await until(() => !outgoing.isConnected, 'Stalled transfer kept the previous photo indefinitely');
    check(stage().dataset.zoom === 'false', 'Magnified the previous photo');
    cold.resolve(uri[2]);
    await until(() => stage()?.children.length === 1 && stage().firstElementChild === image(2), 'No C');
    check(fetched.join() === 'B,C', 'Repeated an adjacent transfer');
    await move('Escape');
    await until(() => !document.querySelector('dialog'), 'Still gallery did not close');
    check(!priorities.size, 'Left gallery work running after close');
    connect('relay');
    await until(() => image(0) && priorities.size, 'Could not reopen gallery');
    chat.connection = 'revoked';
    connect('relay');
    await until(() => !document.querySelector('dialog'), 'Gallery survived revocation');
    check(!priorities.size && !image(0), 'Kept gallery state after revocation');
    return { fetched };
  },
  async poster(local = false) {
    const previews = [];
    const loadVideo = bindVideoReplay(async () => {
      reads.push('unexpected');
      throw Error('Unexpected full read');
    }, () => (local ? '2' : '1').repeat(63) + 'a');
    root.render(<ChatContext.Provider value={{ account: { id: local ? '2' : '1' }, connection: 'demo',
      loadVideo, videoDurations: createVideoDurations(() => local ? undefined : 42),
      loadVideoPreview: async item => {
        previews.push(item.id);
        return 'data:video/mp4;base64,' + red;
      } }}>
      <GifPosterContext.Provider value={{ messages: new GifPosters(), previews: new GifPosters() }}>
        <BubblePhoto message={items[0]} open={() => {}}/>
      </GifPosterContext.Provider>
    </ChatContext.Provider>);
    const image = () => document.querySelector('.chat-video-download img');
    await until(() => image()?.naturalWidth, 'No real thumbnail before first play');
    // A preview is shorter than the original. A local replay can supply
    // the actual duration even when the original metadata was evicted.
    const duration = local ? '0:04' : '0:42';
    check(document.querySelector('.chat-video-download').ariaLabel === 'Play video, ' + duration &&
      document.querySelector('.chat-video-duration')?.textContent === duration, 'Incorrect video duration');
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.drawImage(image(), 0, 0);
    const [r, , b] = canvas.getImageData(32, 32, 1, 1).data;
    check(!reads.length && (local ? b - r > 140 && !previews.length : r - b > 140 && previews.join() === 'A'),
      'Wrong preview or unexpected transfer');
    return { previews };
  },
  async first() {
    check(document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"'), 'H.264 unavailable');
    open(1);
    await until(() => video()?.readyState >= 2, 'First AVC clip failed to decode');
    check(reads.join() === '1A', 'Fetched adjacent video');
    const clip = video();
    const seek = document.querySelector('input[aria-label="Seek"]');
    await until(() => seek && Number(seek.max) === clip.duration, 'Seek bar did not load');
    // Lowering volume to zero should never turn a quiet movie up to full volume on unmute.
    const volume = document.querySelector('input[aria-label="Volume"]');
    for (const value of [32, 0]) {
      volume.valueAsNumber = value;
      volume.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    check(!clip.muted && clip.volume === 0.32, 'Unmute lost the previous volume');
    // An incoming call can open another modal without interrupting playback.
    const call = document.body.appendChild(document.createElement('dialog'));
    call.showModal();
    call.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    check(!clip.muted, 'A shortcut in another dialog muted the clip');
    check(call.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
      'The gallery stole Escape from another dialog');
    call.close();
    call.remove();
    seek.focus();
    // A 5s step clamps at either end of this 4s fixture. It must not page
    // the gallery or trigger a new download.
    for (const [key, time] of [['ArrowRight', clip.duration], ['ArrowLeft', 0]]) {
      seek.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await until(() => !clip.seeking && clip.currentTime === time, 'Seek failed');
      check(clip === video() && clip.paused && reads.length === 1, 'Seek changed media or resumed playback');
    }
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
  async reopen() {
    const count = reads.length;
    await move('Escape');
    await until(() => !document.querySelector('dialog'), 'Failed to leave chat');
    open(2);
    await until(() => video()?.readyState >= 2, 'No replay on return');
    check(reads.length === count, 'Downloaded the same video again after returning to the chat');
    return play();
  },
  async reload() {
    await window.steps.poster(true);
    open(2);
    await until(() => video()?.readyState >= 2, 'No replay after reload');
    check(!reads.length, 'Transferred a completed clip again after renderer restart');
    return play();
  },
  async evict() {
    const count = reads.length;
    await move('Escape');
    await until(() => !document.querySelector('dialog'), 'Failed to leave chat');
    evictVideo('2'.repeat(63) + 'a');
    open(2);
    await until(() => video()?.readyState >= 2, 'No second download after removal');
    check(reads.length === count + 1, 'Reused video after deletion');
    return play();
  },
  async close() {
    await move('Escape');
    await until(() => !document.querySelector('dialog'), 'Viewer did not close');
    check(!video() && !live.size, 'Clip leaked after dismissal');
    return { liveClips: live.size };
  },
};
