type Stack = { index?: number; routes: readonly { name: string; params?: object; state?: Stack }[] };

// Expo Router can wrap the app stack in its own navigator. Walk only the
// active branch and dismiss just the media/profile screens. A member profile
// opened from a group or pins may not have the right conversation below it.
export function mediaReturn({ routes, index = 0 }: Stack, peer: string): { dismiss: number; mounted: boolean } {
  const child = routes[index]?.state;
  if (child) return mediaReturn(child, peer);
  let back = index;
  while (back > 0 && ['shared-media', 'chat-info', 'profile'].includes(routes[back].name)) back--;
  const from = routes[back];
  const mounted = from?.name === 'conversation' && (from.params as { peer?: string })?.peer === peer;
  return { dismiss: index - back, mounted };
}
