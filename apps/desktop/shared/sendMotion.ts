import { photoFlight } from '../../mobile/photoGeometry';

export const linkFlightDuration = 290;

export { photoFlightDuration } from '../../mobile/photoGeometry';

// Use elapsed time, since the different send curves reach the same
// position at very different points in the animation.
export const sendDateFadeStart = 0.6;

export function sendDateOpacity(elapsed: number, duration: number) {
  const t = Math.max(0, Math.min(1, (elapsed / duration - sendDateFadeStart) / (1 - sendDateFadeStart)));
  return t * t * (3 - 2 * t);
}

// Both desktop renderers interpolate between the same samples, including
// the composer's exact thumbnail and the transcript's settled bounds.
export function photoFlightFrames(widthDelta: number, heightDelta: number) {
  return Array.from({ length: 11 }, (_, i) => {
    const p = i / 10;
    return { p, ...photoFlight(p, widthDelta, heightDelta) };
  });
}
