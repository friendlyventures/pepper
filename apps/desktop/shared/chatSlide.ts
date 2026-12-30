// A finite initial slope lets the first frame move just a few points even
// when mounting a transcript takes a full display interval.
// Give the portrait time to settle into the center of the profile.
// The name starts beside the portrait. Move it below the growing circle
// early, then let it settle into the centered heading.
export const profileClearance = 30;
export const profileDuration = 320;
export const profileCurve = [0.22, 0.72, 0.18, 1] as const;
export const chatSlideDuration = 240;
export const chatSlideCurve = [0.25, 0.1, 0.25, 1] as const;
