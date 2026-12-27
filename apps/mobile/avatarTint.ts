// The notification extensions use this same first byte and swatch order.
// Keep a person's initials the same color in chats, pins and reactions.
const swatches = ['avatarBlue', 'avatarPeach', 'avatarViolet', 'avatarSky'] as const;

export function avatarSwatch(id: string) {
  return swatches[parseInt(id.slice(0, 2), 16) % swatches.length] ?? 'avatarBlue';
}
