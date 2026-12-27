import type { messageContent } from './preview';

// Reserve the final image frame before decoding. A tall product photo gets
// a narrower card, with room for its title even at extreme aspect ratios.
export function linkCard({ card, text }: ReturnType<typeof messageContent>) {
  if (!card) return null;
  const { link, page } = card;
  const { image } = page;
  // A card can replace a bare URL, but the author's label is message content.
  const standalone = !link.destination && text.trim() === link.text;
  const aspectRatio = image ? Math.max(standalone ? 0.6 : 1, Math.min(2.4, image.width / image.height)) : 1;
  return {
    link,
    page,
    standalone,
    width: Math.round(264 * Math.min(1, aspectRatio)),
    artwork: image && { uri: 'data:image/jpeg;base64,' + image.jpeg, aspectRatio },
  };
}
