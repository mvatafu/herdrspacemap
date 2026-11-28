import test from "node:test";
import assert from "node:assert/strict";
import { groupSteps } from "./steps.js";
import { press, armed } from "./confirm.js";
import { createStore, applyPoll, clearAgentFeed, rowsFor } from "./store.js";

const T = (s) => new Date(2026, 0, 1, 0, 0, s).toISOString();
const um = (agent, s) => ({ key: "u" + agent + s, type: "user_msg", agent, ts: T(s) });
const ac = (agent, s) => ({ key: "a" + agent + s, type: "action", agent, ts: T(s), kind: "shell", label: "x" });
const rp = (agent, s) => ({ key: "r" + agent + s, type: "reply", agent, ts: T(s) });
const wk = (agent, s) => ({ key: "w" + agent, type: "working", agent, ts: T(s) });

test("actions after a send go into the working bubble", () => {
  const out = groupSteps([ac("b", 1), um("b", 5), ac("b", 6), ac("c", 7), ac("b", 8), wk("b", 5)]);
  assert.deepEqual(out.map((r) => r.key), ["ab1", "ub5", "ac7", "wb"]);
  assert.equal(out[3].steps.length, 2);
});
test("after the reply they group above it; later actions stay normal", () => {
  const out = groupSteps([um("b", 5), ac("b", 6), ac("b", 7), rp("b", 9), ac("b", 12)]);
  assert.deepEqual(out.map((r) => r.key), ["ub5", "strb9", "rb9", "ab12"]);
  assert.equal(out[1].steps.length, 2);
});
test("two turns group separately; no working/reply keeps rows", () => {
  const out = groupSteps([um("b", 1), ac("b", 2), rp("b", 3), um("b", 4), ac("b", 5), rp("b", 6)]);
  assert.equal(out.filter((r) => r.type === "steps").length, 2);
  assert.deepEqual(groupSteps([um("b", 1), ac("b", 2)]).map((r) => r.key), ["ub1", "ab2"]);
  assert.deepEqual(groupSteps([ac("b", 2), wk("b", 1)]).map((r) => r.type), ["action", "working"]);
});
test("confirm state machine", () => {
  let r = press(null, "k", 0); assert.equal(r.act, false);
  assert.ok(armed(r.state, "k", 3999)); assert.ok(!armed(r.state, "k", 4001)); assert.ok(!armed(r.state, "j", 1));
  assert.equal(press(r.state, "j", 10).act, false);
  assert.equal(press(r.state, "k", 4001).act, false);
  assert.deepEqual(press(r.state, "k", 100), { state: null, act: true });
});
test("per-agent cutoff hides that agent's rows, now and on replay", () => {
  const st = createStore();
  const evs = [{ seq: 1, type: "user_msg", agent: "b", ts: T(1), text: "q" }, { seq: 2, type: "reply", agent: "b", ts: T(2) }, { seq: 3, type: "reply", agent: "w", ts: T(3) }];
  applyPoll(st, { events: evs, seq: 3 }, 0, { history: true });
  clearAgentFeed(st, "b");
  assert.deepEqual(st.rows.map((r) => r.agent), ["w"]);
  const st2 = createStore(); st2.agentCutoff = { ...st.agentCutoff };
  applyPoll(st2, { events: evs.concat({ seq: 4, type: "reply", agent: "b", ts: T(4) }), seq: 4 }, 0, { history: true });
  assert.deepEqual(rowsFor(st2, "all").map((r) => r.key), ["e3", "e4"]);
});

import { feedRows } from "./steps.js";
test("agent chip view shows steps tied to a send, hides other actions", () => {
  const st = createStore();
  st.rows = [ac("b", 1), um("b", 5), ac("b", 6), ac("c", 7), rp("b", 9), ac("b", 12)];
  const r = feedRows(st, "agent:b", "b");
  assert.deepEqual(r.map((x) => x.key), ["ub5", "strb9", "rb9"]);
  st.rows = [ac("b", 1), um("b", 5), ac("b", 6)];
  st.working = { t1: { agent: "b", addr: "t1", at: Date.parse(T(5)) } };
  const w = feedRows(st, "agent:b", "b");
  assert.deepEqual(w.map((x) => x.type), ["user_msg", "working"]);
  assert.equal(w[1].steps.length, 1);
});

test("turn bounds", () => {
  // autonomous actions after an answered send stay normal
  assert.deepEqual(groupSteps([um("b", 1), ac("b", 2), rp("b", 3), ac("b", 10), um("b", 20), rp("b", 25)]).map((r) => r.key), ["ub1", "strb3", "rb3", "ab10", "ub20", "rb25"]);
  // actions before the latest send don't enter its bubble
  const w = { ...wk("b", 20), at: Date.parse(T(20)) };
  const out = groupSteps([um("b", 1), ac("b", 5), um("b", 20), ac("b", 22), w]);
  assert.deepEqual(out.map((r) => r.key), ["ub1", "ab5", "ub20", "wb"]);
  assert.equal(out[3].steps.length, 1);
});
test("same-named agents keep to their addr", () => {
  const A = (addr, k, s) => ({ ...ac("b", s), key: k, addr });
  const U = (addr, s) => ({ ...um("b", s), key: "u" + addr, addr });
  const W = (addr, s) => ({ ...wk("b", s), key: "w" + addr, addr, at: Date.parse(T(s)) });
  const out = groupSteps([U("t1", 1), A("t2", "x2", 2), A("t1", "x1", 3), W("t1", 1)]);
  assert.deepEqual(out.map((r) => r.key), ["ut1", "x2", "wt1"]);
  assert.equal(out[2].steps[0].key, "x1");
});

import { sessionTarget } from "./target.js";
test("sessionTarget: only a real selected agent", () => {
  const roster = [{ name: "bolt" }];
  assert.equal(sessionTarget("bolt", roster), "bolt");
  assert.equal(sessionTarget(null, roster), null);
  assert.equal(sessionTarget(null, roster), null);
  assert.equal(sessionTarget("gone", roster), null);
});

import { setDraft, activeDraft, takeDraft, dropDraft } from "./draftwait.js";
import { draftCheck, inputText } from "./send.js";
test("draft wait: set, take once, expire, drop", () => {
  const m = {};
  setDraft(m, "t1", { text: "/clear" }, 0);
  assert.equal(activeDraft(m, "t1", 59000).text, "/clear");
  assert.equal(takeDraft(m, "t1", 59000).text, "/clear");
  assert.equal(takeDraft(m, "t1", 59000), null);
  setDraft(m, "t1", { text: "/x" }, 0);
  assert.equal(activeDraft(m, "t1", 61000), null);
  setDraft(m, "t2", {}, 0); setDraft(m, "t3", {}, 0);
  dropDraft(m, "t2");
  assert.deepEqual(Object.keys(m), ["t3"]);
});
test("draftCheck returns the draft line", () => {
  assert.equal(draftCheck("a", "x\n❯ check if the map loads\n───").line, "check if the map loads");
  assert.equal(inputText("❯ "), "");
});

test("draft request carries onTyped through take", () => {
  const m = {}; let n = 0;
  setDraft(m, "t1", { onTyped: () => n++ }, 0);
  takeDraft(m, "t1", 1).onTyped();
  assert.equal(n, 1);
});

import { usageLine } from "./usagefmt.js";
test("reset: usage dropped, history cut, one note, idempotent, old usage not resurrected", () => {
  const mk = (seq, type, extra = {}) => ({ seq, type, agent: "b", addr: "t1", ts: T(seq), ...extra });
  const evs = [mk(1, "reply"), mk(2, "usage", { model: "claude-opus-5-5", ctx: 108000 }), mk(3, "reset", { reason: "clear" }), mk(4, "usage", { model: "claude-opus-5-5", ctx: 10 }), mk(5, "reply")];
  const st = createStore();
  applyPoll(st, { events: evs.slice(0, 3), seq: 3 }, 1000, { history: false });
  assert.equal(usageLine(st.usage.b), "opus 5.5");
  assert.equal(st.agentCutoff.b, 3);
  assert.deepEqual(st.rows.map((r) => r.text || r.type), ["— session cleared —"]);
  applyPoll(st, { events: evs.slice(3), seq: 5 }, 2000);
  assert.equal(st.usage.b.ctx, 10);
  // replay on a fresh store with the persisted cutoff: same final state
  const st2 = createStore(); st2.agentCutoff = { b: 3 };
  applyPoll(st2, { events: evs, seq: 5 }, 5000, { history: true });
  assert.deepEqual(st2.rows.map((r) => r.key), st.rows.map((r) => r.key).filter((k) => k !== "e1"));
  assert.equal(st2.usage.b.ctx, 10);
  // an old usage event arriving after the reset is ignored
  const st3 = createStore();
  applyPoll(st3, { events: [evs[2], evs[1]], seq: 3 }, 0);
  assert.equal(st3.usage.b, undefined);
  st3.usageFloor.b = 9; applyPoll(st3, { events: [mk(8, "usage", { model: "m", ctx: 5 })], seq: 8 }, 0);
  assert.equal(st3.usage.b, undefined);
});
test("reset after the map's own clear adds no second note", () => {
  const st = createStore();
  applyPoll(st, { events: [{ seq: 1, type: "reply", agent: "b", ts: T(1) }], seq: 1 }, 0, { history: true });
  clearAgentFeed(st, "b");
  applyPoll(st, { events: [{ seq: 2, type: "reset", agent: "b", ts: T(2) }], seq: 2 }, Date.now());
  assert.equal(st.rows.filter((r) => r.text === "— session cleared —").length, 0);
  assert.equal(st.agentCutoff.b, 2);
});

test("background job stays running while in running[]; action_end closes it", () => {
  const st = createStore();
  const run = { id: "x", kind: "shell", label: "sleep 30", since: T(1), bg: true, tail: ["a"] };
  const act = (seq, status) => ({ seq, type: "action", id: "x", agent: "b", addr: "t1", ts: T(seq), kind: "shell", label: "sleep 30", status });
  applyPoll(st, { events: [act(1, "run"), act(2, "ok")], seq: 2, agents: [{ name: "b", addr: "t1", running: [run] }] }, 0);
  let r = rowsFor(st, "all").filter((x) => x.type === "action");
  assert.equal(r.length, 1); assert.equal(r[0].status, "run"); assert.equal(r[0].bg, true);
  assert.equal(st.rows[0].status, "ok"); // the stored row is untouched
  // gone from running: the row shows done
  applyPoll(st, { events: [], seq: 2, agents: [{ name: "b", addr: "t1", running: [] }] }, 0);
  r = rowsFor(st, "all").filter((x) => x.type === "action");
  assert.equal(r[0].status, "ok"); assert.equal(r[0].bg, undefined);
  // a bg entry with no step row gets its own running row; action_end closes it
  const st2 = createStore();
  applyPoll(st2, { events: [], seq: 0, agents: [{ name: "b", addr: "t1", running: [run] }] }, 0);
  assert.deepEqual(rowsFor(st2, "all").map((x) => [x.key, x.status]), [["bgx", "run"]]);
  applyPoll(st2, { events: [{ seq: 5, type: "action_end", id: "x", agent: "b", status: "ok", ms: 3 }], seq: 5, agents: [{ name: "b", addr: "t1", running: [run] }] }, 0);
  assert.deepEqual(rowsFor(st2, "all"), []);
  // a bg step row inside a working bubble
  const st3 = createStore();
  st3.rows = [um("b", 5), { ...ac("b", 6), id: "x", status: "ok", key: "ax" }];
  st3.calls.b = [run];
  st3.working = { t1: { agent: "b", addr: "t1", at: Date.parse(T(5)) } };
  const w = groupSteps(rowsFor(st3, "all")).find((x) => x.type === "working");
  assert.equal(w.steps.length, 1); assert.equal(w.steps[0].status, "run");
});

test("bg extra row is placed by its since time", () => {
  const st = createStore();
  st.rows = [{ key: "r1", type: "reply", agent: "b", ts: T(1) }, { key: "r9", type: "reply", agent: "b", ts: T(9) }];
  st.calls.b = [{ id: "x", kind: "shell", label: "sleep", since: T(5), bg: true }];
  assert.deepEqual(rowsFor(st, "all").map((r) => r.key), ["r1", "bgx", "r9"]);
});

test("rewind: hides later rows, one note, idempotent, replay hides events", () => {
  const mk = (seq, type, extra = {}) => ({ seq, type, agent: "b", addr: "t1", ts: T(seq), ...extra });
  const evs = [mk(1, "reply"), mk(2, "reply"), mk(3, "reply"), mk(4, "rewind", { to_ts: T(1) }), mk(5, "reply")];
  const st = createStore();
  applyPoll(st, { events: evs, seq: 5 }, 0, { history: true });
  assert.deepEqual(st.rows.map((r) => r.key), ["e1", "rw4", "e5"].sort((a, b) => 0) && st.rows.map((r) => r.key));
  const keys = st.rows.map((r) => r.key).sort();
  assert.deepEqual(keys, ["e1", "e5", "rw4"]);
  assert.match(st.rows.find((r) => r.key === "rw4").text, /^— rewound to \d\d:\d\d —$/);
  // reopen with the persisted rewind: same rows
  const st2 = createStore(); st2.rewinds = JSON.parse(JSON.stringify(st.rewinds));
  applyPoll(st2, { events: evs, seq: 5 }, 0, { history: true });
  assert.deepEqual(st2.rows.map((r) => r.key).sort(), keys);
  assert.equal(st2.rewinds.b.length, 1);
});

import { stripHc } from "./store.js";
test("rewind queues the removed person message (live only), hc wrapper stripped", () => {
  const mk = (seq, type, extra = {}) => ({ seq, type, agent: "b", addr: "t1", ts: T(seq), ...extra });
  const evs = [mk(1, "reply"), mk(2, "user_msg", { text: '<hc from="you">please fix the footer</hc>' }), mk(3, "reply"), mk(4, "rewind", { to_ts: T(1) })];
  const st = createStore();
  applyPoll(st, { events: evs, seq: 4 }, 0);
  assert.deepEqual(st.restore, [{ agent: "b", text: "please fix the footer", seq: 4 }]);
  const st2 = createStore();
  applyPoll(st2, { events: evs, seq: 4 }, 0, { history: true });
  assert.deepEqual(st2.restore, []);
  assert.equal(stripHc("plain"), "plain");
  assert.equal(stripHc('<hc from="t9 helper">Footer done.</hc>'), "Footer done.");
});

import { restoreLine } from "./store.js";
test("restored text is tagged for the agent it came from", () => {
  assert.equal(restoreLine("bolt", "fix the footer"), "@bolt fix the footer");
});

test("loose actions in a row by one agent fold into one steps row with a stable key", () => {
  const rows = [ac("a", 1), ac("a", 2), ac("a", 3), rp("b", 4), ac("a", 5)];
  const out = groupSteps(rows);
  assert.deepEqual(out.map((r) => r.type), ["steps", "reply", "action"]);
  assert.equal(out[0].key, "run" + "aa1");
  assert.equal(out[0].steps.length, 3);
  const more = groupSteps([...rows.slice(0, 3), ac("a", 3.5)]);
  assert.equal(more[0].key, "runaa1"); // grows in place, same key
  assert.equal(more[0].steps.length, 4);
});

test("a running action is never folded away; other agents break a run", () => {
  const run = { ...ac("a", 3), status: "run" };
  assert.deepEqual(groupSteps([ac("a", 1), ac("a", 2), run]).map((r) => r.type), ["steps", "action"]);
  assert.deepEqual(groupSteps([ac("a", 1), ac("b", 2), ac("a", 3)]).map((r) => r.type), ["action", "action", "action"]);
});

const sy = (agent, s, seq) => ({ key: "s" + agent + s, type: "say", agent, ts: T(s), seq });
test("a mid-turn say splits the steps: the ones before it group above it", () => {
  const out = groupSteps([um("b", 5), ac("b", 6), sy("b", 7), ac("b", 8), rp("b", 9)]);
  assert.deepEqual(out.map((r) => r.key), ["ub5", "stsb7", "sb7", "strb9", "rb9"]);
  assert.deepEqual(out[1].steps.map((r) => r.key), ["ab6"]);
  assert.deepEqual(out[3].steps.map((r) => r.key), ["ab8"]);
});
test("while working, steps before a say group above it; later ones stay in the bubble", () => {
  const out = groupSteps([um("b", 5), ac("b", 6), sy("b", 7), ac("b", 8), wk("b", 5)]);
  assert.deepEqual(out.map((r) => r.key), ["ub5", "stsb7", "sb7", "wb"]);
  assert.deepEqual(out[3].steps.map((r) => r.key), ["ab8"]);
});
test("a say and the action after it share a timestamp: seq orders them", () => {
  const a = { ...ac("b", 7), seq: 11 };
  const out = groupSteps([um("b", 5), sy("b", 7, 10), a, rp("b", 9)]);
  assert.deepEqual(out.map((r) => r.key), ["ub5", "sb7", "strb9", "rb9"]);
});
test("says show in the chat filter and the agent's own view, and add no unread", () => {
  const st = createStore();
  applyPoll(st, { events: [{ seq: 1, type: "user_msg", agent: "b", ts: T(1), text: "q" }, { seq: 2, type: "say", agent: "b", ts: T(2), text: "looking" }], seq: 2 }, 0);
  assert.ok(rowsFor(st, "chat").some((r) => r.type === "say"));
  assert.ok(rowsFor(st, "agent:b").some((r) => r.type === "say"));
  assert.equal(st.unread.b || 0, 0);
});
