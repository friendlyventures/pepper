import { NativeModules } from 'react-native';
import { stageDesktopMedia } from '../../shared/desktopMedia';
import { safeFileName } from '../../../mobile/attachments';
import {
  inlineMediaLimits, mediaExportLimits, planMediaExport,
  type MediaQualityDefaults, type MediaQualitySource,
} from '../../../mobile/mediaQuality';
import type { ChatAttachment, ChatImage } from '../../../mobile/model';

type MacSource = MediaQualitySource & { id: string; originalSize?: number };
type NativePreview = ChatImage & { draftMedia?: MacSource };
type StagedFile = Omit<Extract<ChatAttachment, { kind: 'file' }>, 'kind'>;
const bridge = NativeModules.PepperAttachments;
const videoIDs = new WeakMap<ChatImage, string>();

// The preview frame is a JPEG. Only the native player can resolve the video
// token, while the source path never leaves the picker.
export function macMediaPoster(image: ChatImage) {
  return videoIDs.has(image) ? 'data:image/jpeg;base64,' + image.jpeg : undefined;
}

export function macDraftVideoUri(image: ChatImage) {
  const id = videoIDs.get(image);
  return id ? 'pepper-draft:' + id : undefined;
}

function withCancellation<T>(id: string, signal: AbortSignal, start: () => Promise<T>) {
  if (signal.aborted) return Promise.reject(new Error('Preparation cancelled.'));
  const cancel = () => bridge.cancelDraftExport(id);
  signal.addEventListener('abort', cancel);
  return start().finally(() => signal.removeEventListener('abort', cancel));
}

export function stageMacMedia(images: NativePreview[], defaults: Partial<MediaQualityDefaults>,
  extended: boolean, largeFiles = false): ChatImage[] {
  return images.map(image => {
    if (!image.draftMedia) return image; // GIF, bot still or legacy picker.
    const { draftMedia, ...preview } = image;
    const { id, originalSize, ...source } = draftMedia;
    bridge.claimDraftMedia(id);
    const originalAvailable = !!originalSize && (largeFiles || originalSize <= inlineMediaLimits.video.maxBytes);
    const staged = stageDesktopMedia(preview, {
      ...source, originalAvailable,
      prepare(quality, signal, currentExtended = extended, includeHDR = false, videoLimit) {
        const { width, height, maxLongEdge, jpegQuality, videoBitrate, audioBitrate } = planMediaExport(source, quality);
        const limits = currentExtended ? mediaExportLimits : inlineMediaLimits;
        return withCancellation<ChatImage>(id, signal, () =>
          bridge.exportDraftMedia(id, { width, height, maxLongEdge, jpegQuality, videoBitrate, audioBitrate,
            includeHDR: includeHDR && currentExtended && source.kind === 'video' && source.hdr === true && quality === 'high',
            maxBytes: source.kind === 'video' ? videoLimit : limits.photo.maxBytes }));
      },
      release: () => bridge.releaseDraftMedia(id),
      original: originalAvailable ? async signal => {
        const file = await withCancellation<StagedFile>(id, signal, () => bridge.originalDraftMedia(id, largeFiles));
        return { ...file, kind: 'file', name: safeFileName(file.name) };
      } : undefined,
    }, defaults);
    if (image.kind === 'video') videoIDs.set(staged, id);
    return staged;
  });
}
