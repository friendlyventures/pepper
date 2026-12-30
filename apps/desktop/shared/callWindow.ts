// Keep a portrait camera beside the conversation and give a wide share
// enough space to read. OS window managers may constrain the initial size.
export function callWindowSize(width = 0, height = 0) {
  const aspect = width > 0 && height > 0 ? Math.max(0.55, Math.min(2, width / height)) : 16 / 9;
  const content = Math.min(640, Math.round(960 / aspect));
  return { width: Math.min(960, Math.max(360, Math.round(content * aspect))), height: content + 48, minWidth: 360, minHeight: 240 };
}

// During a camera/screen handoff keep the window, never the old picture.
export const callWindowGrace = 2000;
