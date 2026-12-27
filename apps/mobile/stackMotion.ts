// One linear clock drives every photo. The old cover changes depth at the
// furthest point of its arc, then settles behind the new cover.
export const stackDuration = 460;
const peelDuration = 100;
export const stackHandoff = peelDuration / stackDuration;
const reach = 0.597;
const tilt = 11.75;
const peelPower = 1.65;

// Invert the peel so the cover tracks the finger. Beyond half a card,
// resist the drag and leave the depth change for a committed swipe.
export function stackDrag(translationX: number, width: number) {
  'worklet';
  if (width <= 0 || !translationX) return 0;
  const distance = Math.abs(translationX) / width;
  const x = distance <= 0.5 ? distance : 0.56 - 0.06 * Math.exp(-(distance - 0.5) / 0.06);
  return -Math.sign(translationX) * stackHandoff * (1 - (1 - x / reach) ** (1 / peelPower));
}

function rest(offset: number, promotedSide = 0) {
  'worklet';
  const depth = Math.abs(offset);
  const side = Math.sign(offset);
  return {
    x: side * (depth <= 1 ? 0.1 : 0.135),
    y: 0,
    scale: depth === 0 ? 1 : depth === 1 ? 0.9 : 0.82,
    rotation: side * (depth <= 1 ? 2 : 4),
    // Once the cover moves, its two neighbors overlap in the exposed area.
    // Only the photo trading places with it may sit directly underneath.
    zIndex: depth === 0 ? 4 : offset === promotedSide ? 3 : depth === 1 ? 2 : 1,
    opacity: depth <= 2 ? 1 : 0,
    // The fan exposes a thin strip of the back cards. Their reaction
    // pills should disappear with the spring, leaving only photo edges.
    reactionOpacity: depth === 0 ? 1 : 0,
  };
}

// offset = photo index minus the starting index. Positive progress advances
// one photo (left swipe). Translate by x * cover width, rotate in degrees.
export function stackPose(offset: number, progress: number) {
  'worklet';
  if (!progress) return rest(offset);
  const direction = Math.sign(progress);
  const t = Math.abs(progress);
  if (t >= 1) return rest(offset - direction);
  const after = t >= stackHandoff;
  if (offset === 0 && !after) {
    const peel = 1 - (1 - t / stackHandoff) ** peelPower;
    return {
      x: -direction * reach * peel, y: 0, scale: 1 - 0.3 * peel,
      rotation: -direction * tilt * peel, zIndex: 4, opacity: 1, reactionOpacity: 1,
    };
  }

  const to = rest(offset - direction, -direction);
  if (offset === 0) {
    // Critically damped return, measured at ~74 ms per time constant.
    // Ease the residual distance to zero before rebasing the active index.
    const u = (t - stackHandoff) / (1 - stackHandoff);
    const time = u * (stackDuration - peelDuration) / 74;
    const remaining = (1 + time) * Math.exp(-time) * (1 - u ** 10) ** 2;
    return {
      x: to.x + (-direction * reach - to.x) * remaining, y: 0,
      scale: to.scale + (0.7 - to.scale) * remaining,
      rotation: to.rotation + (-direction * tilt - to.rotation) * remaining,
      zIndex: to.zIndex, opacity: 1, reactionOpacity: remaining,
    };
  }

  // The revealed photo grows while the old cover is still on top. Ramp up
  // over the first 50 ms, then follow the measured 100 ms exponential.
  const from = rest(offset, direction);
  const ms = t * stackDuration;
  const remaining = Math.exp(-(ms < 50 ? (ms / 100) ** 2 : (ms - 25) / 100)) * (1 - t ** 10) ** 2;
  return {
    x: to.x + (from.x - to.x) * remaining, y: 0,
    scale: to.scale + (from.scale - to.scale) * remaining,
    rotation: to.rotation + (from.rotation - to.rotation) * remaining,
    zIndex: after ? to.zIndex : from.zIndex,
    opacity: to.opacity + (from.opacity - to.opacity) * remaining,
    reactionOpacity: to.reactionOpacity * (1 - remaining),
  };
}
