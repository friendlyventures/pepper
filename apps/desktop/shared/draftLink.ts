import { loadingLinkAspect } from '../../mobile/links/linkCard';
import type { ComposerCard } from '../../mobile/links/composerPreview';
import { isMapLink } from '../../mobile/links/mapsPreview';

export { pendingArtDelay } from '../../mobile/links/linkCard';

// Reserve space for the editor and recent messages. Use a thumbnail in a short
// window or when the reply strip is already using part of the composer.
export function draftLink(card: ComposerCard, paneHeight: number, fieldWidth: number, reply: boolean) {
  const { page, host, loading } = card;
  const title = page?.title ?? '';
  const address = page && isMapLink(card.href) ? page.description : undefined;
  const image = page?.image ? 'data:image/jpeg;base64,' + page.image.jpeg : undefined;
  const compact = (loading || !!image) && (reply || paneHeight < 430 || fieldWidth < 225);
  const width = Math.min(Math.max(0, fieldWidth - 16), 308);
  // Reserve the same artwork footprint while loading and decoding. Bound
  // its height independently of the width in short desktop windows.
  const artHeight = Math.min(Math.round(width / loadingLinkAspect), Math.max(0, Math.floor(paneHeight * 0.38 - 60)));
  return {
    title, image, address, host, loading, compact,
    width,
    artwork: (loading || image) && !compact ? artHeight : 0,
    label: loading ? 'Loading preview for ' + host : [title, address, host].filter(Boolean).join(', '),
  };
}
