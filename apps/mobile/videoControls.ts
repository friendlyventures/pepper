export const videoControlsIdleMs = 3000;
export const videoSeekStep = 5;

// Player clocks report fractional seconds and can be indefinite while loading.
export function videoTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '–:––';
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  const clock = hours ? `${hours}:${pad(minutes)}` : String(minutes);
  return `${clock}:${pad(whole % 60)}`;
}
