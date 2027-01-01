import { fromByteArray, toByteArray } from 'base64-js';
import { type NativeModule, requireNativeModule } from 'expo';
import { PermissionsAndroid, Platform } from 'react-native';

import { MAX_ATTACHMENT_BYTES, safeFileName, selectedFile } from './attachments';
import { saveFile } from './largeFiles';
import type { AttachmentInfo, ChatAttachment } from './model';

declare class Actions extends NativeModule<{
  onVoiceEnd: (event: { id: number }) => void;
  onRecordingInterrupted: (event: { id: string }) => void;
}> {
  pickFile(): Promise<{ name: string; jpeg: string; size: number } | null>;
  saveAttachment(name: string, jpeg: string): Promise<void>;
  previewDocument?(name: string, data: string): Promise<boolean>;
  requestMicrophone(): Promise<boolean>;
  startVoice(): Promise<void | string>;
  stopVoice(): Promise<{ durationMs: number; jpeg: string; size: number }>;
  cancelVoice(): Promise<void>;
  recordingLevel(): Promise<number>;
  pauseRecording(): Promise<void>;
  resumeRecording(): Promise<void>;
  playVoice(jpeg: string, id: number): Promise<void>;
  stopPlayback(): Promise<void>;
  pausePlayback(): Promise<void>;
  resumePlayback(): Promise<void>;
  playbackPosition(): Promise<number>;
  seekPlayback(ms: number): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  canTranscribeVoice?(): Promise<boolean>;
  transcribeVoice?(jpeg: string): Promise<string>;
}

const actions = requireNativeModule<Actions>('PepperActions');
export const supportsFilePreview = typeof actions.previewDocument === 'function';

export function previewDocument(name: string, data: string) {
  return actions.previewDocument?.(safeFileName(name), data) ?? Promise.resolve(false);
}

// Saving when a reader is unavailable should also work after the connection
// drops. Use the original in hand and respect the native inline export limit.
export async function savePreviewCopy(info: Extract<AttachmentInfo, { kind: 'file' }>, data: string, active: () => boolean) {
  if (!active()) return;
  if (info.size <= MAX_ATTACHMENT_BYTES) return saveAttachment(info, data);
  const bytes = toByteArray(data);
  if (bytes.length !== info.size) throw new Error('Incomplete file.');
  return saveFile(safeFileName(info.name), info.size, () => {
    if (!active()) throw new Error('Save cancelled.');
  }, async offset => ({ data: fromByteArray(bytes.subarray(offset, offset + 1024 * 1024)) }), () => {});
}

export async function pickFile(): Promise<ChatAttachment | null> {
  const picked = await actions.pickFile().catch(() => {
    throw new Error('Choose a readable, non-empty file up to 4 MiB.');
  });
  if (!picked) return null;
  if (!picked.size || picked.size > MAX_ATTACHMENT_BYTES) throw new Error('Choose a file up to 4 MiB.');
  return selectedFile(picked);
}

export async function saveAttachment(info: AttachmentInfo, jpeg: string): Promise<void> {
  const name = info.kind === 'file' ? safeFileName(info.name) : 'Voice message.wav';
  await actions.saveAttachment(name, jpeg).catch(() => {
    throw new Error('Could not save the file. Check your storage and try again.');
  });
}

let request = 0;
let recordingID: string | undefined;

// A queued headset or interruption event must not finish the next draft.
export function onRecordingInterrupted(stop: () => void): () => void {
  if (Platform.OS !== 'ios') return () => {};
  const listener = actions.addListener('onRecordingInterrupted', ({ id }) => {
    if (id === recordingID) stop();
  });
  return () => listener.remove();
}

export async function startVoice(): Promise<void> {
  const id = ++request;
  recordingID = undefined;
  const allowed = Platform.OS === 'android'
    ? await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) === 'granted'
    : await actions.requestMicrophone();
  if (!allowed) throw new Error('Allow microphone access in Settings to record a voice message.');
  if (id !== request) return;
  await stopPlayback();
  if (id !== request) return;
  const key = await actions.startVoice().catch(() => {
    throw new Error('Could not start recording. Check your microphone and try again.');
  });
  if (id === request && typeof key === 'string') recordingID = key;
}

export async function cancelVoice(): Promise<void> {
  request++;
  recordingID = undefined;
  await actions.cancelVoice();
}

export function recordingLevel() {
  return actions.recordingLevel();
}

export function pauseRecording() {
  return actions.pauseRecording();
}

export function resumeRecording() {
  return actions.resumeRecording();
}

export async function stopVoice(): Promise<ChatAttachment> {
  request++;
  recordingID = undefined;
  const recording = await actions.stopVoice().catch(() => {
    throw new Error('Could not finish recording. Try recording a longer message.');
  });
  return { ...recording, kind: 'voice' };
}

// An end notification for a replaced player must never reset the next player's UI.
let nextId = 0;
let finishPlayback: (() => void) | undefined;
export async function playVoice(jpeg: string, onEnd: () => void): Promise<void> {
  finishPlayback?.();
  const id = ++nextId;
  const listener = actions.addListener('onVoiceEnd', event => {
    if (event.id === id) finish();
  });
  function finish() {
    if (finishPlayback !== finish) return;
    finishPlayback = undefined;
    listener.remove();
    onEnd();
  }
  finishPlayback = finish;
  try {
    await actions.playVoice(jpeg, id);
  } catch {
    finish();
    throw new Error('Could not play this voice message.');
  }
}

export async function stopPlayback(): Promise<void> {
  finishPlayback?.();
  await actions.stopPlayback();
}

export function pausePlayback() {
  return actions.pausePlayback();
}

export function resumePlayback() {
  return actions.resumePlayback();
}

export function playbackPosition() {
  return actions.playbackPosition();
}

export function seekPlayback(ms: number) {
  return actions.seekPlayback(ms);
}

export function setPlaybackRate(rate: number) {
  return actions.setPlaybackRate(rate);
}

export async function canTranscribeVoice(): Promise<boolean> {
  if (!actions.canTranscribeVoice || !actions.transcribeVoice) return false;
  return actions.canTranscribeVoice().catch(() => false);
}

export async function transcribeVoice(jpeg: string): Promise<string> {
  if (!actions.transcribeVoice) throw new Error('Transcription is unavailable on this device.');
  return actions.transcribeVoice(jpeg).catch(() => {
    throw new Error('Couldn’t transcribe this voice message.');
  });
}
