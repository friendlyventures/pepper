import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { newsLimit, newsOrigin, newsURL, parseNews } from '../../mobile/pepperNews.ts';
import { createR2Publisher } from '../src/r2Publisher.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const types = { jpg: 'image/jpeg', png: 'image/png', mp4: 'video/mp4' };

export function prepareNews() {
  const files = new Map();
  function asset(name, { width, height }) {
    const ext = /^[-a-z0-9]+\.(jpg|png|mp4)$/.exec(name)?.[1];
    if (!ext) throw Error('Expected a news image or clip filename');
    const file = fileURLToPath(new URL('../news-media/' + name, import.meta.url));
    const bytes = readFileSync(file);
    if (!bytes.length || bytes.length > (ext === 'mp4' ? 3 : 1) * 1024 ** 2) throw Error('Check size of ' + name);
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]));
    const [track] = streams;
    if (streams.length !== 1 || track.width !== width || track.height !== height ||
        track.codec_name !== ({ mp4: 'h264', jpg: 'mjpeg', png: 'png' })[ext] ||
        (ext === 'mp4' && (!(Number(track.duration) <= 15) || track.pix_fmt !== 'yuv420p' ||
        bytes.indexOf('moov') < 0 || bytes.indexOf('moov') > bytes.indexOf('mdat')))) {
      throw Error('Check dimensions, format, fast start, duration and silent track in ' + name);
    }
    const key = 'news/' + hash(bytes) + '.' + ext;
    files.set(key, { file, type: types[ext] });
    return newsOrigin + '/' + key;
  }
  const posts = JSON.parse(readFileSync(new URL('../news.json', import.meta.url))).map(post => {
    post.publishedAt = Date.parse(post.publishedAt);
    const m = post.media;
    if (m) {
      m.image = asset(m.image, m);
      if (m.video) m.video = asset(m.video, m);
    }
    return post;
  });
  const raw = JSON.stringify({ version: 1, posts });
  if (Buffer.byteLength(raw) > newsLimit || !parseNews(raw).length) throw Error('Check news index size');
  return { files, posts, raw };
}

async function publish(mode) {
  const { files, posts, raw } = prepareNews();
  console.log(`Checked ${posts.length} posts and ${files.size} assets.`);
  if (!mode) return;
  const correction = /^--replace-poster=([1-9]\d*):([a-f0-9]{64})$/.exec(mode);
  if (mode !== '--local' && mode !== '--publish' && !correction) throw Error('Invalid news publication mode');
  const remote = mode !== '--local';
  let publisher;
  const put = async (key, file, type) => {
    if (!remote) {
      execFileSync('cf', ['r2', 'objects', 'put', key, '--bucket-name', 'pepper-ota',
        '--file', file, '--content-type', type, '--local'], { stdio: 'inherit' });
    } else {
      publisher ??= createR2Publisher();
      await publisher.putVerified(key, readFileSync(file), type);
    }
  };
  async function current() {
    const response = await fetch(newsURL, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('Check the deployed news endpoint');
    return parseNews(await response.text());
  }
  const live = remote ? await current() : [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const next = parseNews(raw);
  // Allow a full index to roll forward by exactly the number of additions.
  const additions = next.filter(p => p.id > (live.at(-1)?.id ?? 0));
  if (correction) {
    // Explicitly pin the old asset. A correction cannot add posts, move the
    // read cursor, change the clip, or alter any text or other media.
    const expected = structuredClone(live);
    const i = expected.findIndex(post => post.id === Number(correction[1]));
    const old = expected[i]?.media;
    if (!old?.video || old.image.split('/').pop().split('.')[0] !== correction[2] || !next[i]?.media?.image ||
        old.image === next[i].media.image) throw Error('Check post ID and currently published poster');
    old.image = next[i].media.image;
    if (!same(expected, next)) throw Error('Only the selected video poster can change');
  } else if (remote && (!same([...live, ...additions].slice(-60), next) || posts.at(-1).publishedAt > Date.now())) {
    throw Error('Expected published history followed by new posts ready for release');
  }
  if (remote && !correction && !additions.length) {
    console.log('The public feed already matches this edition.');
    return;
  }
  // Existing published assets are immutable. Upload and verify additions before
  // switching the index. There is deliberately no public write route.
  for (const [key, { file, type }] of files) {
    const url = newsOrigin + '/' + key;
    if (live.some(p => p.media?.image === url || p.media?.video === url)) continue;
    await put(key, file, type);
    if (remote) {
      // The serving route may still be rolling out after a Worker deployment.
      for (let attempt = 0; ; attempt++) {
        const asset = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
        if (asset.ok) {
          if (hash(Buffer.from(await asset.arrayBuffer())) !== key.slice(5, 69)) throw Error('Digest mismatch for ' + key);
          break;
        }
        await asset.body?.cancel();
        if (attempt >= 3 || (asset.status !== 404 && asset.status < 500)) {
          throw Error('Could not verify ' + key + ' (HTTP ' + asset.status + ')');
        }
        await delay(500 * 2 ** attempt);
      }
    }
  }
  const temp = mkdtempSync(join(tmpdir(), 'pepper-news-'));
  try {
    const file = join(temp, 'news.json');
    writeFileSync(file, raw);
    if (remote && !same(live, await current())) throw Error('The published feed changed. Review and retry.');
    await put('news.json', file, 'application/json');
    if (remote && !same(next, await current())) throw Error('Check the published index before retrying');
  } finally {
    rmSync(temp, { recursive: true, force: true });
    publisher?.close();
  }
}

if (process.argv.length > 3) throw Error('Expected a single mode');
await publish(process.argv[2]);
