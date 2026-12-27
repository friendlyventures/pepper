// Review the actual encoded MP4. Keep proof files out of the publisher's input.
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const clip = process.argv[2];
if (!clip || process.argv.length !== 3) throw Error('Usage: node scripts/news/review.mjs <local.mp4>');
const count = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
  '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', clip]));
if (!Number.isSafeInteger(count) || count < 12) throw Error('Expected at least 12 video frames');
const dir = mkdtempSync(join(tmpdir(), 'pepper-news-review-'));
const last = count - 1;
const ticks = Array.from({ length: 12 }, (_, i) => Math.round(i * last / 11));
const gap = Math.max(1, Math.round(count / 30));
const sample = frames => 'select=' + frames.map(n => 'eq(n\\,' + n + ')').join('+') +
  ',scale=288:288:force_original_aspect_ratio=decrease,pad=288:288:(ow-iw)/2:(oh-ih)/2,setsar=1';
function proof(name, ...args) {
  const file = join(dir, name);
  execFileSync('ffmpeg', ['-v', 'error', '-stream_loop', '1', '-i', clip, ...args, file], { stdio: 'inherit' });
  console.log(file);
}
proof('sequence.png', '-vf', sample(ticks) + ',tile=4x3', '-frames:v', '1');
proof('seam.png', '-vf', sample([last - gap, last, count, count + gap]) + ',tile=4x1', '-frames:v', '1');
proof('two-passes.mp4', '-map', '0:v:0', '-c', 'copy');
