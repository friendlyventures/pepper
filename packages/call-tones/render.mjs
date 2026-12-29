// Original Pepper phone effects. No input audio or third-party samples.
// Run with --write to regenerate. The default checks the shipped bytes.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const rate = 16000;
const tau = 2 * Math.PI;
const samples = ms => ms * (rate / 1000);
const ramp = fraction => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, fraction));

// All events start and end at rest. Phase is the integral of instantaneous
// frequency so the pitch can bend smoothly without a discontinuity.
function render(name, duration, peak, events) {
  const pcm = new Float64Array(samples(duration));
  for (const [start, length, attack, release, waveform] of events) {
    const count = samples(length);
    const offset = samples(start);
    assert(offset > 0 && offset + count < pcm.length);
    for (let i = 0; i < count; i++) {
      const envelope = ramp(i / samples(attack)) * ramp((count - 1 - i) / samples(release));
      pcm[offset + i] += envelope * waveform(i / rate);
    }
  }

  const data = Buffer.alloc(44 + pcm.length * 2);
  data.write('RIFF');
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); // linear PCM
  data.writeUInt16LE(1, 22); // mono
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(pcm.length * 2, 40);
  const maximum = pcm.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  assert(maximum > 0 && peak <= 0.6);
  for (const [i, x] of pcm.entries()) {
    data.writeInt16LE(Math.round(32767 * peak * x / maximum), 44 + i * 2);
  }
  const file = new URL(name + '.wav', import.meta.url);
  if (process.argv[2] === '--write') writeFileSync(file, data);
  else assert(readFileSync(file).equals(data), 'Unexpected bytes for ' + name);
}

// Only the incoming call uses a bright, fluttering double ring.
function bell(t) {
  const flutter = Math.sin(tau * 16.4 * t);
  const phase = tau * 768 * t + 1.85 * flutter;
  return (0.76 + 0.24 * flutter) * (Math.sin(phase) + 0.24 * Math.sin(2.08 * phase));
}
render('incoming', 2800, 0.54, [
  [10, 395, 24, 96, bell],
  [545, 445, 24, 150, bell],
]);

// Outgoing line feedback is lower, steady and less prominent than a ringer.
const line = (a, b) => t => Math.sin(tau * a * t) + 0.65 * Math.sin(tau * b * t);
render('ringback', 3600, 0.225, [[10, 1180, 55, 105, line(421, 453)]]);
const busy = line(478, 579);
render('busy', 650, 0.23, [[8, 222, 14, 38, busy], [390, 222, 14, 38, busy]]);

// Soft chirps mark setup and recovery. Keep the quiet tail in the file
// so every native loop uses the same cadence, without a repeating timer.
const sweep = (from, to, decay) => t => Math.sin(tau *
  (to * t + (from - to) * decay * (1 - Math.exp(-t / decay))));
render('connecting', 1700, 0.17, [[8, 182, 24, 129, sweep(448, 514, 0.062)]]);
const retry = sweep(615, 460, 0.076);
render('reconnecting', 2400, 0.155, [[10, 175, 17, 127, retry], [274, 175, 17, 127, retry]]);

// One short rise or fall. Never loop these over the conversation.
render('connected', 160, 0.185, [[5, 138, 12, 101, sweep(507, 978, 0.043)]]);
render('disconnected', 270, 0.2, [[8, 239, 16, 152, sweep(792, 329, 0.074)]]);
