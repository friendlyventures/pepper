// Account preferences apply at pick time. Draft overrides and source details
// belong to the editor and must never be spread onto a wire image.
export const mediaQualities = ['dataSaver', 'standard', 'high'] as const;
export type MediaQuality = typeof mediaQualities[number];
export type MediaQualityDefaults = { photoQuality: MediaQuality; videoQuality: MediaQuality };
export const defaultMediaQuality: MediaQualityDefaults = { photoQuality: 'standard', videoQuality: 'standard' };
export const mediaQualityLabels = { dataSaver: 'Data saver', standard: 'Standard', high: 'High' };

export function isMediaQuality(value: unknown): value is MediaQuality {
  return mediaQualities.some(q => q === value);
}

export function normalizeMediaQuality(value: unknown): MediaQuality {
  return isMediaQuality(value) ? value : 'standard';
}

export function mediaQualityLabel(quality: MediaQuality | 'mixed') {
  return quality === 'mixed' ? 'Mixed' : mediaQualityLabels[quality];
}

export type MediaQualitySource = {
  kind?: 'photo' | 'video';
  width: number;
  height: number;
  durationMs?: number;
  sourceVideoBitrate?: number;
  qualities?: readonly MediaQuality[];
  hasAlpha?: boolean;
  hdr?: boolean;
  motionAvailable?: boolean;
  originalAvailable?: boolean;
};

export type MediaQualityItem = MediaQualitySource & {
  id: string;
  quality: MediaQuality;
  includeMotion?: boolean;
  bytes?: number;
  motionBytes?: number;
  hdrBytes?: number;
};

export function mediaQualityFor(source: Partial<MediaQualitySource>, defaults: Partial<MediaQualityDefaults> = {}) {
  return normalizeMediaQuality(source.kind === 'video' ? defaults.videoQuality : defaults.photoQuality);
}

const targets = {
  dataSaver: { photo: 960, jpeg: 0.76, bytesPerPixel: 0.16, long: 854, short: 480, bitrate: 1_200_000 },
  standard: { photo: 1600, jpeg: 0.84, bytesPerPixel: 0.23, long: 1280, short: 720, bitrate: 3_000_000 },
  high: { photo: 2560, jpeg: 0.92, bytesPerPixel: 0.36, long: 1920, short: 1080, bitrate: 6_000_000 },
};

export function mediaQualityDetail(kind: 'photo' | 'video', quality: MediaQuality) {
  const target = targets[quality];
  return kind === 'video' ? 'Up to ' + target.short + 'p' : 'Up to ' + target.photo.toLocaleString('en-US') + ' px';
}

function positiveInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

// Source dimensions are display-oriented. Fit both axes for portrait, square
// and ultrawide video, with even dimensions for 4:2:0. Never round up past
// the source. Missing dimensions must not turn into an invented size.
export function planMediaExport(source: MediaQualitySource, quality: MediaQuality) {
  const preset = targets[quality];
  const video = source.kind === 'video';
  const maxLongEdge = video ? preset.long : preset.photo;
  const maxShortEdge = video ? preset.short : undefined;
  const long = Math.max(source.width, source.height);
  const short = Math.min(source.width, source.height);
  const scale = positiveInteger(long) && positiveInteger(short)
    ? Math.min(1, maxLongEdge / long, (maxShortEdge ?? maxLongEdge) / short) : 0;
  const fit = (n: number) => {
    if (!scale) return 0;
    if (!video) return Math.max(1, Math.round(n * scale));
    return Math.min(Math.floor(n / 2), Math.max(1, Math.round(n * scale / 2))) * 2;
  };
  const width = fit(source.width);
  const height = fit(source.height);
  const videoBitrate = positiveInteger(source.sourceVideoBitrate)
    ? Math.min(source.sourceVideoBitrate, preset.bitrate) : preset.bitrate;
  const audioBitrate = 128_000;

  // Use output pixels for stills and duration × target rate for video.
  // Content and containers vary. Never use this estimate to admit a send.
  let estimatedBytes: number | undefined;
  if (width && height) {
    if (!video) {
      estimatedBytes = Math.ceil(width * height * (source.hasAlpha ? 1 : preset.bytesPerPixel));
    } else if (source.durationMs && source.durationMs > 0 && Number.isFinite(source.durationMs)) {
      estimatedBytes = Math.ceil(source.durationMs * (videoBitrate + audioBitrate) / 8000);
    }
  }
  return { width, height, quality, estimatedBytes, maxLongEdge, maxShortEdge,
    jpegQuality: preset.jpeg, videoBitrate, audioBitrate };
}

export function mediaResolutionLabel(source: MediaQualitySource, quality: MediaQuality) {
  const { width, height } = planMediaExport(source, quality);
  return width && height ? width + ' × ' + height : '';
}

export function supportsMediaQuality(source: MediaQualitySource, quality: MediaQuality) {
  return isMediaQuality(quality) && (!source.qualities || source.qualities.includes(quality));
}

// PNG ignores JPEG compression. For lossy exports identical dimensions
// alone don't imply identical quality. Retain the checked row on a tie.
function exportKey(source: MediaQualitySource, quality: MediaQuality) {
  const plan = planMediaExport(source, quality);
  if (!plan.width || !plan.height) return quality;
  const rate = source.kind === 'video' ? plan.videoBitrate : source.hasAlpha ? 0 : plan.jpegQuality;
  return [plan.width, plan.height, rate, source.hdr && quality === 'high'].join('/');
}

function choicesFor(sources: readonly MediaQualitySource[], selected: MediaQuality | 'mixed') {
  const choices = new Map<string, MediaQuality>();
  if (!sources.length) return [];
  for (const quality of mediaQualities) {
    // Intersect supported tiers *before* collapsing equivalent exports.
    // Two items may each hide the one common tier when considered alone.
    if (!sources.every(source => supportsMediaQuality(source, quality))) continue;
    const key = sources.map(source => exportKey(source, quality)).join('|');
    if (quality === selected || !choices.has(key)) choices.set(key, quality);
  }
  return [...choices.values()];
}

export function mediaQualityChoices(source: MediaQualitySource, selected: MediaQuality = 'standard') {
  return choicesFor([source], selected);
}

export function batchMediaQualityChoices(items: readonly MediaQualityItem[]) {
  return choicesFor(items, batchMediaQuality(items));
}

// Keep the editor anchored to the tapped attachment even when applying to all.
// A stale selection must never turn into an edit of the remaining attachments.
export function mediaQualityScope<T extends MediaQualityItem>(
  items: readonly T[], id: string, all: boolean, selected?: MediaQuality,
) {
  const item = items.find(candidate => candidate.id === id);
  const batch = item && items.length > 1 ? choicesFor(items, selected ?? item.quality) : [];
  const canApplyAll = batch.length > 0;
  const useBatch = all && canApplyAll;
  const scoped = useBatch ? [...items] : item ? [item] : [];
  const choices = useBatch ? batch : item ? mediaQualityChoices(item, selected ?? item.quality) : [];
  return {
    items: scoped, choices, canApplyAll, all: useBatch, count: items.length,
    canConfirm: !!selected && choices.includes(selected) && (!all || canApplyAll),
  };
}

export function batchMediaQuality(items: readonly MediaQualityItem[]): MediaQuality | 'mixed' {
  const first = items[0]?.quality ?? 'standard';
  return items.some(item => item.quality !== first) ? 'mixed' : first;
}

// An unconfirmed choice is a new array. Cancel can keep the old draft.
// Compare stable IDs, not positions or source handles shared by duplicates.
export function applyMediaQuality<T extends MediaQualityItem>(items: readonly T[], quality: MediaQuality, id?: string): T[] {
  if (items.some(item => (id === undefined || item.id === id) && !supportsMediaQuality(item, quality))) {
    return [...items];
  }
  return items.map(item => {
    if ((id !== undefined && item.id !== id) || item.quality === quality) return item;
    const next = { ...item, quality };
    delete next.bytes;
    delete next.hdrBytes;
    return next;
  });
}

export function mediaBytesLabel(bytes: number, estimated = false) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return '';
  const size = bytes < 1024 ? bytes + ' B'
    : bytes < 1024 ** 2 ? Math.ceil(bytes / 1024) + ' KB'
    : bytes < 1024 ** 3 ? (bytes / 1024 ** 2).toFixed(1) + ' MB'
    : (bytes / 1024 ** 3).toFixed(1) + ' GB';
  return estimated ? '≈' + size : size;
}

export function mediaBatchSize(items: readonly MediaQualityItem[]) {
  if (!items.length) return '';
  let total = 0;
  let estimated = false;
  for (const item of items) {
    if (!supportsMediaQuality(item, item.quality)) return '';
    const bytes = item.bytes ?? planMediaExport(item, item.quality).estimatedBytes;
    if (!positiveInteger(bytes)) return '';
    estimated ||= item.bytes === undefined;
    total += bytes;
    if (item.includeMotion) {
      if (!positiveInteger(item.motionBytes)) return '';
      total += item.motionBytes;
    }
    if (item.hdrBytes !== undefined) {
      if (!positiveInteger(item.hdrBytes)) return '';
      total += item.hdrBytes;
    }
  }
  return mediaBytesLabel(total, estimated);
}

const MiB = 1024 ** 2;
export const inlineMediaLimits = {
  photo: { maxLongEdge: 1600, maxBytes: 384 * 1024 },
  video: { maxLongEdge: 1920, maxBytes: 4 * MiB },
} as const;
export const maxPairedVideoBytes = 64 * MiB;
export const mediaExportLimits = {
  photo: { maxLongEdge: 2560, maxBytes: 8 * MiB },
  video: { maxLongEdge: 1920, maxBytes: 4096 * MiB },
} as const;

type VideoRoute = { canSendExtendedMedia?: boolean; canSendLargeVideo?: boolean; bot?: boolean };

export function videoExportLimit(route: VideoRoute) {
  if (!route.canSendExtendedMedia || route.bot) return inlineMediaLimits.video.maxBytes;
  return route.canSendLargeVideo ? mediaExportLimits.video.maxBytes : maxPairedVideoBytes;
}

// The measured output and the paired node's last advertised limits decide
// whether this export can enter the outbox, including while offline.
export function mediaRouteFor(
  output: Pick<MediaQualitySource, 'kind' | 'width' | 'height'> & { bytes: number },
  route: VideoRoute = {},
): 'inline' | 'extended' | 'chunked' | 'unavailable' {
  const { kind = 'photo', width, height, bytes } = output;
  if ((kind !== 'photo' && kind !== 'video') || (route.bot && kind === 'video') ||
      !positiveInteger(width) || !positiveInteger(height) || !positiveInteger(bytes)) return 'unavailable';
  const fits = (limit: { maxLongEdge: number; maxBytes: number }) =>
    Math.max(width, height) <= limit.maxLongEdge && bytes <= limit.maxBytes;
  if (kind === 'video' && bytes > videoExportLimit(route)) return 'unavailable';
  if (fits(inlineMediaLimits[kind])) return 'inline';
  if (!route.canSendExtendedMedia || route.bot || !fits(mediaExportLimits[kind])) return 'unavailable';
  return bytes > 4 * MiB ? 'chunked' : 'extended';
}
