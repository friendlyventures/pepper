const assert = require('node:assert/strict');
const test = require('node:test');

// Only the headers used to decide whether audio can be exported. Place a
// misleading track header inside mdat to guard against FourCC byte searches.
function movie({ version, flags = 3, volume = 256, globalVolume = 256, duplicate = false }) {
  const box = (name, ...contents) => {
    const data = Buffer.concat([Buffer.alloc(4), Buffer.from(name), ...contents]);
    data.writeUInt32BE(data.length);
    return data;
  };
  const header = Buffer.alloc(108);
  header[0] = version;
  header.writeUInt16BE(globalVolume, version ? 36 : 24);
  const track = Buffer.alloc(96);
  track[0] = version;
  track[3] = flags;
  track.writeUInt16BE(volume, version ? 48 : 36);
  const audio = box('trak', box('tkhd', track),
    box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from('soun'))));
  return new Blob([box('mdat', box('tkhd', Buffer.alloc(96))),
    box('moov', box('mvhd', header), audio, ...(duplicate ? [audio] : []))]);
}

test('edited movies never re-enable disabled or muted sound', async () => {
  const { movieAudioEnabled } = await import('../src/movieAudio.ts');
  const signal = new AbortController().signal;
  for (const version of [0, 1]) {
    const enabled = overrides => movieAudioEnabled(movie({ version, ...overrides }), signal);
    assert.equal(await enabled(), true);
    assert.equal(await enabled({ flags: 2 }), false);
    assert.equal(await enabled({ flags: 5 }), false);
    assert.equal(await enabled({ volume: 0 }), false);
    assert.equal(await enabled({ globalVolume: 0 }), false);
    await assert.rejects(enabled({ volume: 128 }));
    await assert.rejects(enabled({ globalVolume: 128 }));
    await assert.rejects(enabled({ duplicate: true }));
  }
  await assert.rejects(movieAudioEnabled(new Blob([Buffer.from('bad')]), signal));
});
