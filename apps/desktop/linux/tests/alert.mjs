// Only run from audio.sh with its private server and null sink. The monitor
// reads synthetic output only. Never fall back to the default input.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const { PULSE_SERVER, XDG_RUNTIME_DIR } = process.env;
assert.ok(XDG_RUNTIME_DIR && XDG_RUNTIME_DIR === process.env.HOME);
assert.equal(PULSE_SERVER, 'unix:' + XDG_RUNTIME_DIR + '/pulse/native');
const pulse = (...args) => execFileSync('pactl', args, { encoding: 'utf8' }).trim();
assert.equal(pulse('get-default-sink'), 'pepper_out');
assert.equal(pulse('list', 'short', 'sinks').split('\t')[2], 'module-null-sink.c');
const monitor = spawn('parec', ['--device=pepper_out.monitor', '--raw', '--rate=48000',
  '--channels=1', '--format=s16le', '--latency-msec=20'], { stdio: ['ignore', 'pipe', 'inherit'] });
const closed = once(monitor, 'exit');
const chunks = [];
monitor.stdout.on('data', block => chunks.push(block));
let tone;
try {
  await once(monitor.stdout, 'data');
  const sources = () => pulse('list', 'short', 'source-outputs').split('\n').filter(Boolean).length;
  const inputs = sources();
  tone = spawn(process.argv[2], ['--voice-tone', 'incoming'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const done = once(tone, 'exit');
  assert.equal(String((await once(tone.stdout, 'data'))[0]).trim(), 'playing');
  // Event playback must not acquire a source, even while the ring repeats.
  await wait(400);
  assert.equal(sources(), inputs);
  await wait(2950);
  tone.stdin.end();
  assert.equal((await done)[0], 0);
  await wait(350);
  const pcm = Buffer.concat(chunks);
  const perMs = 48 * 2;
  const peak = (from, to) => {
    let max = 0;
    for (let i = from; i + 1 < Math.min(to, pcm.length); i += 2) max = Math.max(max, Math.abs(pcm.readInt16LE(i)));
    return max;
  };
  let first = 0;
  while (first + 1 < pcm.length && Math.abs(pcm.readInt16LE(first)) < 300) first += 2;
  const initial = peak(first, first + 900 * perMs);
  const repeat = peak(first + 2650 * perMs, first + 3400 * perMs);
  const stopped = peak(pcm.length - 120 * perMs, pcm.length);
  console.log('Pepper incoming, private PulseAudio monitor', { initial, repeat, stopped });
  assert.ok(initial > 1000 && repeat > 1000);
  assert.equal(stopped, 0);
} finally {
  tone?.kill();
  monitor.kill();
  await closed;
}
