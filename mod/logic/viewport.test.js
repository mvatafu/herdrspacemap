import { test } from "node:test";
import assert from "node:assert/strict";
import { VP0, zoomAt, panBy, toScreen, composerKey, nextLayout, MIN_Z, MAX_Z } from "./viewport.js";

test("zoomAt keeps the point under the pointer still", () => {
  const vp = zoomAt({ ...VP0, x: 10, y: -20 }, 2, 100, 50);
  const world = { x: (100 - 10) / 1, y: (50 + 20) / 1 };
  const s = toScreen(vp, world.x, world.y);
  assert.deepEqual([Math.round(s.x), Math.round(s.y)], [100, 50]);
  assert.equal(vp.z, 2);
});
test("zoom is clamped", () => {
  assert.equal(zoomAt(VP0, 100, 0, 0).z, MAX_Z);
  assert.equal(zoomAt(VP0, 0.001, 0, 0).z, MIN_Z);
});
test("panBy moves the offset; toScreen applies zoom then offset", () => {
  const vp = panBy({ ...VP0, z: 2 }, 5, -3);
  assert.deepEqual(toScreen(vp, 10, 10), { x: 25, y: 17 });
});
test("composer keys: Enter sends, Option/Shift+Enter add a line", () => {
  assert.equal(composerKey("enter"), "send");
  assert.equal(composerKey("alt-enter"), "newline");
  assert.equal(composerKey("shift-enter"), "newline");
  assert.equal(composerKey("cmd-enter"), null);
  assert.equal(composerKey("a"), null);
});
test("layout toggles between side by side and stacked", () => {
  assert.equal(nextLayout("side"), "stacked");
  assert.equal(nextLayout("stacked"), "side");
  assert.equal(nextLayout(undefined), "stacked");
});
