import { toByteArray } from 'base64-js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export const memoRates = [1, 1.25, 1.5, 2] as const;
export function memoTime(ms: number) {
  const seconds = Math.floor(Math.max(ms, 0) / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

// Preserve elapsed time at 0:00, but don't label a playable clip as empty.
export function memoDuration(ms: number) {
  return memoTime(Math.ceil(ms / 1000) * 1000);
}

interface MemoPlayer {
  playVoice(data: string, end: () => void): Promise<void>;
  stopPlayback(): Promise<void>;
  pausePlayback(): Promise<void>;
  resumePlayback(): Promise<void>;
  seekPlayback(ms: number): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  playbackPosition(): Promise<number>;
  canTranscribeVoice(): Promise<boolean>;
  transcribeVoice(data: string): Promise<string>;
}

const columns = 48;

// Opening a chat can mount many rows together. Share the in-flight OS model
// query without keeping a stale result after a language asset changes.
const capabilities = new WeakMap<MemoPlayer, Promise<boolean>>();
function transcriptionAvailable(io: MemoPlayer) {
  const pending = capabilities.get(io);
  if (pending) return pending;
  const query = io.canTranscribeVoice().finally(() => capabilities.delete(io));
  capabilities.set(io, query);
  return query;
}

// Pepper voice attachments use a 44-byte header and 16-bit little-endian mono
// PCM. Read a distributed sample of each column without expanding a 4 MiB file
// on the JS thread. Do not fetch anything for the sake of drawing the waveform.
export function memoPeaks(wav: string) {
  const bytes = Math.floor(wav.length / 4) * 3 - (wav.endsWith('==') ? 2 : wav.endsWith('=') ? 1 : 0);
  const samples = Math.floor((bytes - 44) / 2);
  if (samples < 1 || samples > 120 * 16000) return [];
  const peaks = Array.from({ length: columns }, (_, index) => {
    const start = Math.floor(samples * index / columns);
    const end = Math.floor(samples * (index + 1) / columns);
    const width = Math.max(1, Math.floor((end - start) / 8));
    let sum = 0;
    let sampled = 0;
    for (let i = start; i < end; i += width) {
      const offset = 44 + 2 * i;
      const count = Math.min(128, width, end - i);
      const data = toByteArray(wav.slice(Math.floor(offset / 3) * 4, Math.ceil((offset + count * 2) / 3) * 4));
      for (let p = offset % 3; p < offset % 3 + 2 * count; p += 2) {
        const sample = (data[p] << 16 | data[p + 1] << 24) >> 16;
        sum += Math.abs(sample);
        sampled++;
      }
    }
    return sampled ? sum / sampled : 0;
  });
  // Mean magnitude distinguishes phrases even when each contains a loud
  // transient. Keep the noise floor of an otherwise silent memo quiet.
  const max = Math.max(128, ...peaks);
  return peaks.map(peak => Math.sqrt(peak / max));
}

export function useVoiceMeter(io: { recordingLevel(): Promise<number> }, active: boolean, paused: boolean) {
  const [bars, setBars] = useState<number[]>([]);
  useEffect(() => {
    if (!active) return;
    if (paused) return;
    let reading = false;
    let done = false;
    const timer = setInterval(async () => {
      if (reading) return;
      reading = true;
      try {
        const level = await io.recordingLevel();
        if (!done && Number.isFinite(level)) {
          setBars(prev => [...prev.slice(1 - columns), Math.min(1, Math.max(0, level))]);
        }
      } catch {
        // Metering may finish before the enclosing recorder stops.
      } finally { reading = false }
    }, 70);
    return () => { done = true; clearInterval(timer) };
  }, [io, active, paused]);
  useEffect(() => () => setBars([]), [active]);
  return active ? bars : [];
}

type MemoState = 'idle' | 'loading' | 'playing' | 'paused';
type Options = {
  io: MemoPlayer;
  durationMs: number;
  load?: () => Promise<string>;
  peek?: () => Promise<string | undefined>;
  identity?: string;
  blocked?: boolean;
  preview?: boolean;
};

// Claim before downloading. Blur alone does not relinquish ownership. An
// interruption, unmount or second play always invalidates the pending load.
type Owner = { stop: () => Promise<void> };
let current: Owner | undefined;
export async function stopVoiceMemo() {
  await current?.stop();
}

export function useVoiceMemo({ io, durationMs, load, peek, identity, blocked, preview }: Options) {
  const [state, setState] = useState<MemoState>('idle');
  const [positionMs, setPosition] = useState(0);
  const [rate, setRate] = useState(1);
  const [bars, setBars] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [transcript, setTranscript] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [canTranscribe, setCanTranscribe] = useState(false);
  const owned = useRef<Owner | undefined>(undefined);
  const revision = useRef(0);
  const seeking = useRef<Promise<void> | undefined>(undefined);
  const seekGeneration = useRef(0);
  const local = useRef(preview ? load : peek);
  const loader = useRef(load);
  const stop = useCallback(async () => { await owned.current?.stop() }, []);
  const duration = Math.max(1, durationMs);
  const eligible = Boolean(load && !preview);

  const [source, setSource] = useState({ identity, preview, duration });
  if (source.identity !== identity || source.preview !== preview || source.duration !== duration) {
    setSource({ identity, preview, duration });
    setState('idle');
    setPosition(0);
    setRate(1);
    setBars([]);
    setError('');
    setTranscript('');
    setTranscribing(false);
  }

  useLayoutEffect(() => {
    loader.current = load;
    local.current = preview ? load : peek;
  }, [load, peek, preview]);
  useLayoutEffect(() => {
    const id = ++revision.current;
    void local.current?.().then(data => {
      if (data && revision.current === id) setBars(memoPeaks(data));
    }).catch(() => {});
    return () => { revision.current = id + 1; void stop() };
  }, [identity, preview, duration, stop]);

  useLayoutEffect(() => {
    if (blocked) void stop();
  }, [blocked, stop]);

  useEffect(() => {
    if (!eligible) return;
    let closed = false;
    void transcriptionAvailable(io).then(supported => {
      if (!closed) setCanTranscribe(supported);
    }).catch(() => {});
    return () => { closed = true };
  }, [io, eligible]);

  useEffect(() => {
    if (state !== 'playing') return;
    const owner = owned.current;
    let pending = false;
    let done = false;
    const timer = setInterval(async () => {
      if (pending || !owner || owner !== current || seeking.current) return;
      const command = seekGeneration.current;
      pending = true;
      try {
        const ms = await io.playbackPosition();
        if (done || current !== owner || seekGeneration.current !== command) return;
        if (ms < 0) void stop();
        else if (Number.isFinite(ms)) setPosition(Math.min(ms, duration));
      } catch {
        if (!done && current === owner && seekGeneration.current === command) void stop();
      } finally { pending = false }
    }, 80);
    return () => { clearInterval(timer); done = true };
  }, [state, io, duration, stop]);

  function failed(owner: Owner) {
    if (current !== owner) return;
    setError('Couldn’t play this voice message.');
    void owner.stop();
  }

  async function start(offset: number) {
    const read = loader.current;
    if (blocked || !read) return;
    const previous = stopVoiceMemo();
    let started = false;
    function end() {
      if (current !== session) return;
      current = undefined;
      seeking.current = undefined;
      owned.current = undefined;
      setState('idle');
      setPosition(0);
    }
    const session = {
      stop: async () => {
        if (current !== session) return;
        end();
        if (started) await io.stopPlayback().catch(() => {});
      },
    };
    owned.current = current = session;
    setError('');
    setState('loading');
    const id = revision.current;
    try {
      await previous;
      if (current !== session) return;
      const data = await read();
      if (current !== session) return;
      if (!bars.length) setBars(memoPeaks(data));
      started = true;
      await io.playVoice(data, end);
      if (current !== session) return;
      if (offset) await io.seekPlayback(offset);
      if (current !== session) return;
      if (rate !== 1) await io.setPlaybackRate(rate);
      if (current === session) {
        setPosition(offset);
        setState('playing');
      }
    } catch {
      if (current === session) failed(session);
      else if (revision.current === id && !owned.current && !current) setError('Couldn’t play this voice message.');
    }
  }

  function toggle() {
    if (blocked) return;
    const owner = owned.current;
    if (!owner) { void start(0); return }
    if (state === 'loading') { void stop(); return }
    const playing = state === 'playing';
    setState(playing ? 'paused' : 'playing');
    void (playing ? io.pausePlayback() : io.resumePlayback()).catch(() => failed(owner));
  }

  function seek(fraction: number) {
    if (blocked || !Number.isFinite(fraction) || state === 'loading') return;
    const ms = Math.max(0, Math.min(duration - 1, Math.round(fraction * duration)));
    const owner = owned.current;
    if (!owner) { void start(ms); return }
    setPosition(ms);
    seekGeneration.current++;
    const result = seeking.current = io.seekPlayback(ms);
    void result.catch(() => {
      if (seeking.current === result) failed(owner);
    }).finally(() => {
      if (seeking.current === result) seeking.current = undefined;
    });
  }

  function changeRate(value: number) {
    if (blocked || !memoRates.some(r => r === value) || state === 'loading') return;
    const owner = owned.current;
    setRate(value);
    if (owner) void io.setPlaybackRate(value).catch(() => failed(owner));
  }

  async function transcribe() {
    if (blocked || !canTranscribe || transcribing || !load || transcript) return;
    const id = revision.current;
    setTranscribing(true);
    setError('');
    try {
      const data = await load();
      if (revision.current !== id) return;
      if (!bars.length) setBars(memoPeaks(data));
      const text = (await io.transcribeVoice(data)).trim();
      if (!text) throw new Error();
      if (revision.current === id) setTranscript(text);
    } catch {
      if (revision.current === id) setError('Couldn’t transcribe on this device.');
    } finally {
      if (revision.current === id) setTranscribing(false);
    }
  }

  return { state, positionMs, progress: positionMs / duration, bars, rate,
    toggle, seek, setRate: changeRate, stop, canTranscribe: eligible && canTranscribe,
    transcribing, transcript, transcribe, error };
}
