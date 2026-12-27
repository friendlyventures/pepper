import { byteLength, fromByteArray, toByteArray } from 'base64-js';
import { attachmentInfo, MAX_ATTACHMENT_BYTES } from './attachments';
import { peerId } from './groups';
import { staticLocationBody } from './location';
import { resolveSelection } from './messageSelection';
import { matchesMediaUri, mediaInfo, photoFormat, type ChatsProps, type Message } from './model';
import { stillPhotoBase64 } from './motionPhoto';
import { inlineVideoForExport, receivePrimaryVideo } from './videoExport';

export type SelectionFile = { name: string; mime: string; base64: string; offset?: number; size?: number };

// A sender-provided filename must never become a path or an executable suffix
// on the receiving OS. Keep common document and media types recognizable.
const fileTypes = new Map([
  ['pdf', 'application/pdf'], ['txt', 'text/plain'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['png', 'image/png'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['heic', 'image/heic'],
  ['mp4', 'video/mp4'], ['mov', 'video/quicktime'], ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'],
  ['wav', 'audio/wav'], ['flac', 'audio/flac'], ['ogg', 'audio/ogg'],
]);

function documentName(name: string, index: number) {
  const ext = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? '';
  const mime = fileTypes.get(ext);
  return { name: `file-${index}.${mime ? ext : 'bin'}`, mime: mime ?? 'application/octet-stream' };
}

async function readFile(chat: ChatsProps, m: Message, index: number, active: () => boolean): Promise<SelectionFile> {
  if (m.image && chat.loadImage) {
    const uri = await chat.loadImage(m, active);
    if (!matchesMediaUri(m.image, uri)) throw new Error('Media unavailable.');
    const base64 = uri.slice(uri.indexOf(',') + 1);
    mediaInfo({ ...m.image, jpeg: base64 }, m.image.size !== undefined);
    if (m.image.kind) return { name: `video-${index}.mp4`, mime: 'video/mp4',
      base64: inlineVideoForExport(base64, m.image.hdrSize) };
    return photoFormat(base64) === 'png'
      ? { name: `photo-${index}.png`, mime: 'image/png', base64 }
      : { name: `photo-${index}.jpg`, mime: 'image/jpeg', base64: stillPhotoBase64(base64, m.image.motionSize) };
  }
  if (m.attachment && chat.loadAttachment) {
    const base64 = await chat.loadAttachment(m);
    const info = attachmentInfo({ ...m.attachment, jpeg: base64 });
    if (info.kind === 'voice') return { name: `voice-${index}.wav`, mime: 'audio/wav', base64 };
    return { ...documentName(info.name, index), base64 };
  }
  throw new Error('Attachment unavailable.');
}

// The platform stages one file at a time and presents the share sheet only
// after this resolves. Any failure invalidates the whole staged selection.
export async function exportSelection(chat: ChatsProps, messages: readonly Message[], active: () => boolean,
  write: (file: SelectionFile) => Promise<void>): Promise<string> {
  if (!messages.length) throw new Error('Select a message to share.');
  const peer = peerId(messages[0], chat.account.id);
  function checkSelection() {
    if (!active() || chat.connection === 'revoked' || resolveSelection(chat, peer, messages) !== messages) {
      throw new Error('The selection changed. Review it before sharing.');
    }
  }
  checkSelection();
  if (!chat.saveLargeFile && messages.some(m => (m.attachment?.size ?? m.image?.size ?? 0) > MAX_ATTACHMENT_BYTES)) {
    throw new Error('Update Pepper to share files over 4 MiB.');
  }

  const text: string[] = [];
  let count = 0;
  for (const message of messages) {
    if (message.body) text.push(staticLocationBody(message.body));
    const info = message.attachment;
    const image = message.image;
    const size = image?.size;
    // Motion Photos must pass through stillPhotoBase64 before any bytes are
    // staged. A direct stream would also share the MP4 and its audio.
    if (size && size > MAX_ATTACHMENT_BYTES && image.motionSize === undefined) {
      if (!chat.saveLargeFile || info || image.kind === 'gif') throw new Error('Media unavailable.');
      const index = ++count;
      if (image.hdrSize !== undefined) {
        const video = { name: `video-${index}.mp4`, mime: 'video/mp4' };
        const base64 = await receivePrimaryVideo(message, chat.saveLargeFile, active,
          (offset, data, size) => write({ ...video, base64: data, offset, size }));
        if (base64) await write({ ...video, base64 });
        checkSelection();
        continue;
      }
      let file: Pick<SelectionFile, 'name' | 'mime'> | undefined;
      await chat.saveLargeFile(message, {
        active,
        async write(offset, base64) {
          if (offset === 0) {
            if (image.kind === 'video') file = { name: `video-${index}.mp4`, mime: 'video/mp4' };
            else {
              const format = photoFormat(base64);
              if (!format) throw new Error('Photo unavailable.');
              file = { name: `photo-${index}.${format === 'png' ? 'png' : 'jpg'}`, mime: `image/${format}` };
            }
          }
          if (!file || !active()) throw new Error('Sharing cancelled.');
          await write({ ...file, base64, offset, size });
        },
      });
    } else if (info && info.size > MAX_ATTACHMENT_BYTES) {
      if (info.kind !== 'file' || !chat.saveLargeFile) throw new Error('File unavailable.');
      const file = documentName(info.name, ++count);
      await chat.saveLargeFile(message, {
        active,
        write: (offset, base64) => write({ ...file, base64, offset, size: info.size }),
      });
    } else if (message.image || info) {
      const file = await readFile(chat, message, ++count, active);
      if (!active()) throw new Error('Sharing cancelled.');
      if (image?.motionSize && byteLength(file.base64) > MAX_ATTACHMENT_BYTES) {
        // Re-chunk the sanitized still to respect the native bridge limit.
        const bytes = toByteArray(file.base64);
        const step = 1024 * 1024;
        for (let offset = 0; offset < bytes.length; offset += step) {
          if (!active()) throw new Error('Sharing cancelled.');
          await write({ ...file, base64: fromByteArray(bytes.subarray(offset, offset + step)), offset, size: bytes.length });
        }
      } else await write(file);
      if (!active()) throw new Error('Sharing cancelled.');
    } else if (!message.body) {
      throw new Error('Message unavailable.');
    }
  }
  if (count) checkSelection();
  return text.join('\n\n');
}
