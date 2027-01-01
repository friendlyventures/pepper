// One clock for the whole fan. Keep both durations on AppKit's 5ms grid.
export const stackDuration = 440;
export const stackHandoff = 170 / stackDuration;
const reach = 0.81;
const tilt = 6.5;

// Invert the outgoing arc so the cover follows the finger. Resist long
// drags and save the actual exchange for a committed swipe.
export function stackDrag(translationX: number, width: number) {
  'worklet';
  if (width <= 0 || !translationX) return 0;
  const distance = Math.abs(translationX) / width;
  const x = distance <= 0.5 ? distance : 0.65 - 0.15 * Math.exp(-(distance - 0.5) / 0.15);
  return -Math.sign(translationX) * stackHandoff * (2 / Math.PI) * Math.asin(x / reach);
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
  const from = rest(offset, direction);
  const to = rest(offset - direction, -direction);
  const after = t >= stackHandoff;
  const zIndex = after ? to.zIndex : from.zIndex;
  const peel = Math.sin(Math.min(1, t / stackHandoff) * Math.PI / 2);
  const u = Math.max(0, (t - stackHandoff) / (1 - stackHandoff));
  // Leave the apex at rest and brake gently into the final fan.
  const settle = u * u * (6 - 8 * u + 3 * u * u);

  if (offset === 0) {
    // At full extension the two tilted bounds clear, even for portrait
    // photos. Only then can we change z order without replacing pixels.
    return {
      x: -direction * (reach * peel - (reach - 0.1) * settle),
      y: -0.05 * (peel - settle),
      scale: 1 - 0.29 * peel + 0.19 * settle,
      rotation: -direction * (tilt * peel - (tilt - 2) * settle),
      opacity: 1, zIndex, reactionOpacity: (1 - peel) ** 2,
    };
  }

  if (offset === direction) {
    // The incoming cover grows under the finger, then glides into the
    // caption. Keep the corner treatment continuous across the handoff.
    return {
      x: direction * 0.1 * (1 - settle), y: 0,
      scale: 0.9 + 0.07 * peel + 0.03 * settle,
      rotation: direction * (2 - 1.4 * peel - 0.6 * settle),
      opacity: 1, zIndex, reactionOpacity: settle,
    };
  }

  // Gather the supporting cards behind the incoming cover while the two
  // leads part. Otherwise a third photograph flashes through the seam.
  const tuck = peel - settle;
  return {
    x: from.x * (1 - peel) + direction * 0.1 * tuck + to.x * settle,
    y: 0, scale: from.scale * (1 - peel) + 0.8 * tuck + to.scale * settle,
    rotation: from.rotation * (1 - peel) + to.rotation * settle,
    zIndex, opacity: from.opacity * (1 - peel) + to.opacity * settle,
    reactionOpacity: 0,
  };
}

// A re-grab may overlap a previous turn, even another interrupted one.
// Times are milliseconds on the caller's display clock.
export type StackTail = { origin: number; target: number; from: number; start: number; duration: number };

export function stackInterrupt(tails: readonly StackTail[], now: number, origin: number, target: number, progress: number) {
  'worklet';
  // No more than one album's worth of outstanding turns, even on key repeat.
  const active = tails.filter(tail => tail.start + tail.duration > now).slice(0, 5);
  const distance = Math.abs(target - origin - progress);
  if (distance > 0) {
    const last = active[active.length - 1];
    const start = last ? last.start + last.duration : now;
    active.push({ origin, target, from: progress, start, duration: Math.max(80, Math.min(160, 260 * distance)) });
  }
  return active;
}

// Start the next turn as its predecessor finishes, but never let two
// outstanding handoffs cross at once.
export function stackWait(tails: readonly StackTail[], now: number, progress = 0, rate = 1) {
  'worklet';
  if (!tails.length) return 0;
  const last = tails[tails.length - 1];
  // A fast flick or a long drag can reach the next depth change before
  // the previous card has tucked away. Reserve only the time we need.
  const lead = Math.max(0, stackHandoff - Math.abs(progress)) * stackDuration / rate;
  return Math.max(0, last.start + last.duration - now - lead);
}

function tailFrame(tail: StackTail, t: number) {
  'worklet';
  const step = tail.target - tail.origin;
  const phase = tail.from + (step - tail.from) * t;
  // The incoming cover's fade-in starts at zero after its depth swap.
  // Keep both photos on the old arc until the tilted edges are clear.
  const cover = stackPose(step, phase);
  const blend = cover.zIndex === 4 ? Math.min(cover.reactionOpacity, t * t * (3 - 2 * t)) : 0;
  return { phase, blend };
}

function attached(progress: number) {
  'worklet';
  const t = Math.abs(progress);
  const x = Math.max(0, 1 - t / 0.08, (t - 0.68) / 0.32);
  return x * x * (3 - 2 * x);
}

// Caption and counter follow the same interrupted clock as the photos.
export function stackAttachment(progress: number, tails: readonly StackTail[], now: number) {
  'worklet';
  let value = attached(progress);
  for (let i = tails.length - 1; i >= 0; i--) {
    const tail = tails[i];
    const t = Math.max(0, (now - tail.start) / tail.duration);
    if (t >= 1) continue;
    const { phase, blend } = tailFrame(tail, t);
    const old = attached(phase);
    value = old + (value - old) * blend;
  }
  return value;
}

export function interruptedPose(slot: number, origin: number, progress: number, tails: readonly StackTail[], now: number) {
  'worklet';
  let pose = stackPose(slot - origin, progress);
  for (let i = tails.length - 1; i >= 0; i--) {
    const tail = tails[i];
    const t = Math.max(0, (now - tail.start) / tail.duration);
    if (t >= 1) continue;
    const { phase, blend } = tailFrame(tail, t);
    const old = stackPose(slot - tail.origin, phase);
    if (!blend) {
      pose = old;
      continue;
    }
    pose = {
      x: old.x + (pose.x - old.x) * blend,
      y: old.y + (pose.y - old.y) * blend,
      scale: old.scale + (pose.scale - old.scale) * blend,
      rotation: old.rotation + (pose.rotation - old.rotation) * blend,
      opacity: old.opacity + (pose.opacity - old.opacity) * blend,
      reactionOpacity: old.reactionOpacity + (pose.reactionOpacity - old.reactionOpacity) * blend,
      zIndex: pose.zIndex,
    };
  }
  return pose;
}
