/// <reference lib="esnext.typedarrays" />
import { isLinux } from './platform';
import { MAX_ATTACHMENT_BYTES, safeFileName } from '../../../mobile/attachments';
import type { AttachmentInfo, ChatAttachment } from '../../../mobile/model';
import { discardFile, MAX_LARGE_FILE_BYTES } from '../../../mobile/largeFiles';
import { checkDocumentHeader } from '../../shared/documentDrop';
import { isRegularFile, largeFiles, saveFile } from './shell';

export function discardDraftFile(file?: ChatAttachment) {
  if (file?.localFileId) void discardFile(file.localFileId).catch(() => {});
}

export async function prepareFile(file: File, originals: boolean, active: () => boolean, dropped = false): Promise<ChatAttachment> {
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_LARGE_FILE_BYTES) throw new Error('Choose a nonempty file up to 4 GB.');
  if (!file.name || /[/\0]/.test(file.name) || !(await isRegularFile?.(file))) {
    throw new Error('Choose a regular file on this computer.');
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    if (!originals) throw new Error('Update your node to send files over 4 MiB.');
    const name = safeFileName(file.name);
    const id = await largeFiles.stage(file.size);
    try {
      const chunk = 1024 * 1024;
      for (let offset = 0; offset < file.size; offset += chunk) {
        if (!active()) throw new Error('Attachment canceled.');
        const data = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer());
        if (!active()) throw new Error('Attachment canceled.');
        if (data.length !== Math.min(chunk, file.size - offset)) throw new Error('Couldn’t read the whole file.');
        if (dropped && !offset) checkDocumentHeader(data);
        await largeFiles.write(id, offset, data.toBase64());
      }
      if (!active()) throw new Error('Attachment canceled.');
      await largeFiles.finish(id);
      return { kind: 'file', name, size: file.size, jpeg: '', localFileId: id };
    } catch (error) {
      await largeFiles.abort(id).catch(() => {});
      throw error;
    }
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size) throw new Error('Couldn’t read the whole file.');
  if (dropped) checkDocumentHeader(bytes);
  return { kind: 'file', name: safeFileName(file.name), size: file.size, jpeg: bytes.toBase64() };
}

export async function pickFile(originals: boolean, active: () => boolean): Promise<ChatAttachment | null> {
  const picker = document.createElement('input');
  picker.type = 'file';
  const file = await new Promise<File | null>(resolve => {
    picker.oncancel = () => resolve(null);
    picker.onchange = () => resolve(picker.files?.[0] ?? null);
    picker.showPicker();
  });
  return file && prepareFile(file, originals, active);
}

export async function saveAttachment(info: AttachmentInfo, jpeg: string): Promise<void> {
  await saveFile(info.kind === 'voice' ? 'Voice message.wav' : safeFileName(info.name), jpeg);
}

const rate = 16000;
const maxSeconds = 120;

// Chromium records Opus. Decode off the output device at our common rate
// and pack one channel of signed PCM16, with no platform-specific chunks.
async function encodeVoice(data: Blob): Promise<ChatAttachment> {
  const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await data.arrayBuffer());
  const samples = Math.min(audio.length, maxSeconds * rate);
  if (samples < 16) throw new Error('Record a longer voice message.');
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = new TextEncoder();
  bytes.set(text.encode('RIFF'));
  view.setUint32(4, bytes.length - 8, true);
  bytes.set(text.encode('WAVEfmt '), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set(text.encode('data'), 36);
  view.setUint32(40, samples * 2, true);
  const left = audio.getChannelData(0);
  const right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
  for (let i = 0; i < samples; i++) {
    const sample = Math.round((left[i] + right[i]) * 16384);
    view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, sample)), true);
  }
  return { kind: 'voice', durationMs: Math.round(samples * 1000 / rate), size: bytes.length, jpeg: bytes.toBase64() };
}

// Meter the same track as the encoder. There is deliberately no connection
// to the speakers and no second call to getUserMedia.
function capture(recorder: MediaRecorder, context: AudioContext) {
  const meter = context.createAnalyser();
  meter.fftSize = 1024;
  const samples = new Float32Array(meter.fftSize);
  context.createMediaStreamSource(recorder.stream).connect(meter);
  const chunks: Blob[] = [];
  const result = new Promise<Blob>(resolve => {
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.onstop = () => {
      release();
      resolve(new Blob(chunks, { type: recorder.mimeType }));
    };
  });
  let started = performance.now();
  let elapsed = 0;
  let limit: number;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    window.clearTimeout(limit);
    recorder.stream.getTracks().forEach(track => track.stop());
    void context.close().catch(() => {});
  };
  const stop = () => {
    if (recorder.state !== 'inactive') recorder.stop();
    release();
    return result;
  };
  recorder.start();
  limit = window.setTimeout(stop, maxSeconds * 1000);
  return {
    stop,
    time: () => elapsed + (recorder.state === 'recording' ? performance.now() - started : 0),
    level() {
      if (recorder.state !== 'recording') return 0;
      meter.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      return Math.min(1, Math.sqrt(peak));
    },
    pause() {
      if (recorder.state !== 'recording') return;
      recorder.pause();
      recorder.stream.getTracks().forEach(track => { track.enabled = false; });
      window.clearTimeout(limit);
      elapsed += performance.now() - started;
    },
    resume() {
      if (recorder.state !== 'paused') return;
      const remaining = maxSeconds * 1000 - elapsed;
      if (remaining <= 0) { void stop(); return; }
      recorder.resume();
      recorder.stream.getTracks().forEach(track => { track.enabled = true; });
      started = performance.now();
      limit = window.setTimeout(stop, remaining);
    },
    get ended() { return recorder.state === 'inactive'; },
  };
}

let recording: ReturnType<typeof capture> | undefined;
let requesting: symbol | undefined;

export function voiceVisible() {
  return document.visibilityState === 'visible' && !document.documentElement.hasAttribute('data-window-hidden');
}

function canCapture() {
  return document.hasFocus() && voiceVisible();
}

export async function startVoice(): Promise<void> {
  if (recording || requesting) throw new Error('Already recording.');
  if (!canCapture()) throw new Error('Return to your chat to record.');
  // Reserve the microphone before the permission prompt. A delayed grant
  // must not record another memo started while the prompt was open.
  const request = requesting = Symbol();
  void stopPlayback();
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    if (request !== requesting || !canCapture()) throw new DOMException('Recording canceled', 'AbortError');
    context = new AudioContext();
    recording = capture(new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' }), context);
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    void context?.close().catch(() => {});
    if (request !== requesting) throw new DOMException('Recording canceled', 'AbortError');
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error(isLinux ? 'Allow microphone access for Pepper in your desktop settings.'
        : 'Allow microphone access in Windows privacy settings.');
    }
    throw new Error('Could not start recording. Check your microphone.');
  } finally {
    if (requesting === request) requesting = undefined;
  }
}

export async function pauseRecording() { recording?.pause(); }
export async function resumeRecording() {
  if (!canCapture()) throw new Error('Return to your chat to resume recording.');
  recording?.resume();
}
export async function recordingLevel() { return recording?.level() ?? 0; }
export function recordingTime() {
  return !recording || recording.ended ? undefined : recording.time();
}

export async function stopVoice(): Promise<ChatAttachment> {
  if (!recording) throw new Error('No recording in progress.');
  const data = recording.stop();
  recording = undefined;
  try {
    return await encodeVoice(await data);
  } catch {
    throw new Error('Could not record audio. Try recording a longer message.');
  }
}

export async function cancelVoice(): Promise<void> {
  requesting = undefined;
  void recording?.stop();
  recording = undefined;
}

let playback: { audio: HTMLAudioElement; finish(): void } | undefined;

export async function playVoice(jpeg: string, onEnd: () => void): Promise<void> {
  if (recording || requesting) throw new Error('Finish recording first.');
  if (!voiceVisible()) throw new Error('Return to your chat to play a voice message.');
  playback?.finish();
  if (jpeg.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) throw new Error('Voice message too large.');
  const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(jpeg)], { type: 'audio/wav' }));
  const audio = new Audio(url);
  const finish = () => {
    if (playback?.audio !== audio) return;
    playback = undefined;
    audio.onended = audio.onerror = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
    onEnd();
  };
  playback = { audio, finish };
  audio.onended = audio.onerror = finish;
  try {
    await audio.play();
  } catch (error) {
    finish();
    if (!(error instanceof DOMException && error.name === 'AbortError')) throw new Error('Could not play voice message.');
  }
}

export async function stopPlayback() { playback?.finish(); }
export async function pausePlayback() { playback?.audio.pause(); }
export async function resumePlayback() {
  if (!voiceVisible()) return playback?.finish();
  await playback?.audio.play();
}
export async function playbackPosition() { return playback ? playback.audio.currentTime * 1000 : -1; }
export async function seekPlayback(ms: number) {
  if (playback && Number.isFinite(ms)) playback.audio.currentTime = Math.max(0, ms / 1000);
}
export async function setPlaybackRate(rate: number) {
  if (playback && [1, 1.25, 1.5, 2].includes(rate)) playback.audio.playbackRate = rate;
}

// Neither desktop target ships a supported offline file recognizer. Browser
// dictation may send audio to a server or open a microphone instead.
export async function canTranscribeVoice() { return false; }
export async function transcribeVoice(_jpeg: string): Promise<string> {
  throw new Error('On-device transcription is unavailable.');
}
