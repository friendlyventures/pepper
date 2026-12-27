// Offline camera move over Pepper demo captures. Keep all interface pixels from the app.
import { readFileSync, mkdirSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const source = process.env.PEPPER_CAPTURE_DIR;
const dest = fileURLToPath(new URL('../../apps/backend/news-media/', import.meta.url));
mkdirSync(dest, { recursive: true });
const steps = [[0, 'start'], [30, 'query0'], [46, 'query1'], [52, 'query2'],
  [62, 'query3'], [68, 'query4'], [73, 'query5'], [95, 'selected'], [117, 'inserted'], [167, 'start']];
const size = 900;
const frames = new Map();
const fade = (t, start, end) => {
  const x = Math.min(1, Math.max(0, (t - start) / (end - start)));
  return x * x * x * (10 - 15 * x + 6 * x * x);
};
async function render(t) {
  const zoom = fade(t, 10, 52) - fade(t, 132, 173);
  const scale = 0.615 + 1.04 * zoom;
  const x = (1 - 0.615) * 187.5 - 49 * zoom;
  const y = 375 - 532 * scale - (375 - 532 * 0.615) / 2 - 69 * zoom;
  const name = steps.findLast(([start]) => start <= t)[1];
  if (!frames.has(name)) {
    const screen = readFileSync(join(source, name + '.png'));
    const soft = await sharp(screen).blur(17).png().toBuffer();
    frames.set(name, [screen, soft].map(b => 'data:image/png;base64,' + b.toString('base64')));
  }
  const [sharpFrame, softFrame] = frames.get(name);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
      width="${size * 2}" height="${size * 2}" viewBox="0 0 375 375">
    <defs>
      <linearGradient id="sky" x2=".6" y2="1"><stop stop-color="#ffdda4"/><stop offset=".48" stop-color="#ff8251"/><stop offset="1" stop-color="#e42646"/></linearGradient>
      <radialGradient id="light"><stop stop-color="#fff4b6"/><stop offset="1" stop-color="#fff4b6" stop-opacity="0"/></radialGradient>
      <linearGradient id="veil" x2="0" y2="1"><stop offset=".795" stop-color="white"/><stop offset=".82" stop-color="black"/></linearGradient>
      <mask id="focus"><rect width="375" height="532" fill="url(#veil)" /></mask>
      <clipPath id="window"><rect width="375" height="532" rx="21" /></clipPath>
    </defs>
    <rect width="375" height="375" fill="url(#sky)"/>
    <circle cx="315" cy="380" r="282" fill="url(#light)" opacity=".55"/>
    <g transform="translate(${x} ${y}) scale(${scale})">
      ${Array.from({ length: 28 }, (_, i) => `<rect x="-${i}" y="${9-i}" width="${375+2*i}" height="${532+2*i}" rx="${21+i}" fill="#76132a" opacity="${.021*(1-i/28)}"/>`).join('')}
      <g clip-path="url(#window)">
        <image width="375" height="532" xlink:href="${sharpFrame}"/>
        <g mask="url(#focus)" opacity="${zoom}">
          <image width="375" height="532" xlink:href="${softFrame}"/>
          <rect width="375" height="532" fill="#472018" opacity=".12"/>
        </g>
      </g>
      <rect width="375" height="532" rx="21" fill="none" stroke="white" stroke-opacity=".66" stroke-width=".8"/>
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).resize(size).removeAlpha();
}

if (process.argv.includes('--proof')) {
  for (const t of [0, 38, 100, 125]) await (await render(t)).png().toFile(join(source, t + '.png'));
} else {
  const encoder = spawn('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    '-s', size + 'x' + size, '-r', '30', '-i', '-', '-an', '-map_metadata', '-1', '-c:v', 'libx264',
    '-vf', 'scale=out_color_matrix=bt709', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow', '-movflags', '+faststart', join(dest, 'emoji-1.mp4')],
  { stdio: ['pipe', 'ignore', 'inherit'] });
  const done = once(encoder, 'exit');
  for (let t = 0; t < 180; t++) {
    const frame = await render(t);
    if (!encoder.stdin.write(await frame.raw().toBuffer())) await once(encoder.stdin, 'drain');
  }
  encoder.stdin.end();
  if ((await done)[0] !== 0) throw Error('Video encoding failed');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(dest, 'emoji-1.mp4'),
    '-frames:v', '1', '-q:v', '2', '-map_metadata', '-1', join(dest, 'emoji-1.jpg')]);
}
