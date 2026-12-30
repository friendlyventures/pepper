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
  if (!file.name || /[/\\\0]/.test(file.name) || !(await isRegularFile?.(file))) {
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

let recording: { stop: () => Promise<Blob> } | undefined;
let generation = 0;

export async function startVoice(): Promise<void> {
  if (recording) throw new Error('Already recording.');
  const request = ++generation;
  void stopPlayback();
  let stream: MediaStream | undefined;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    if (request !== generation) throw new DOMException('Recording canceled', 'AbortError');
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    const chunks: Blob[] = [];
    const result = new Promise<Blob>(resolve => {
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => {
        release();
        resolve(new Blob(chunks, { type: recorder.mimeType }));
      };
    });
    const release = () => {
      clearTimeout(limit);
      recorder.stream.getTracks().forEach(track => track.stop());
    };
    const stop = () => {
      if (recorder.state !== 'inactive') recorder.stop();
      release();
      return result;
    };
    recorder.start();
    const limit = setTimeout(stop, maxSeconds * 1000);
    recording = { stop };
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    if (request !== generation) throw new DOMException('Recording canceled', 'AbortError');
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error(isLinux ? 'Allow microphone access for Pepper in your desktop settings.'
        : 'Allow microphone access in Windows privacy settings.');
    }
    throw new Error('Could not start recording. Check your microphone.');
  }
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
  generation++;
  void recording?.stop();
  recording = undefined;
}

let finishPlayback: (() => void) | undefined;

export async function playVoice(jpeg: string, onEnd: () => void): Promise<void> {
  if (recording) throw new Error('Finish recording first.');
  finishPlayback?.();
  if (jpeg.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) throw new Error('Voice message too large.');
  const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(jpeg)], { type: 'audio/wav' }));
  const audio = new Audio(url);
  const finish = () => {
    if (finishPlayback !== finish) return;
    finishPlayback = undefined;
    audio.onended = audio.onerror = null;
    audio.pause();
    URL.revokeObjectURL(url);
    onEnd();
  };
  finishPlayback = audio.onended = audio.onerror = finish;
  try {
    await audio.play();
  } catch (error) {
    finish();
    if (!(error instanceof DOMException && error.name === 'AbortError')) throw new Error('Could not play voice message.');
  }
}

export async function stopPlayback(): Promise<void> {
  finishPlayback?.();
}
