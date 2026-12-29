import { canPreloadMedia, type galleryWindow } from '../../mobile/mediaGallery';
import { deferredVideo } from '../../mobile/receivedVideo';
import type { Message, NodePath } from '../../mobile/model';

type Page = { item: Message; mode: 'selected' | 'preload' | 'cached' | 'retain' };

// Keep at most one page in either direction. An on-demand video may stay
// after viewing, but only the selected page may start or continue its transfer.
export function galleryPages({ current, previous, next }: ReturnType<typeof galleryWindow>, path?: NodePath): Page[] {
  if (!current) return [];
  const pages: Page[] = [{ item: current, mode: 'selected' }];
  for (const item of [previous, next]) {
    if (!item?.image || item.notificationPreview) continue;
    if (deferredVideo(item)) {
      if (item.image.size <= 64 * 1024 ** 2) pages.push({ item, mode: 'retain' });
    } else if (canPreloadMedia(item, path)) {
      pages.push({ item, mode: 'preload' });
    } else {
      pages.push({ item, mode: 'cached' });
    }
  }
  return pages;
}
