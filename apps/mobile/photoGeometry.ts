import type { Message } from './model';

type Dimensions = NonNullable<Message['image']>;

export const photoBadgeWidth = 48;
export const photoFlightDuration = 335;

// Delay expansion slightly behind translation. The photo's top moves by the
// arc alone. Its lower edge and caption travel together by the full lift.
export function photoFlight(progress: number, widthDelta: number, heightDelta: number) {
  'worklet';
  const p = Math.max(0, Math.min(1, progress));
  const lead = Math.min(0.65, 64 / Math.max(1, Math.abs(heightDelta)));
  const lag = lead * p * (1 - p);
  const arc = p === 1 ? 0 : Math.sin(Math.PI * p) * 3;
  return { grow: p - lag, inset: widthDelta * lag * 0.65, arc, lift: arc + heightDelta * lag };
}

// Reserve the final bubble bounds before the first byte arrives. The send
// animation uses the same geometry, including the cap for tall portraits.
export function photoSize(image: Dimensions, width: number, fillWidth = false) {
  // Captions and quotes share the photo's width. Fit regular portraits at
  // their own aspect ratio, cropping only unusually tall images in the feed.
  const maxHeight = fillWidth ? Math.max(300, 1.5 * width) : 300;
  const scale = Math.min(width / image.width, maxHeight / image.height);
  // A very narrow panorama still needs a tappable frame.
  return {
    width: fillWidth ? width : Math.min(width, Math.max(44, Math.round(image.width * scale))),
    height: Math.max(44, Math.round(image.height * scale)),
  };
}

// A screenshot can carry a thin white matte where its original rounded
// corners were flattened to JPEG. Only mask joins inside the bubble.
export const photoJoinRadius = 4;
