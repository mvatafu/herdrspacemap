// The map's view: zoom `z` and offset (x, y) in pixels. A world point p shows at p * z + offset.
export const MIN_Z = 0.4;
export const MAX_Z = 2.5;
export const VP0 = Object.freeze({ z: 1, x: 0, y: 0 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const toScreen = (vp, x, y) => ({ x: x * vp.z + vp.x, y: y * vp.z + vp.y });

// Zoom by `factor` around the screen point (px, py), which stays where it is.
export function zoomAt(vp, factor, px, py) {
  const z = clamp(vp.z * factor, MIN_Z, MAX_Z);
  const wx = (px - vp.x) / vp.z, wy = (py - vp.y) / vp.z;
  return { z, x: px - wx * z, y: py - wy * z };
}

export const panBy = (vp, dx, dy) => ({ ...vp, x: vp.x + dx, y: vp.y + dy });

// A composer keystroke: Enter sends; Option+Enter (or Shift+Enter) starts a new line.
export function composerKey(keystroke) {
  if (keystroke === "enter") return "send";
  if (keystroke === "alt-enter" || keystroke === "shift-enter") return "newline";
  return null;
}

// Map and chat side by side, or the map stacked above the chat.
export const nextLayout = (mode) => (mode === "stacked" ? "side" : "stacked");
