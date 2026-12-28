import { photoReplyLabel } from '../../mobile/albums';
import { galleryKey, isReplyablePhoto } from '../../mobile/mediaGallery';
import type { Message } from '../../mobile/model';
import { photoBadgeWidth } from '../../mobile/photoGeometry';

export const photoQuoteSize = 36;
export const photoBadge = { width: photoBadgeWidth, height: 30, emoji: 18, count: 14 } as const;

// The quoted message, not the album cover or its shared caption, owns this photo.
export function photoQuote(item?: Message) {
  if (!item || !isReplyablePhoto(item)) return;
  return { key: galleryKey(item), label: photoReplyLabel(item) };
}

// Re-resolve in the current chat on activation. A stale viewer selection must
// never fall through to a sibling when a photo disappears or a new one arrives.
export function photoReplyTarget(items: readonly Message[], key: string) {
  const photo = items.find(item => galleryKey(item) === key);
  return isReplyablePhoto(photo) ? photo : undefined;
}
