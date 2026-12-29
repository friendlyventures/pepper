// A finite initial slope lets the first frame move just a few points even
// when mounting a transcript takes a full display interval.
export const chatSlideDuration = 240;
export const chatSlideCurve = [0.25, 0.1, 0.25, 1] as const;
