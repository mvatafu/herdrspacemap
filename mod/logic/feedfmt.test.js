import test from "node:test";
import assert from "node:assert/strict";
import { hhmm, boxHeader, pendingText, toggleOpen, tailLines, elapsedS, fromBottomAfter } from "./feedfmt.js";

test("hhmm is local time, padded", () => {
  const d = new Date(2026, 10, 21, 9, 5, 30);
  assert.equal(hhmm(d.toISOString()), "09:05");
  assert.equal(hhmm("garbage"), "");
  assert.equal(hhmm(undefined), "");
});

test("tailLines accepts string or list, last n or all", () => {
  assert.deepEqual(tailLines("a\nb\nc", 2, false), ["b", "c"]);
  assert.deepEqual(tailLines(["a", "b", "c"], 2, false), ["b", "c"]);
  assert.deepEqual(tailLines("a\nb\nc", 2, true), ["a", "b", "c"]);
  assert.deepEqual(tailLines(undefined, 5, false), []);
  assert.deepEqual(tailLines("", 5, false), []);
});

test("boxHeader", () => {
  assert.equal(boxHeader({ running: true, source: "screen" }), "running · last 5 lines · from screen");
  assert.equal(boxHeader({ running: true, source: "" }), "running · last 5 lines");
  assert.equal(boxHeader({ running: false, lines: 120, full: false }), "finished · last 5 of 120 lines");
  assert.equal(boxHeader({ running: false, lines: 120, full: true }), "finished · all 40 of 120 lines");
  assert.equal(boxHeader({ running: false, lines: 12, full: true }), "finished · all 12 lines");
  assert.equal(boxHeader({ running: false, lines: 3, full: false }), "finished · last 3 of 3 lines");
});

test("pendingText", () => {
  assert.equal(pendingText({ state: "sending" }, 1000), "sending…");
  assert.equal(pendingText({ state: "sent" }, 10_000), "sent");
  assert.equal(pendingText({ state: "sent" }, 91_000), "sent, not yet seen in transcript");
  assert.equal(pendingText({ state: "failed", error: "refused" }, 0), "not delivered: refused");
  assert.equal(pendingText({ state: "failed" }, 0), "not delivered");
});

test("elapsedS floors and never negative", () => {
  assert.equal(elapsedS("2026-01-01T00:00:00Z", Date.parse("2026-01-01T00:00:12.9Z")), 12);
  assert.equal(elapsedS("2026-01-01T00:00:10Z", Date.parse("2026-01-01T00:00:00Z")), 0);
  assert.equal(elapsedS("bad", 5), 0);
});

const mk = () => ({ open: new Set(), autoOpened: new Set(), userClosed: new Set() });


test("a running command never opens by itself; only a click opens it", () => {
  const s = mk();
  assert.ok(!s.open.has("a1"));
  toggleOpen(s, "a1", true);
  assert.ok(s.open.has("a1"));
});

test("fromBottomAfter: up grows, down shrinks, clamped", () => {
  assert.equal(fromBottomAfter(0, 40), 40);
  assert.equal(fromBottomAfter(40, -15), 25);
  assert.equal(fromBottomAfter(10, -50), 0);
  assert.equal(fromBottomAfter(0, -50), 0);
});

import { shouldRedraw, shouldScrollToEnd, wheelStep } from "./feedfmt.js";

test("shouldRedraw: running commands keep redrawing", () => {
  assert.equal(shouldRedraw({}), false);
  assert.equal(shouldRedraw({ calls: { a: [] } }), false);
  assert.equal(shouldRedraw({ calls: { a: [], b: [{ id: "x" }] } }), true);
  assert.equal(shouldRedraw({ events: 2 }), true);
  assert.equal(shouldRedraw({ sigChanged: true }), true);
  assert.equal(shouldRedraw({ hadError: true }), true);
});

test("shouldScrollToEnd only on changed rows while following", () => {
  const a = { key: "e1", count: 3 };
  assert.equal(shouldScrollToEnd(null, a, true), true);
  assert.equal(shouldScrollToEnd(a, { ...a }, true), false); // click/toggle render
  assert.equal(shouldScrollToEnd(a, { key: "e2", count: 4 }, true), true);
  assert.equal(shouldScrollToEnd(a, { key: "e2", count: 4 }, false), false);
  assert.equal(shouldScrollToEnd(null, { key: "", count: 0 }, true), false);
});

test("shouldScrollToEnd when the last row grows (new events or live output), same key and count", () => {
  const a = { key: "e1", count: 3, seq: 10, live: "x" };
  assert.equal(shouldScrollToEnd(a, { ...a, seq: 11 }, true), true);
  assert.equal(shouldScrollToEnd(a, { ...a, live: "y" }, true), true);
  assert.equal(shouldScrollToEnd(a, { ...a }, true), false);
  assert.equal(shouldScrollToEnd(a, { ...a, seq: 11 }, false), false);
});

test("wheelStep: up turns follow off, down resumes at the bottom, clamped", () => {
  let s = { fromBottom: 0, follow: true };
  s = wheelStep(s, 3, 500);
  assert.deepEqual(s, { fromBottom: 3, follow: false });
  s = wheelStep(s, 400, 500);
  s = wheelStep(s, 400, 500);
  assert.equal(s.fromBottom, 500); // capped
  s = wheelStep(s, -300, 500);
  assert.equal(s.follow, false);
  s = wheelStep(s, -190, 500);
  assert.deepEqual(s, { fromBottom: 10, follow: true });
  assert.equal(wheelStep({ fromBottom: 0, follow: true }, -50, 500).fromBottom, 0);
});

import { actionDetail } from "./feedfmt.js";
test("actionDetail: full command (else label), every output line, copy text", () => {
  const r = { label: "tput cols; stty…", full: "tput cols; stty size; echo done", out_tail: "80\n24 80\ndone" };
  const d = actionDetail(r, null);
  assert.equal(d.command, "tput cols; stty size; echo done");
  assert.deepEqual(d.lines, ["80", "24 80", "done"]);
  assert.equal(d.copy, "tput cols; stty size; echo done\n80\n24 80\ndone");
  const noFull = actionDetail({ label: "ls", out_tail: "" }, null);
  assert.equal(noFull.command, "ls");
  assert.deepEqual(noFull.lines, []);
  assert.equal(noFull.copy, "ls");
  const live = actionDetail({ label: "make", status: "run" }, { tail: ["a", "b"] });
  assert.deepEqual(live.lines, ["a", "b"]);
});
