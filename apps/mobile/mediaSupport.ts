import { extendedMediaUnavailable, type MediaInfo } from './model';

export type MediaFeatures = { motion?: true; hdr?: true };

// Legacy readers always request the base asset. Opt in only for a specific
// photo or video whose metadata identifies its second, typed resource.
export function pairedRequest(image?: MediaInfo): { paired?: true } {
  if (!image) return {};
  const second = image.kind === undefined && image.hdrSize === undefined ? image.motionSize
    : image.kind === 'video' && image.motionSize === undefined ? image.hdrSize : undefined;
  return second && Number.isSafeInteger(second) && second > 0 && image.size && second < image.size ? { paired: true } : {};
}

export function mediaFeatures(images: readonly MediaInfo[]): MediaFeatures {
  return {
    motion: images.some(image => image.motionSize !== undefined) || undefined,
    hdr: images.some(image => image.hdrSize !== undefined) || undefined,
  };
}

export function mediaUnavailable(features: MediaFeatures) {
  if (!features.motion && !features.hdr) return extendedMediaUnavailable;
  const format = features.motion && features.hdr ? 'these photos and videos' : features.motion ? 'motion photos' : 'HDR video';
  return `Couldn’t confirm support for ${format}. A node may be offline or need an update.`;
}
