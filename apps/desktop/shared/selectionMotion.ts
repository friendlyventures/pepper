export const selectionEnterMs = 220;
export const selectionExitMs = 180;
export const checkGutter = 30;
export const checkDiameter = 20;

export function selectionEase(t: number) {
  return 1 - (1 - t) ** 3;
}
