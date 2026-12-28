import { discardFile } from '../../mobile/largeFiles';
import {
  applyMediaQuality, mediaBatchSize, mediaQualityChoices,
  mediaQualityDetail, mediaQualityFor, mediaQualityLabel, mediaQualityScope, mediaResolutionLabel, supportsMediaQuality, videoExportLimit,
  type MediaQuality, type MediaQualityDefaults, type MediaQualityItem, type MediaQualitySource,
} from '../../mobile/mediaQuality';
import type { ChatAttachment, ChatImage, ChatsProps } from '../../mobile/model';
import { draftPreviews, type Draft } from './composer';

export const desktopQualityLayout = {
  width: 336, radius: 22, padding: 14, button: 32, row: 56, selector: 20,
  splitWidth: 720, gap: 18, scopeHeight: 42, ordinal: 20,
};

export type DesktopMediaSource = MediaQualitySource & {
  prepare(quality: MediaQuality, signal: AbortSignal, extended: boolean, includeHDR: boolean, videoLimit: number): Promise<ChatImage>;
  release?(): void;
  original?(signal: AbortSignal): Promise<ChatAttachment>;
  discardOriginal?(file: ChatAttachment): void;
};
export type DesktopMediaItem = MediaQualityItem & {
  index: number;
  choices: MediaQuality[];
  originalAvailable: boolean;
};

// Keep handles, object URLs and encoder callbacks out of serializable images.
// An attachment keeps its identity across moves and edits. Selecting the
// same file twice still produces two independent attachments.
const sources = new WeakMap<ChatImage, { id: string; source: DesktopMediaSource; quality: MediaQuality }>();
let nextId = 0;

export function stageDesktopMedia(preview: ChatImage, source: DesktopMediaSource, defaults?: Partial<MediaQualityDefaults>) {
  const image = { ...preview };
  draftPreviews.add(image);
  sources.set(image, { id: String(++nextId), source, quality: mediaQualityFor(source, defaults) });
  return image;
}

export function discardDesktopMedia(images?: readonly ChatImage[], keep?: readonly ChatImage[]) {
  for (const image of images ?? []) {
    if (keep?.includes(image)) continue;
    const entry = sources.get(image);
    if (entry) {
      sources.delete(image);
      entry.source.release?.();
    }
  }
}

export function desktopMediaItems(images: readonly ChatImage[] = [], allowFile = false) {
  const items: DesktopMediaItem[] = [];
  images.forEach((image, index) => {
    const entry = sources.get(image);
    if (!entry) return;
    const { source, id, quality } = entry;
    const { width, height, kind, durationMs, sourceVideoBitrate, hasAlpha, hdr } = source;
    items.push({
      id, index, quality, width, height, kind, durationMs, sourceVideoBitrate, hasAlpha, hdr,
      originalAvailable: allowFile && images.length === 1 && !!source.original && source.originalAvailable !== false,
      qualities: source.qualities, choices: mediaQualityChoices(source, quality),
    });
  });
  return items;
}

function qualityRows(selected: readonly DesktopMediaItem[], choices: readonly MediaQuality[]) {
  if (!selected.length) return [];
  const photo = selected.some(item => item.kind !== 'video');
  const video = selected.some(item => item.kind === 'video');
  return choices.map(quality => ({
    quality,
    label: mediaQualityLabel(quality),
    detail: selected.length === 1 ? mediaResolutionLabel(selected[0], quality) : [
      photo && mediaQualityDetail('photo', quality), video && mediaQualityDetail('video', quality),
    ].filter(Boolean).join(' · '),
    size: mediaBatchSize(applyMediaQuality(selected, quality)),
  }));
}

export function desktopQualityEditor(
  items: readonly DesktopMediaItem[], images: readonly ChatImage[], id: string, all: boolean, selected?: MediaQuality,
) {
  const scope = mediaQualityScope(items, id, all, selected);
  const current = scope.items.every(item => sources.get(images[item.index])?.id === item.id);
  return { ...scope, canConfirm: current && scope.canConfirm, rows: qualityRows(scope.items, scope.choices) };
}

export function desktopQualitySummary(images: readonly ChatImage[] | undefined, allowFile: boolean) {
  const items = desktopMediaItems(images, allowFile);
  return { items, available: items.every(item => supportsMediaQuality(item, item.quality)) };
}

export function selectDesktopQuality(draft: Draft, quality: MediaQuality, id?: string) {
  const selected = (draft.images ?? []).flatMap(image => {
    const entry = sources.get(image);
    return entry && (id === undefined || entry.id === id) ? [entry] : [];
  });
  if (!selected.length || !selected.every(({ source }) => supportsMediaQuality(source, quality))) return;
  for (const entry of selected) entry.quality = quality;
  return { ...draft, images: draft.images?.slice() };
}

function discardOutput(file: { localFileId?: string }) {
  if (file.localFileId) void discardFile(file.localFileId).catch(() => {});
}

// Prepare in display order, one encoder at a time. The mailbox owns disk
// handles only once it commits the entire batch. Everything before that
// point must be reversible, even while the home node is unreachable.
export async function prepareDesktopMedia(draft: Draft,
  capabilities: Pick<ChatsProps, 'canSendExtendedMedia' | 'canSendHdrVideo' | 'canSendLargeVideo'>,
  signal: AbortSignal, current: () => boolean): Promise<Draft | undefined> {
  const images: ChatImage[] = [];
  const staged: ChatImage[] = [];
  const discardExport = () => staged.splice(0).forEach(discardOutput);
  const extended = !!capabilities.canSendExtendedMedia;
  let ready = false;
  try {
    for (const preview of draft.images ?? []) {
      if (signal.aborted || !current()) return;
      const entry = sources.get(preview);
      if (!entry) {
        if (draftPreviews.has(preview)) throw new Error('Attach this item again to send it.');
        images.push(preview);
        continue;
      }
      const { source, quality } = entry;
      if (!supportsMediaQuality(source, quality)) throw new Error('Choose another quality for this item.');
      const includeHDR = extended && capabilities.canSendHdrVideo === true &&
        source.kind === 'video' && source.hdr === true && quality === 'high';
      const image = await source.prepare(quality, signal, extended, includeHDR, videoExportLimit(capabilities));
      staged.push(image);
      if (image.motionSize !== undefined || (image.hdrSize !== undefined && (!includeHDR || image.kind !== 'video'))) {
        throw new Error('Couldn’t prepare this attachment. Choose it again.');
      }
      images.push(image);
    }
    if (signal.aborted || !current()) return;
    ready = true;
    return { ...draft, images, discardExport };
  } finally {
    if (!ready) discardExport();
  }
}

// The UI requests this only after confirming possible location/metadata
// disclosure. Originals replace a single thumbnail and use the file path.
export async function originalDesktopMedia(draft: Draft, id: string, signal: AbortSignal, current: () => boolean) {
  if (draft.images?.length !== 1 || draft.botPhotoRevision) return;
  const entry = sources.get(draft.images[0]);
  if (!entry || entry.id !== id || entry.source.originalAvailable === false || !entry.source.original) return;
  const file = await entry.source.original(signal);
  if (signal.aborted || !current()) {
    if (entry.source.discardOriginal) entry.source.discardOriginal(file);
    else discardOutput(file);
    return;
  }
  return { ...draft, images: undefined, attachment: file };
}
