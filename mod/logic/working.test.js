import test from "node:test";
import assert from "node:assert/strict";
import { markSent, replyArrived, sweepWorking, workingRows, workingText, hasWorking, dropWorking, GRACE_MS } from "./working.js";
import { createStore, applyPoll, rowsFor } from "./store.js";
import { splitBlocks } from "./blocks.js";

test("one per addr; reply drops it", () => {
  const w = {};
  markSent(w, "a", "t1", 0); markSent(w, "a", "t1", 5); markSent(w, "b", "t2", 5);
  assert.equal(Object.keys(w).length, 2);
  replyArrived(w, "t1");
  assert.deepEqual(Object.keys(w), ["t2"]);
  dropWorking(w, "t2");
  assert.equal(hasWorking(w), false);
});

test("sweep: idle drops after grace or after seen working; gone drops; working stays", () => {
  const w = {};
  markSent(w, "a", "t1", 0);
  sweepWorking(w, [{ addr: "t1", status: "idle" }], 1000);
  assert.ok(w.t1, "idle right after send: kept");
  sweepWorking(w, [{ addr: "t1", status: "working" }], 2000);
  sweepWorking(w, [{ addr: "t1", status: "idle" }], 3000);
  assert.ok(!w.t1, "went working then idle: dropped");
  markSent(w, "a", "t1", 0);
  sweepWorking(w, [{ addr: "t1", status: "done" }], GRACE_MS + 1);
  assert.ok(!w.t1);
  markSent(w, "a", "t1", 0);
  sweepWorking(w, [], 10);
  assert.ok(!w.t1);
});

test("store: live reply clears, history reply does not; rows show doing label", () => {
  const s = createStore();
  s.agents = [{ name: "a", addr: "t1" }];
  markSent(s.working, "a", "t1", 0);
  s.doing.a = "npm test";
  const r = rowsFor(s, "all").filter((x) => x.type === "working");
  assert.equal(r[0].action, "npm test");
  assert.equal(rowsFor(s, "a2a").filter((x) => x.type === "working").length, 0);
  assert.equal(rowsFor(s, "agent:a").filter((x) => x.type === "working").length, 1);
  assert.equal(rowsFor(s, "agent:b").filter((x) => x.type === "working").length, 0);
  applyPoll(s, { seq: 2, events: [{ seq: 1, type: "reply", agent: "a", addr: "t1", ts: "2026-01-01T00:00:00Z", text: "x" }, { seq: 2, type: "reply", agent: "a", addr: "t1", ts: "t", text: "y" }] }, 5, { history: true });
  assert.ok(s.working.t1);
  applyPoll(s, { seq: 3, events: [{ seq: 3, type: "reply", agent: "a", addr: "t1", ts: "t", text: "z" }] }, 6);
  assert.ok(!s.working.t1);
  assert.equal(workingRows({}, {}).length, 0);
});

test("dots cycle", () => {
  assert.deepEqual([0, 500, 1000, 1500].map(workingText), ["working.", "working..", "working...", "working."]);
});

test("splitBlocks", () => {
  const b = splitBlocks("hello\n```js\nlet a = 1;\n```\nmid\n````\n```\nin\n```\n````\nend");
  assert.deepEqual(b.map((x) => x.type), ["text", "code", "text", "code", "text"]);
  assert.equal(b[1].text, "let a = 1;");
  assert.equal(b[1].lang, "js");
  assert.equal(b[3].text, "```\nin\n```");
  assert.deepEqual(splitBlocks("a\n```\nopen"), [{ type: "text", text: "a" }, { type: "code", text: "open", lang: "" }]);
  assert.deepEqual(splitBlocks("plain"), [{ type: "text", text: "plain" }]);
});

import { literalMarkdown } from "./blocks.js";
// TextView.html drops <br>, so literal text goes through markdown: hard breaks, escaped marks, kept indentation.
test("literalMarkdown: hard breaks between lines, paragraph at blank lines", () => {
  assert.equal(literalMarkdown("one\ntwo\n\nfour"), "one\\\ntwo\n\nfour");
  assert.equal(literalMarkdown("a\n   \n\n\nb"), "a\n\nb");
});
test("literalMarkdown: markdown marks and html are escaped", () => {
  assert.equal(literalMarkdown("# hc send <name> `x` *y* 1. a_b"), "\\# hc send \\<name\\> \\`x\\` \\*y\\* 1\\. a\\_b");
  assert.equal(literalMarkdown("---\n==="), "\\-\\-\\-\\\n\\=\\=\\=");
  assert.equal(literalMarkdown("ends with \\"), "ends with \\\\");
  assert.equal(literalMarkdown("a & b"), "a \\& b");
});
test("literalMarkdown: leading spaces and tabs kept", () => {
  assert.equal(literalMarkdown("a\n  b\n\tc"), "a\\\n&nbsp;&nbsp;b\\\n&nbsp;&nbsp;&nbsp;&nbsp;c");
  assert.equal(literalMarkdown(""), "");
  assert.equal(literalMarkdown(null), "");
});

import { applyPeek, peekAddrs, spinnerText } from "./working.js";
test("peek: update, stale-once, drop with bubble", () => {
  const w = { t1: {}, t2: {} }; const peek = {};
  applyPeek(peek, w, { t1: { spinner: "✻ A… (1s)", lines: ["x"] }, t2: { spinner: null, lines: [] } });
  assert.equal(peek.t1.spinner, "✻ A… (1s)"); assert.equal(peek.t2.spinner, null);
  applyPeek(peek, w, { t2: { spinner: "✻ B", lines: [] } }); // t1 missing: kept once
  assert.equal(peek.t1.spinner, "✻ A… (1s)");
  applyPeek(peek, w, {}); // missing again: cleared
  assert.equal(peek.t1, undefined);
  delete w.t2; applyPeek(peek, w, undefined);
  assert.deepEqual(Object.keys(peek), []);
  assert.deepEqual(peekAddrs({ a: 1, b: 2 }), ["a", "b"]);
});
test("workingRows carries peek; spinnerText cycles glyph", () => {
  const rows = workingRows({ t1: { agent: "a", addr: "t1", at: 0 } }, {}, { t1: { spinner: "✻ X", lines: ["l"] } });
  assert.equal(rows[0].spinner, "✻ X"); assert.deepEqual(rows[0].lines, ["l"]);
  assert.equal(workingRows({ t1: { agent: "a", addr: "t1", at: 0 } })[0].spinner, null);
  assert.equal(spinnerText("✻ Finagling… (12s)", 0), "✻ Finagling… (12s)");
  assert.equal(spinnerText("✻ Finagling… (12s)", 500), "✽ Finagling… (12s)");
  assert.equal(spinnerText("plain", 500), "plain");
});

import { adoptWorking, MAX_MS } from "./working.js";
test("adoptWorking: an agent seen working gets a bubble from its last message on, even without a send from here", () => {
  const w = {};
  const roster = [{ name: "w", addr: "t4", status: "working" }, { name: "b", addr: "t5", status: "idle" }];
  const since = { w: Date.parse("2026-11-24T18:24:00Z") };
  assert.equal(adoptWorking(w, roster, since, 1e13), true);
  assert.deepEqual(Object.keys(w), ["t4"]);
  assert.equal(w.t4.at, since.w);
  assert.equal(w.t4.sawWorking, true);
  assert.equal(adoptWorking(w, roster, since, 1e13), false); // already has one: unchanged
  sweepWorking(w, [{ name: "w", addr: "t4", status: "idle" }], 1e13);
  assert.deepEqual(w, {}); // goes once idle
});
test("adoptWorking: without a last message the bubble starts now; a send's own bubble is kept", () => {
  const w = { t4: { agent: "w", addr: "t4", at: 5, sawWorking: false } };
  adoptWorking(w, [{ name: "w", addr: "t4", status: "working" }, { name: "x", addr: "t9", status: "working" }], {}, 777);
  assert.equal(w.t4.at, 5);
  assert.equal(w.t9.at, 777);
});

import { lastMessageAt } from "./working.js";
test("lastMessageAt: per agent, the latest message to or from it (not its actions)", () => {
  const rows = [
    { type: "user_msg", agent: "w", ts: "2026-11-24T18:00:00Z" },
    { type: "say", agent: "w", ts: "2026-11-24T18:05:00Z" },
    { type: "action", agent: "w", ts: "2026-11-24T18:06:00Z" },
    { type: "a2a", agent: "b", to: "w", ts: "2026-11-24T18:01:00Z" },
    { type: "reply", agent: "b", ts: "2026-11-24T18:02:00Z" },
  ];
  assert.deepEqual(lastMessageAt(rows), { w: Date.parse("2026-11-24T18:05:00Z"), b: Date.parse("2026-11-24T18:02:00Z") });
});

test("an adopted bubble whose last message is old is not swept for age, so it does not flicker", () => {
  const w = {};
  const now = 10 * MAX_MS;
  const roster = [{ name: "fern", addr: "t9", status: "working" }];
  adoptWorking(w, roster, { fern: now - MAX_MS - 60_000 }, now);
  sweepWorking(w, roster, now + 2000);
  assert.ok(w.t9, "kept while still working");
  assert.equal(adoptWorking(w, roster, {}, now + 4000), false);
});

test("an agent whose turn is over with only background jobs left counts as idle", async () => {
  const { liveStatus, waitingText } = await import("./working.js");
  assert.equal(liveStatus("working", { waiting_bg: 2 }), "idle");
  assert.equal(liveStatus("working", { waiting_bg: 0 }), "working");
  assert.equal(liveStatus("working", undefined), "working");
  assert.equal(liveStatus("blocked", { waiting_bg: 2 }), "blocked");
  assert.equal(liveStatus(undefined, { waiting_bg: 1 }), undefined);
  assert.equal(waitingText({ status: "idle", waiting_bg: 2 }), "waiting on 2 background jobs");
  assert.equal(waitingText({ status: "idle", waiting_bg: 1 }), "waiting on 1 background job");
  assert.equal(waitingText({ status: "working", waiting_bg: 1 }), "");
  assert.equal(waitingText({ status: "idle" }), "");
});

test("an agent waiting on hc wait jobs names who it waits for", async () => {
  const { waitTargets, waitingText, waitingRows } = await import("./working.js");
  const job = (label) => ({ id: label, label, bg: true });
  const b = { name: "bolt", addr: "t7a", status: "idle", waiting_bg: 3,
    running: [job("hc wait bolt_helper4 --timeout 590"), job("cd /x && hc wait bolt_helper3"), job("hc wait bolt_helper4"), job("sleep 5")] };
  assert.deepEqual(waitTargets(b), ["bolt_helper4", "bolt_helper3"]);
  assert.equal(waitingText(b), "waiting on bolt_helper4, bolt_helper3");
  assert.equal(waitingText(b, (n) => n.toUpperCase()), "waiting on BOLT_HELPER4, BOLT_HELPER3");
  assert.equal(waitingText({ ...b, running: [job("sleep 5")], waiting_bg: 1 }), "waiting on 1 background job");
  assert.deepEqual(waitTargets({ ...b, waiting_bg: 0 }), []); // turn still open: not waiting
  assert.deepEqual(waitTargets({ ...b, running: [{ ...job("hc wait x"), bg: false }] }), []); // foreground only
  const rows = waitingRows([b, { name: "w", addr: "t4x", status: "idle", waiting_bg: 0, running: [] },
    { name: "f", addr: "t51", status: "idle", waiting_bg: 1, running: [job("exec python -m http.server 8030")] }], 1_000);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], ts: undefined }, { key: "wait-t7a", type: "waiting", agent: "bolt", addr: "t7a", ts: undefined, on: ["bolt_helper4", "bolt_helper3"], jobs: 3 });
});

test("waitPairs lists who waits on whom, either way round", async () => {
  const { waitPairs, isWaitLink } = await import("./working.js");
  const job = (label) => ({ id: label, label, bg: true });
  const roster = [{ name: "bolt", waiting_bg: 1, running: [job("hc wait helper3")] }, { name: "helper3", running: [] }];
  const w = waitPairs(roster);
  assert.equal(isWaitLink(w, { from: "bolt", to: "helper3" }), true);
  assert.equal(isWaitLink(w, { from: "helper3", to: "bolt" }), true);
  assert.equal(isWaitLink(w, { from: "bolt", to: "helper4" }), false);
});
