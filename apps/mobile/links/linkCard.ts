import type { messageContent } from './preview';

export const loadingLinkWidth = 264;
export const loadingLinkAspect = 1.9;
export const pendingArtDelay = 170;

// Reserve the final image frame before decoding. A tall product photo gets
// a narrower card, with room for its title even at extreme aspect ratios.
export function linkCard({ card, text }: ReturnType<typeof messageContent>) {
  if (!card) return null;
  const { link, page } = card;
  // Place previews travel as ordinary title/description pairs for older clients.
  // Only split a recognizable rating suffix. Names can contain middle dots.
  const rating = card.map && page.title.match(/^(.+?) · ([0-5](?:[.,]\d)?★.*)$/u);
  const place = card.map ? {
    name: rating ? rating[1] : page.title,
    details: rating ? rating[2] : undefined,
    address: page.description,
  } : undefined;
  const image = place ? undefined : page.image;
  // A card can replace a bare URL, but the author's label is message content.
  const standalone = !link.destination && text.trim() === link.text;
  const aspectRatio = image ? Math.max(standalone ? 0.6 : 1, Math.min(2.4, image.width / image.height)) : 1;
  return {
    link,
    page,
    place,
    label: place ? [place.name, place.address, place.details, link.host].filter(Boolean).join(', ') : link.host + ' · ' + page.title,
    standalone,
    width: Math.round(loadingLinkWidth * Math.min(1, aspectRatio)),
    artwork: image && { uri: 'data:image/jpeg;base64,' + image.jpeg, aspectRatio },
  };
}
