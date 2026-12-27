import { type ChatImage, mediaInfo, mediaUri } from './model';
import { stillPhotoBase64 } from './motionPhoto';
import type { MediaQualitySource } from './mediaQuality';

// Never persist this capability or send it as part of a message. Only the
// native picker knows how to resolve an id to the user's current selection.
export type DraftMediaSource = MediaQualitySource & {
  id: string;
  previewUri?: string;
  previewMuted?: boolean;
  motionBytes?: number;
};
export type DraftMedia = ChatImage & { poster?: string; source?: DraftMediaSource };
export const attachmentLimit = 6;
export const fullDraft = 'Send or remove attachments before adding more. You can attach up to six at once.';

// A high resolution video needs only a poster until the sender picks a
// quality. Existing shares and GIFs still carry their complete inline bytes.
export function prepareAttachments(items: DraftMedia[], videos: boolean, existing: number, warning?: string) {
  const added: { image: ChatImage; uri: string; source?: DraftMediaSource }[] = [];
  const rejected: DraftMediaSource[] = [];
  const warnings = new Set<string>();
  if (warning) warnings.add(warning);
  for (const item of items) {
    if (existing + added.length >= attachmentLimit) {
      warnings.add(fullDraft);
      if (item.source) rejected.push(item.source);
      continue;
    }
    if (item.kind && !videos) {
      warnings.add('Update your node to send GIFs and videos.');
      if (item.source) rejected.push(item.source);
      continue;
    }
    try {
      const { source } = item;
      if (source && (item.kind === 'gif' || !source.id ||
          (item.kind === 'video' && !source.previewUri?.startsWith('file:///')) ||
          ![source.width, source.height].every(n => Number.isSafeInteger(n) && n > 0))) {
        throw new Error('Choose the photo or video again.');
      }
      // A pasted Pepper photo may already contain a movie, without a
      // private picker handle. Such photos can only enter the draft as stills.
      const jpeg = item.kind ? item.jpeg : stillPhotoBase64(item.jpeg);
      const info = source && item.kind === 'video' && jpeg === ''
        ? { kind: item.kind, width: source.width, height: source.height }
        : mediaInfo(jpeg === item.jpeg ? item : { width: item.width, height: item.height, jpeg });
      const thumbnail = info.kind ? item.poster : jpeg;
      if (!thumbnail || (info.kind && !thumbnail.startsWith('/9j/'))) {
        throw new Error('Couldn’t create a preview for this attachment.');
      }
      const draftSource: DraftMediaSource | undefined = source && {
        ...source, kind: info.kind === 'video' ? 'video' : 'photo',
        // The local preview can still contain the audio removed by a picker edit.
        originalAvailable: !source.previewMuted && source.originalAvailable,
        // A picker capability is never consent. Muted edits must not
        // reintroduce the audio from the camera original.
        motionAvailable: !info.kind && !source.previewMuted && !source.hasAlpha && source.motionAvailable === true,
        hdr: info.kind === 'video' && source.hdr === true,
      };
      added.push({ source: draftSource, image: { ...info, jpeg }, uri: info.kind
        ? 'data:image/jpeg;base64,' + thumbnail : mediaUri(info, thumbnail) });
    } catch (error) {
      if (item.source) rejected.push(item.source);
      warnings.add(error instanceof Error ? error.message : 'Unsupported attachment.');
    }
  }
  return { added, rejected, warning: [...warnings].join('\n') };
}
