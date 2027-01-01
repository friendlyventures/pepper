import { NativeModules } from 'react-native';
import { toByteArray } from 'base64-js';
import { checkDocumentHeader } from '../../shared/documentDrop';
import { discardFile, registerLargeFiles } from '../../../mobile/largeFiles';
import { safeFileName } from '../../../mobile/attachments';
import { fileKind } from '../../../mobile/filePreview';
import type { AttachmentInfo, ChatAttachment } from '../../../mobile/model';

const bridge = NativeModules.PepperAttachments;

export const supportsFilePreview = typeof bridge?.previewDocument === 'function';

export function previewDocument(info: Extract<AttachmentInfo, { kind: 'file' }>, encoded: string): Promise<boolean> {
  return bridge.previewDocument(safeFileName(info.name), fileKind(info.name), info.size, encoded);
}

// Older native installations may run this bundle before the next app upgrade.
// Advertise large transfers only when the entire disk-backed bridge is present.
if (bridge?.pickOriginal && bridge.readChunk && bridge.releaseFile && bridge.beginFile &&
    bridge.writeChunk && bridge.finishFile && bridge.abortFile) {
  registerLargeFiles({
    read: (id, offset, length) => bridge.readChunk(id, offset, length),
    release: id => bridge.releaseFile(id),
    prune: bridge.pruneLarge ? keep => bridge.pruneLarge(keep) : undefined,
    begin: (name, size) => bridge.beginFile(safeFileName(name), size),
    write: (id, offset, data) => bridge.writeChunk(id, offset, data),
    finish: id => bridge.finishFile(id),
    abort: id => bridge.abortFile(id),
  });
}

export function discardDraft(file?: ChatAttachment | null) {
  if (file?.localFileId) void discardFile(file.localFileId).catch(() => {});
}

export async function pickFile(large: boolean, ticket?: string): Promise<ChatAttachment | null> {
  const file = await (ticket ? bridge.takeDrop(ticket, large) : large ? bridge.pickOriginal() : bridge.pickFile());
  if (!file) return null;
  if (ticket) {
    try {
      const encoded = file.localFileId ? await bridge.readChunk(file.localFileId, 0, 1024 * 1024) : file.jpeg;
      checkDocumentHeader(toByteArray(encoded.slice(0, 24)));
    } catch (error) {
      discardDraft(file);
      throw error;
    }
  }
  return { kind: 'file', name: safeFileName(file.name), size: file.size, jpeg: file.jpeg,
    ...(file.localFileId && { localFileId: file.localFileId }) };
}

export function saveAttachment(info: AttachmentInfo, jpeg: string): Promise<void> {
  const name = info.kind === 'file' ? safeFileName(info.name) : 'Voice message.wav';
  return bridge.saveAttachment(name, info.size, jpeg);
}

export function startVoice(): Promise<void> {
  return bridge.startVoice();
}

export function stopVoice(): Promise<ChatAttachment> {
  return bridge.stopVoice();
}

export function cancelVoice(): Promise<void> {
  return bridge.cancelVoice();
}

export function playVoice(jpeg: string, onEnd: () => void): Promise<void> {
  return bridge.playVoice(jpeg, onEnd);
}

export function stopPlayback(): Promise<void> {
  return bridge.stopPlayback();
}

export function pausePlayback(): Promise<void> {
  return bridge.pausePlayback();
}

export function resumePlayback(): Promise<void> {
  return bridge.resumePlayback();
}

export function playbackPosition(): Promise<number> {
  return bridge.playbackPosition();
}

export function seekPlayback(ms: number): Promise<void> {
  return bridge.seekPlayback(ms);
}

export function setPlaybackRate(rate: number): Promise<void> {
  return bridge.setPlaybackRate(rate);
}

export function recordingLevel(): Promise<number> {
  return bridge.recordingLevel();
}

export function pauseRecording(): Promise<void> {
  return bridge.pauseRecording();
}

export function resumeRecording(): Promise<void> {
  return bridge.resumeRecording();
}

export function canTranscribeVoice(): Promise<boolean> {
  return bridge.canTranscribeVoice?.() ?? Promise.resolve(false);
}

export function transcribeVoice(jpeg: string): Promise<string> {
  return bridge.transcribeVoice(jpeg);
}
