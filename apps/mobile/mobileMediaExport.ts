import { requireNativeModule } from 'expo';
import { Paths } from 'expo-file-system';

import { attachmentInfo, safeFileName } from './attachments';
import { attachmentLimit, fullDraft, type DraftMediaSource } from './draftMedia';
import { discardFile, validFileId } from './largeFiles';
import { inlineMediaLimits, mediaExportLimits, mediaQualityLabel, planMediaExport, supportsMediaQuality, videoExportLimit,
  type MediaQuality } from './mediaQuality';
import { type ChatAttachment, type ChatImage, mediaInfo, outgoingMediaInfo, photoFormat } from './model';
import { motionPhotoInfo, stillPhotoBase64 } from './motionPhoto';

type ExportOptions = ReturnType<typeof planMediaExport> & { maxBytes: number; includeMotion: boolean; includeHDR: boolean };
type NativeExports = {
  maxPlayableVideoBytes?: number;
  exportDraftMedia?(id: string, options: ExportOptions): Promise<ChatImage>;
  releaseDraftMedia?(id: string): Promise<void>;
  cancelDraftExport?(id: string): Promise<void>;
  prepareOriginalFile?(id: string): Promise<ChatAttachment & { kind: 'file' }>;
};
const actions = requireNativeModule<NativeExports>('PepperActions');
export const supportsDraftExport = !!actions.exportDraftMedia;

type DraftPick = {
  image: ChatImage;
  source?: DraftMediaSource;
  quality?: MediaQuality;
  includeMotion?: boolean;
  asFile?: boolean;
};
type SendOptions = {
  canSendExtendedMedia?: boolean; canSendMotionPhotos?: boolean;
  canSendHdrVideo?: boolean;
  canSendLargeVideo?: boolean;
  bot?: boolean; signal?: AbortSignal;
};

export function releaseDraftSource(source?: DraftMediaSource) {
  if (source?.id) void actions.releaseDraftMedia?.(source.id).catch(() => {});
}

// Exports are independent of draft sources. Call only before the mailbox
// accepts a send. After that its durable queue owns any staged files.
export function discardDraftExports(images: readonly ChatImage[]) {
  for (const image of images) {
    if (image.localFileId) void discardFile(image.localFileId).catch(() => {});
  }
}

function check(signal?: AbortSignal) {
  if (signal?.aborted) {
    const error = new Error('Media preparation cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

function watchCancel(id: string, signal?: AbortSignal) {
  const cancel = () => { void actions.cancelDraftExport?.(id).catch(() => {}); };
  signal?.addEventListener('abort', cancel);
  return () => signal?.removeEventListener('abort', cancel);
}

function highHdrVideo(item: DraftPick) {
  return item.image.kind === 'video' && item.source?.hdr === true && item.quality === 'high';
}

async function prepareOne(item: DraftPick, options: SendOptions): Promise<ChatImage> {
  const { image, source, quality } = item;
  const includeMotion = item.includeMotion === true;
  const { bot, signal } = options;
  check(signal);
  if (item.asFile) throw new Error('Send the original file separately.');
  if (includeMotion && (bot || !options.canSendExtendedMedia || !options.canSendMotionPhotos ||
      image.kind || !source?.motionAvailable || source.previewMuted || source.hasAlpha)) {
    throw new Error('Motion isn’t available. Turn off motion to send a still photo.');
  }
  if (bot && image.kind) throw new Error('You can only send a still photo to this bot.');
  if (!source) {
    if (quality) throw new Error('Choose the photo or video again to change its quality.');
    if (!image.kind && stillPhotoBase64(image.jpeg) !== image.jpeg) throw new Error('Choose a still photo.');
    // GIFs and older binaries already supply complete, bounded bytes.
    return { ...mediaInfo(image), jpeg: image.jpeg };
  }
  if (!actions.exportDraftMedia || !quality || image.kind === 'gif') {
    throw new Error('Choose the photo or video again.');
  }
  if (!supportsMediaQuality(source, quality)) throw new Error('Choose an available quality for this item.');
  const kind = image.kind ?? 'photo';
  const extended = !!options.canSendExtendedMedia && !bot;
  const includeHDR = extended && !!options.canSendHdrVideo && highHdrVideo(item);
  const limit = (extended ? mediaExportLimits : inlineMediaLimits)[kind];
  // Older native builds accept only a 32-bit export limit, even for small clips.
  const maxBytes = kind === 'video' ? videoExportLimit({
    canSendExtendedMedia: extended,
    canSendLargeVideo: options.canSendLargeVideo && (actions.maxPlayableVideoBytes ?? 0) >= limit.maxBytes,
  }) : limit.maxBytes;
  const plan = planMediaExport({ ...source, kind }, quality);
  const suggestion = quality === 'dataSaver' ? 'Try a smaller attachment'
    : quality === 'high' ? 'Choose Standard' : 'Choose Data saver';
  const failure = includeMotion ? 'Couldn’t prepare the motion photo. Try again or turn off motion.' :
    'Couldn’t prepare ' + mediaQualityLabel(quality) + ' for this chat. ' +
    suggestion + (bot ? '.' : ' or send as a file.');
  if (!plan.width || !plan.height || Math.max(plan.width, plan.height) > limit.maxLongEdge) {
    throw new Error(failure);
  }

  // Allow for a temporary encode and its private staging copy. Native encoders
  // must still handle a disk filling up or an output larger than the estimate.
  const required = 2 * (includeMotion ? maxBytes : Math.min(plan.estimatedBytes ?? maxBytes, maxBytes));
  if (Paths.availableDiskSpace < required) throw new Error('Free up some space on your device and try again.');

  const stopWatching = watchCancel(source.id, signal);
  let result: ChatImage | undefined;
  try {
    result = await actions.exportDraftMedia(source.id, { ...plan, maxBytes, includeMotion, includeHDR });
    check(signal);
    const info = outgoingMediaInfo(result, extended);
    // Allow codec alignment, but never silently substitute a lower preset,
    // a poster, or a JPEG flattened from a transparent image.
    const tolerance = kind === 'video' ? 16 : 2;
    if ((!includeHDR && info.hdrSize !== undefined) || includeMotion !== (info.motionSize !== undefined) ||
        (!info.kind && !result.localFileId && (includeMotion
          ? motionPhotoInfo(result.jpeg)?.length !== info.motionSize
          : stillPhotoBase64(result.jpeg) !== result.jpeg)) ||
        (result.localFileId !== undefined && !validFileId(result.localFileId)) ||
        info.kind !== image.kind || info.width > source.width || info.height > source.height ||
        Math.abs(info.width - plan.width) > tolerance || Math.abs(info.height - plan.height) > tolerance ||
        (source.hasAlpha && kind === 'photo' && !result.localFileId && photoFormat(result.jpeg) !== 'png')) {
      throw new Error(failure);
    }
    // Whitelist the validated wire fields. No preview URI, local source id,
    // poster, quality selection or native asset metadata reaches history.
    return result.localFileId ? { ...info, jpeg: '', localFileId: result.localFileId } : { ...info, jpeg: result.jpeg };
  } catch {
    if (result) discardDraftExports([result]);
    check(signal);
    throw new Error(failure);
  } finally {
    stopWatching();
  }
}

// One native encoder at a time, even when two mounted conversations submit.
// The caller keeps the original selections until the entire batch is queued.
let encoder = Promise.resolve();
export function prepareDraftSend(items: readonly DraftPick[], options: SendOptions = {}): Promise<ChatImage[]> {
  const batch = encoder.then(async () => {
    if (items.length > attachmentLimit) throw new Error(fullDraft);
    if (options.bot && items.length !== 1) throw new Error('Choose a single photo for this bot.');
    const ready: ChatImage[] = [];
    try {
      check(options.signal);
      for (const item of items) ready.push(await prepareOne(item, options));
      check(options.signal);
      return ready;
    } catch (error) {
      discardDraftExports(ready);
      throw error;
    }
  });
  encoder = batch.then(() => {}, () => {});
  return batch;
}

// This separate path is only called after confirmation of metadata exposure.
export async function prepareOriginalFile(source: DraftMediaSource, signal?: AbortSignal): Promise<ChatAttachment> {
  const unavailable = 'The original file isn’t available. Choose the file directly instead.';
  check(signal);
  if (!source.originalAvailable || !actions.prepareOriginalFile) throw new Error(unavailable);
  const stopWatching = watchCancel(source.id, signal);
  let raw: (ChatAttachment & { kind: 'file' }) | undefined;
  try {
    raw = await actions.prepareOriginalFile(source.id);
    check(signal);
    if (!raw || raw.kind !== 'file') throw new Error(unavailable);
    const file: ChatAttachment = { kind: 'file', name: safeFileName(raw.name), size: raw.size,
      jpeg: raw.jpeg, localFileId: raw.localFileId };
    attachmentInfo(file);
    return file;
  } catch {
    if (raw?.localFileId) void discardFile(raw.localFileId).catch(() => {});
    check(signal);
    throw new Error(unavailable);
  } finally {
    stopWatching();
  }
}
