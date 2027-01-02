import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Message } from './model';
import { useChat, VoicePreviewsEnabled } from './chatContext';
import { columns, memoPeaks } from './voicePeaks';
import { transcribeMemo } from './voiceRecognition';

export const voiceRecordBars = [4, 8, 16, 8, 4] as const;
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

export { memoPeaks } from './voicePeaks';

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

export type VoicePeek = (active: () => boolean) => Promise<number[] | undefined>;

// Sync can replace a message object without changing the recording. Keep the
// reader stable through such refreshes, but react to new loader capabilities.
export function useVoicePeek(message: Message, visible: boolean) {
  const { loadVoiceWaveform, readCachedVoice } = useChat();
  const enabled = useContext(VoicePreviewsEnabled);
  const latest = useRef(message);
  useLayoutEffect(() => { latest.current = message; }, [message]);
  const peek: VoicePeek = useCallback(async active => {
    if (loadVoiceWaveform) return loadVoiceWaveform(latest.current, active);
    const data = await readCachedVoice?.(latest.current);
    return data ? memoPeaks(data) : undefined;
  }, [loadVoiceWaveform, readCachedVoice]);
  return enabled && visible && message.attachment?.kind === 'voice' ? peek : undefined;
}

type MemoState = 'idle' | 'loading' | 'playing' | 'paused';
type Options = {
  io: MemoPlayer;
  voiceTranscript?: string;
  durationMs: number;
  load?: () => Promise<string>;
  peek?: VoicePeek;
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

export function useVoiceMemo({ io, durationMs, load, peek, identity, blocked, preview, voiceTranscript }: Options) {
  const [state, setState] = useState<MemoState>('idle');
  const [positionMs, setPosition] = useState(0);
  const [rate, setRate] = useState(1);
  const [bars, setBars] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [localTranscript, setLocalTranscript] = useState('');
  const [transcriptionFailed, setTranscriptionFailed] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [canTranscribe, setCanTranscribe] = useState(false);
  const owned = useRef<Owner | undefined>(undefined);
  const revision = useRef(0);
  const seeking = useRef<Promise<void> | undefined>(undefined);
  const seekGeneration = useRef(0);
  const loader = useRef(load);
  const stop = useCallback(async () => { await owned.current?.stop() }, []);
  const duration = Math.max(1, durationMs);
  const shared = preview ? undefined : voiceTranscript;
  const transcript = shared || localTranscript;
  const eligible = Boolean(load && !preview && !transcript);
  const recognizing = useRef<object | undefined>(undefined);

  const [source, setSource] = useState({ identity, preview, duration });
  if (source.identity !== identity || source.preview !== preview || source.duration !== duration) {
    setSource({ identity, preview, duration });
    setState('idle');
    setPosition(0);
    setRate(1);
    setBars([]);
    setError('');
    setLocalTranscript('');
    setTranscriptionFailed(false);
    setTranscribing(false);
  }

  useLayoutEffect(() => {
    loader.current = load;
  }, [load]);
  useLayoutEffect(() => {
    const id = ++revision.current;
    if (preview) void loader.current?.().then(data => {
      if (data && revision.current === id) setBars(memoPeaks(data));
    }).catch(() => {});
    return () => { revision.current = id + 1; void stop() };
  }, [identity, preview, duration, stop]);

  // Visibility and connection changes can retry a cold preview without
  // replacing the player, losing its position, or starting playback.
  useEffect(() => {
    if (!peek || preview || bars.length) return;
    let active = true;
    void peek(() => active).then(levels => {
      if (active && levels?.length) setBars(levels);
    }).catch(() => {});
    return () => { active = false; };
  }, [peek, preview, bars.length, identity, duration]);

  useLayoutEffect(() => {
    if (blocked) void stop();
  }, [blocked, stop]);

  // A sync can satisfy the row during either download or recognition. Do
  // not invalidate playback, its seek position or the audio load revision.
  if (shared && (localTranscript || transcriptionFailed || transcribing)) {
    setLocalTranscript('');
    setTranscriptionFailed(false);
    setTranscribing(false);
  }
  useLayoutEffect(() => () => { recognizing.current = undefined }, [identity, preview, duration, shared]);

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
    if (blocked || !canTranscribe || recognizing.current || !load || !eligible) return;
    const request = recognizing.current = {};
    setTranscribing(true);
    setTranscriptionFailed(false);
    setError('');
    try {
      const data = await load();
      if (recognizing.current !== request) return;
      if (!bars.length) setBars(memoPeaks(data));
      const text = await transcribeMemo(io, data);
      if (recognizing.current === request) setLocalTranscript(text);
    } catch {
      if (recognizing.current === request) setTranscriptionFailed(true);
    } finally {
      if (recognizing.current === request) {
        recognizing.current = undefined;
        setTranscribing(false);
      }
    }
  }

  return { state, positionMs, progress: positionMs / duration, bars, rate,
    toggle, seek, setRate: changeRate, stop, canTranscribe: eligible && canTranscribe,
    transcribing, transcript, transcribe, transcriptLabel: shared ? 'Auto transcript · Shared' : 'Auto transcript · Only on this device',
    error: error || (transcriptionFailed && !transcript ? 'Couldn’t transcribe on this device.' : '') };
}
