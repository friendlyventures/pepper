import { MAX_ATTACHMENT_BYTES, safeFileName } from './attachments';
import { readBoundedFile } from './largeFiles';
import type { AttachmentInfo, ChatsProps, Message } from './model';

// Hints for a card only. Never feed these to the document viewer or save them
// in place of the original. No URL, path or executable type comes from a hint.
export type FilePreview = { thumbnail?: string; pages?: number; excerpt?: string };

export function fileKind(name: string) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  switch (ext) {
    case 'pdf': return 'pdf';
    case 'epub': return 'epub';
    case 'txt': case 'md': case 'markdown': return 'text';
    case 'doc': case 'docx': case 'xls': case 'xlsx': case 'ppt': case 'pptx': return 'office';
    case 'zip': case '7z': case 'rar': case 'gz': case 'tar': case 'tgz': case 'bz2': case 'xz': return 'archive';
    default: return 'other';
  }
}

const documentLimit = 16 * 1024 * 1024;
const textLimit = 1024 * 1024;

export function canPreviewFile(info: AttachmentInfo) {
  if (info.kind !== 'file' || !Number.isSafeInteger(info.size) || info.size < 1 ||
      safeFileName(info.name) !== info.name) return false;
  const kind = fileKind(info.name);
  return kind !== 'archive' && kind !== 'other' && info.size <= (kind === 'text' ? textLimit : documentLimit);
}

// Explicit user action only. Keep the session, deletion and membership checks
// of the ordinary attachment readers, including across each transfer chunk.
export async function readPreviewFile(chat: Pick<ChatsProps, 'loadAttachment' | 'saveLargeFile'>,
  message: Message, active: () => boolean): Promise<string> {
  const info = message.attachment;
  if (!active() || !info || message.image || !canPreviewFile(info)) throw new Error('Preview unavailable.');
  if (info.size > MAX_ATTACHMENT_BYTES) {
    const save = chat.saveLargeFile;
    if (!save) throw new Error('Preview unavailable.');
    return readBoundedFile(info.size, documentLimit, active, sink => save(message, sink));
  }
  const data = await chat.loadAttachment?.(message);
  if (!active() || !data || data.length !== Math.ceil(info.size / 3) * 4 ||
      data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) !== info.size) {
    throw new Error('Preview unavailable.');
  }
  return data;
}
