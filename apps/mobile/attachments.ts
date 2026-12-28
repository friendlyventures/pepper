import { mediaLabel, type AttachmentInfo, type ChatAttachment } from './model';
import { MAX_LARGE_FILE_BYTES, validFileId } from './largeFiles';

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;

export function isAudioFile(name: string) {
  return /\.(?:aac|aif|aiff|alac|amr|caf|flac|m4a|m4b|mp3|oga|ogg|opus|wav|wma)$/i.test(name);
}

export function attachmentLabel(attachment: AttachmentInfo) {
  return mediaLabel(undefined, attachment);
}

// Use a single portable leaf name across the node and all save dialogs.
// Replace unsafe characters from local pickers, reject invalid wire metadata.
export function safeFileName(name: string) {
  let leaf = name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufffd]/g, '_')
    .trim().replace(/[.\s]+$/, '');
  if (/^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/i.test(leaf)) leaf = '_' + leaf;
  const encoder = new TextEncoder();
  if (encoder.encode(leaf).length > 180) {
    const suffix = leaf.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? '';
    let remaining = 180 - suffix.length;
    let prefix = '';
    for (const char of leaf) {
      remaining -= encoder.encode(char).length;
      if (remaining < 0) break;
      prefix += char;
    }
    leaf = prefix.replace(/[.\s]+$/, '') + suffix;
  }
  return leaf || 'File';
}

// A document picker or share supplies original bytes or a private upload ID.
// Keep provider metadata out of the draft, especially paths and source URLs.
export function selectedFile({ name, size, jpeg, localFileId }: {
  name: string; size: number; jpeg: string; localFileId?: string;
}): Extract<ChatAttachment, { kind: 'file' }> {
  if (typeof name !== 'string' || /[/\\]/.test(name) || name === '.' || name === '..') {
    throw new Error('Choose a file with a valid name.');
  }
  const file = { kind: 'file' as const, name: safeFileName(name), size, jpeg,
    ...(localFileId !== undefined && { localFileId }) };
  attachmentInfo(file);
  return file;
}

export function attachmentInfo(attachment: ChatAttachment): AttachmentInfo {
  const { kind, jpeg, size } = attachment;
  if (attachment.localFileId !== undefined) {
    if (kind !== 'file' || !validFileId(attachment.localFileId) || jpeg !== '' ||
        !Number.isSafeInteger(size) || size <= MAX_ATTACHMENT_BYTES || size > MAX_LARGE_FILE_BYTES ||
        typeof attachment.name !== 'string' || safeFileName(attachment.name) !== attachment.name) {
      throw new Error('Choose a valid file up to 4 GB.');
    }
    return { kind, name: attachment.name, size };
  }
  if (!Number.isInteger(size) || size < 1 || size > MAX_ATTACHMENT_BYTES ||
      typeof jpeg !== 'string' || jpeg.length !== Math.ceil(size / 3) * 4 ||
      jpeg.length / 4 * 3 - (jpeg.endsWith('==') ? 2 : jpeg.endsWith('=') ? 1 : 0) !== size ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)) {
    throw new Error('Choose a nonempty file up to 4 MiB.');
  }
  if (kind === 'file') {
    if (typeof attachment.name !== 'string' || safeFileName(attachment.name) !== attachment.name) {
      throw new Error('Invalid file name.');
    }
    return { kind, name: attachment.name, size };
  }
  // 44-byte WAV header followed by 16 kHz mono PCM16. The node verifies
  // the actual header and samples before a message can enter history.
  const pcmBytes = size - 44;
  if (kind !== 'voice' || pcmBytes % 2 !== 0 || pcmBytes > 120 * 32000 ||
      attachment.durationMs < 1 || Math.round(pcmBytes / 32) !== attachment.durationMs) {
    throw new Error('Choose a voice message up to two minutes long.');
  }
  return { kind, durationMs: attachment.durationMs, size };
}
