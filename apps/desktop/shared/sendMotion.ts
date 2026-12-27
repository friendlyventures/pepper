// Use elapsed time, since the different send curves reach the same
// position at very different points in the animation.
export const sendDateFadeStart = 0.6;

export function sendDateOpacity(elapsed: number, duration: number) {
  const t = Math.max(0, Math.min(1, (elapsed / duration - sendDateFadeStart) / (1 - sendDateFadeStart)));
  return t * t * (3 - 2 * t);
}
