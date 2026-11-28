import { test } from "node:test";
import assert from "node:assert/strict";
import { noteActivity, dropActivity, activityBadges, activityLive, WINDOW_MS, FADE_MS } from "./activity.js";

const T = 1_000_000;
const kinds = (b) => b.map((x) => x.kind);

test("run then ok of one id counts once and stays for the window", () => {
  const act = {};
  noteActivity(act, { agent: "a", kind: "files", id: "1", status: "run" }, T);
  assert.deepEqual(activityBadges(act, "a", T + 60_000).map((b) => [b.kind, b.running, b.count]), [["files", true, 1]]);
  noteActivity(act, { agent: "a", kind: "files", id: "1", status: "ok" }, T + 100);
  const b = activityBadges(act, "a", T + 100 + WINDOW_MS - 1);
  assert.deepEqual(b.map((x) => [x.kind, x.running, x.count, x.fading]), [["files", false, 1, false]]);
  assert.equal(activityBadges(act, "a", T + 100 + WINDOW_MS + 300)[0].fading, true);
  assert.deepEqual(activityBadges(act, "a", T + 100 + WINDOW_MS + FADE_MS + 1), []);
});

test("badges come in mcp, files, shell order; other kinds are ignored", () => {
  const act = {};
  for (const [kind, id] of [["shell", "s"], ["other", "o"], ["mcp", "m"], ["files", "f"]])
    noteActivity(act, { agent: "a", kind, id, status: "ok" }, T);
  assert.deepEqual(kinds(activityBadges(act, "a", T)), ["mcp", "files", "shell"]);
});

test("count is distinct ids inside the window", () => {
  const act = {};
  noteActivity(act, { agent: "a", kind: "mcp", id: "1", status: "ok" }, T);
  noteActivity(act, { agent: "a", kind: "mcp", id: "2", status: "run" }, T + 1000);
  assert.equal(activityBadges(act, "a", T + 1000)[0].count, 2);
  assert.equal(activityBadges(act, "a", T + WINDOW_MS + 500)[0].count, 1); // id 1 left the window, 2 still runs
});

test("shell failure marks the badge and keeps the last id", () => {
  const act = {};
  noteActivity(act, { agent: "a", kind: "shell", id: "x", status: "run" }, T);
  noteActivity(act, { agent: "a", kind: "shell", id: "x", status: "err" }, T + 10);
  const [b] = activityBadges(act, "a", T + 20);
  assert.equal(b.failed, true);
  assert.equal(b.lastId, "x");
  noteActivity(act, { agent: "a", kind: "shell", id: "y", status: "ok" }, T + 30);
  assert.equal(activityBadges(act, "a", T + 40)[0].failed, false);
});

test("dropActivity clears an agent; activityLive follows the fade", () => {
  const act = {};
  noteActivity(act, { agent: "a", kind: "shell", id: "x", status: "run" }, T);
  assert.equal(activityLive(act, T + 99_000), true); // still running
  dropActivity(act, "a");
  assert.deepEqual(activityBadges(act, "a", T), []);
  assert.equal(activityLive(act, T), false);
  noteActivity(act, { agent: "b", kind: "files", id: "f", status: "ok" }, T);
  assert.equal(activityLive(act, T + WINDOW_MS + FADE_MS - 1), true);
  assert.equal(activityLive(act, T + WINDOW_MS + FADE_MS + 1), false);
});
