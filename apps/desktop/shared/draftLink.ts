import type { ComposerCard } from '../../mobile/links/composerPreview';
import { isMapLink } from '../../mobile/links/mapsPreview';

// Reserve space for the editor and recent messages. Use a thumbnail in a short
// window or when the reply strip is already using part of the composer.
export function draftLink(card: ComposerCard, paneHeight: number, fieldWidth: number, reply: boolean) {
  const { page, host, loading } = card;
  const title = page?.title ?? '';
  const address = page && isMapLink(card.href) ? page.description : undefined;
  const image = page?.image ? 'data:image/jpeg;base64,' + page.image.jpeg : undefined;
  const compact = !!image && (reply || paneHeight < 430 || fieldWidth < 225);
  const ratio = page?.image ? Math.min(2.1, Math.max(1.9, page.image.width / page.image.height)) : 1.9;
  const width = Math.min(Math.max(0, fieldWidth - 16), 308, Math.floor((paneHeight * 0.38 - 60) * ratio));
  return {
    title, image, address, host, loading, compact,
    width: loading ? 156 : image && !compact ? width : 308,
    artwork: image && !compact ? Math.round(width / ratio) : 0,
    label: loading ? 'Loading preview for ' + host : [title, address, host].filter(Boolean).join(', '),
  };
}
