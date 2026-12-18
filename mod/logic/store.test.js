import test from "node:test";
import assert from "node:assert/strict";
import { createStore, applyPoll, rowsFor, addPending, settlePending, markRead, settleFirstPoll } from "./store.js";
import { pageTitle, pageAnswer } from "./compose.js";

const ev = (seq, type, agent, extra = {}) => ({ seq, type, agent, addr: "t" + agent, ts: "2026-01-01T00:00:0" + (seq % 10) + "Z", ...extra });
const poll = (events, agents = []) => ({ seq: events.length ? events[events.length - 1].seq : 0, events, agents });

function sample() {
  return [
    ev(1, "user_msg", "a", { text: "hi" }),
    ev(2, "a2a", "a", { to: "b", to_known: true, text: "yo" }),
    ev(3, "action", "a", { id: "x1", kind: "shell", label: "ls", status: "run" }),
    ev(4, "action", "a", { id: "x1", kind: "shell", label: "ls", status: "ok", ms: 5 }),
    ev(5, "reply", "a", { text: "done" }),
  ];
}

test("filters and merged actions", () => {
  const s = createStore();
  applyPoll(s, poll(sample()));
  const all = rowsFor(s, "all", null);
  assert.equal(all.length, 4);
  const act = all.find((r) => r.type === "action");
  assert.equal(act.status, "ok");
  assert.equal(act.key, "ax1");
  assert.equal(all[0].key, "e1");
  assert.equal(rowsFor(s, "chat", null).length, 2);
  assert.equal(rowsFor(s, "a2a", null).length, 1);
  assert.ok(rowsFor(s, "sel", "b").some((r) => r.type === "a2a"));
  assert.equal(rowsFor(s, "sel", "zzz").length, 0);
});

test("unread, markRead, duplicates", () => {
  const s = createStore();
  applyPoll(s, poll(sample()));
  assert.equal(s.unread.a, 1);
  applyPoll(s, poll(sample()));
  assert.equal(s.unread.a, 1);
  assert.equal(rowsFor(s, "all", null).length, 4);
  markRead(s, "a");
  assert.equal(s.unread.a, 0);
  s.selected = "a";
  applyPoll(s, poll([ev(9, "reply", "a", { text: "z" })]));
  assert.equal(s.unread.a, 0);
});

test("doing and calls", () => {
  const s = createStore();
  const running = [{ id: "r", label: "sleep", since: 1, tail: "", source: "t" }];
  applyPoll(s, poll([ev(1, "action", "a", { id: "x", kind: "shell", label: "build", status: "run" })], [{ name: "a", running }]));
  assert.equal(s.doing.a, "build");
  assert.deepEqual(s.calls.a, running);
  applyPoll(s, poll([ev(2, "action", "a", { id: "x", kind: "shell", label: "build", status: "err" })], [{ name: "a", running: [] }]));
  assert.equal(s.doing.a, "");
  assert.deepEqual(s.calls.a, []);
});

test("keeps last 500", () => {
  const s = createStore();
  const evs = [];
  for (let i = 1; i <= 600; i++) evs.push(ev(i, "reply", "a", { text: "m" + i }));
  applyPoll(s, poll(evs));
  const rows = rowsFor(s, "all", null);
  assert.equal(rows.length, 500);
  assert.equal(rows[499].text, "m600");
  assert.equal(rows[0].text, "m101");
});

test("pending is replaced by matching user_msg", () => {
  const s = createStore();
  const id = addPending(s, "a", " hello ");
  assert.equal(rowsFor(s, "all", null).length, 1);
  assert.equal(rowsFor(s, "chat", null)[0].type, "pending");
  assert.equal(rowsFor(s, "all", null)[0].state, "sending");
  settlePending(s, id, { ok: true });
  assert.equal(rowsFor(s, "all", null)[0].state, "sent");
  applyPoll(s, poll([ev(1, "user_msg", "a", { text: "hello" })]));
  const rows = rowsFor(s, "all", null);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, "user_msg");
});

test("failed pending", () => {
  const s = createStore();
  const id = addPending(s, "a", "x");
  settlePending(s, id, { ok: false, error: "agent_blocked" });
  const r = rowsFor(s, "all", null)[0];
  assert.equal(r.state, "failed");
  assert.equal(r.error, "agent_blocked");
});

test("blocked rows vanish on unblocked unless answered", () => {
  const s = createStore();
  applyPoll(s, poll([ev(1, "blocked", "a", { blocked: { kind: "q", title: "t" } }), ev(2, "blocked", "b", { blocked: { kind: "q" } })]));
  assert.equal(rowsFor(s, "all", null).length, 2);
  rowsFor(s, "all", null).find((r) => r.agent === "b").answered = "opt";
  applyPoll(s, poll([ev(3, "unblocked", "a"), ev(4, "unblocked", "b")]));
  const rows = rowsFor(s, "all", null);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].agent, "b");
});

test("vanished agent drops calls and doing", () => {
  const s = createStore();
  const running = [{ id: "r" }];
  applyPoll(s, poll([ev(1, "action", "a", { id: "x", kind: "shell", label: "build", status: "run" })], [{ name: "a", running }, { name: "b", running: [] }]));
  applyPoll(s, poll([], [{ name: "b", running: [] }]));
  assert.equal("a" in s.calls, false);
  assert.equal("a" in s.doing, false);
  assert.ok("b" in s.calls);
});

test("pulses: only a2a to a known agent, dropped after 4 s", () => {
  const s = createStore();
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  applyPoll(s, poll([
    ev(1, "a2a", "a", { to: "b", to_known: true, text: "yo" }),
    ev(2, "a2a", "a", { to: "zz", to_known: false, text: "who" }),
  ]), t0);
  assert.equal(s.pulses.length, 1);
  assert.equal(s.pulses[0].from, "a");
  assert.equal(s.pulses[0].to, "b");
  applyPoll(s, poll([]), t0 + 5000);
  assert.deepEqual(s.pulses, []);
});

test("recently ended commands stay 12 s with their status", () => {
  const s = createStore();
  const A = [{ name: "a" }];
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  applyPoll(s, poll([ev(1, "action", "a", { id: "x", kind: "shell", label: "ls", status: "run" })], A), t0);
  assert.deepEqual(s.ended, {});
  applyPoll(s, poll([ev(2, "action", "a", { id: "x", kind: "shell", label: "ls", status: "err" })], A), t0 + 1000);
  assert.equal(s.ended.x.status, "err");
  assert.equal(s.ended.x.agent, "a");
  applyPoll(s, poll([]), t0 + 12000);
  assert.ok(s.ended.x);
  applyPoll(s, poll([]), t0 + 13500);
  assert.deepEqual(s.ended, {});
});

test("first poll is history even when empty; later pulses are kept", () => {
  const s = createStore();
  const st = { polled: false };
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  applyPoll(s, poll([]), t0);
  assert.equal(settleFirstPoll(s, st), true);
  applyPoll(s, poll([ev(1, "a2a", "a", { to: "b", to_known: true, text: "yo" })]), t0 + 1500);
  assert.equal(settleFirstPoll(s, st), false);
  assert.equal(s.pulses.length, 1);
});

test("a non-empty first poll is wiped", () => {
  const s = createStore();
  const st = { polled: false };
  applyPoll(s, poll([ev(1, "a2a", "a", { to: "b", to_known: true, text: "yo" })]), Date.parse("2026-01-01T00:00:00Z"));
  assert.equal(s.pulses.length, 1);
  settleFirstPoll(s, st);
  assert.deepEqual(s.pulses, []);
});

test("history polls (catching up) add no unread, pulses or ended badges", () => {
  const s = createStore();
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  const events = [
    ev(1, "action", "a", { id: "x", kind: "shell", label: "ls", status: "run" }),
    ev(2, "action", "a", { id: "x", kind: "shell", label: "ls", status: "err" }),
    ev(3, "a2a", "a", { to: "b", to_known: true, text: "yo" }),
    ev(4, "reply", "a", { text: "old" }),
  ];
  applyPoll(s, { seq: 9, events, agents: [{ name: "a", running: [] }] }, t0); // last seq 4 < 9: catching up
  assert.deepEqual(s.unread, {});
  assert.deepEqual(s.pulses, []);
  assert.deepEqual(s.ended, {});
  assert.equal(rowsFor(s, "all", null).length, 3);
  assert.equal(s.seq, 4);
  applyPoll(s, { seq: 10, events: [ev(10, "reply", "a", { text: "new" })], agents: [] }, t0 + 1000); // caught up: live
  assert.equal(s.unread.a, 1);
});

test("an explicit history flag (first poll) also adds no unread", () => {
  const s = createStore();
  applyPoll(s, poll([ev(1, "reply", "a", { text: "old" })]), 0, { history: true });
  assert.deepEqual(s.unread, {});
});

test("failed pending moves into rows by time and leaves pending", () => {
  const s = createStore();
  applyPoll(s, poll([ev(1, "user_msg", "a", { text: "one" }), ev(2, "reply", "a", { text: "r" })], [{ name: "a", addr: "t1" }]));
  const id = addPending(s, "a", "later", Date.parse("2026-01-01T00:00:05Z"));
  s.pending[0].ts = "2026-01-01T00:00:01.500Z";
  settlePending(s, id, { ok: false, error: "boom" });
  assert.equal(s.pending.length, 0);
  const rows = rowsFor(s, "all", null);
  assert.deepEqual(rows.map((r) => r.type), ["user_msg", "pending", "reply"]);
  assert.equal(rows[1].state, "failed");
  assert.equal(rows[1].error, "boom");
});

test("pending older than 90 s moves into rows on the next poll; fresh ones stay", () => {
  const s = createStore();
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  addPending(s, "a", "old", t0);
  addPending(s, "a", "fresh", t0 + 60000);
  applyPoll(s, poll([]), t0 + 91000);
  assert.deepEqual(s.pending.map((p) => p.text), ["fresh"]);
  assert.deepEqual(s.rows.map((r) => r.text), ["old"]);
});

test("moved pending respects the 500 row cap", () => {
  const s = createStore();
  const evs = [];
  for (let i = 1; i <= 500; i++) evs.push(ev(i, "reply", "a", { text: "r" + i, ts: "2026-01-01T00:00:00Z" }));
  applyPoll(s, poll(evs));
  const id = addPending(s, "a", "p", Date.now());
  settlePending(s, id, { ok: false, error: "x" });
  assert.equal(s.rows.length, 500);
});

test("usage events fold into store.usage, latest wins, and make no rows", async () => {
  const { createStore, applyPoll } = await import("./store.js");
  const s = createStore();
  const base = { type: "usage", agent: "a1", addr: "x", ts: "2026-01-01T00:00:00Z" };
  applyPoll(s, { events: [{ ...base, seq: 1, model: "claude-opus-5-5", ctx: 100 }, { ...base, seq: 2, model: "claude-opus-5-5", ctx: 200 }] });
  assert.deepEqual(s.usage.a1, { model: "claude-opus-5-5", ctx: 200 });
  assert.equal(s.rows.length, 0);
});

test("a stream without usage leaves store.usage empty", async () => {
  const { createStore, applyPoll } = await import("./store.js");
  const s = createStore();
  applyPoll(s, { events: [{ seq: 1, type: "reply", agent: "a1", addr: "x", ts: "2026-01-01T00:00:00Z", text: "hi" }] });
  assert.deepEqual(s.usage, {});
});

test("live actions feed the activity badges; history and clear do not", async () => {
  const { activityBadges } = await import("./activity.js");
  const { clearAgentFeed } = await import("./store.js");
  const s = createStore();
  applyPoll(s, { seq: 9, events: [ev(1, "action", "a", { id: "h1", kind: "mcp", label: "x", status: "ok" })], agents: [] }, 1000);
  assert.deepEqual(activityBadges(s.activity, "a", 1000), []); // history poll
  applyPoll(s, poll([ev(10, "action", "a", { id: "f1", kind: "files", label: "Read x", status: "run" })]), 2000);
  assert.deepEqual(activityBadges(s.activity, "a", 2000).map((b) => [b.kind, b.running]), [["files", true]]);
  clearAgentFeed(s, "a");
  assert.deepEqual(activityBadges(s.activity, "a", 2000), []);
});

test("pending matches its user_msg even when whitespace inside differs (pasted tabs, runs of spaces, line ends)", () => {
  const s = createStore();
  const id = addPending(s, "a", "set'  $filter eq\r\n'x'\tand y");
  settlePending(s, id, { ok: true });
  applyPoll(s, poll([ev(1, "user_msg", "a", { text: "set'    $filter eq\n'x'    and y" })]));
  assert.deepEqual(rowsFor(s, "all", null).map((r) => r.type), ["user_msg"]);
});

const TABS = ["Colour", "Size"];
const page = (seq, title, o = {}, agent = "a") => ev(seq, "blocked", agent, { blocked: { kind: "question", title, body: title + "?", options: ["x", "y"], tabs: TABS, ...o } });
const cards = (s) => rowsFor(s, "all", null).filter((r) => r.type === "blocked");

test("the pages of one form share one box, at the newest place", () => {
  const s = createStore();
  applyPoll(s, poll([page(1, "Colour")]));
  const first = cards(s)[0];
  applyPoll(s, poll([ev(2, "reply", "b", { text: "hi" }), page(3, "Size")]));
  assert.deepEqual(cards(s).map((r) => r.title), ["Size"]);
  assert.equal(rowsFor(s, "all", null).at(-1).title, "Size");
  first.answered = "you chose: 1. x"; // the keys' result may land after the next page was seen
  assert.deepEqual(cards(s)[0].steps.map((r) => [r.title, r.answered]), [["Colour", "you chose: 1. x"]]);
  applyPoll(s, poll([page(4, "Submit your answers?", { kind: "submit", body: "Colour: x" })]));
  assert.deepEqual(cards(s)[0].steps.map((r) => r.title), ["Colour", "Size"]);
  applyPoll(s, poll([page(5, "Colour")])); // went back
  assert.deepEqual(cards(s)[0].steps.map((r) => r.title), ["Size"]);
});

test("a half-drawn screen between two pages does not split the box", () => {
  const s = createStore();
  applyPoll(s, poll([page(1, "Colour"), ev(2, "blocked", "a", { blocked: { kind: "unknown", title: "", options: [] } }), page(3, "Size")]));
  assert.deepEqual(cards(s).map((r) => r.title), ["Size"]);
});

test("another form, another agent or a card without tabs gets its own box", () => {
  const s = createStore();
  applyPoll(s, poll([page(1, "Colour"), page(2, "Size", {}, "b"), page(3, "Pet", { tabs: ["Pet", "Food"] })]));
  assert.equal(cards(s).length, 3);
  applyPoll(s, poll([page(4, "Food", { tabs: undefined }), page(5, "Drink", { tabs: undefined })]));
  assert.equal(cards(s).length, 5);
});

test("the same form asked again after it was submitted or closed gets its own box", () => {
  const s = createStore();
  applyPoll(s, poll([page(1, "Submit your answers?", { kind: "submit" })]));
  cards(s)[0].answered = "you chose: 1. Submit answers";
  applyPoll(s, poll([page(2, "Colour")]));
  assert.equal(cards(s).length, 2);
  cards(s)[1].answered = "you chose: 1. x";
  applyPoll(s, poll([ev(3, "unblocked", "a"), page(4, "Colour")]));
  assert.equal(cards(s).length, 3);
});

test("a form finished in its tab keeps its box when a page was answered here", () => {
  const s = createStore();
  applyPoll(s, poll([page(1, "Colour")]));
  cards(s)[0].answered = "you chose: 1. x";
  applyPoll(s, poll([page(2, "Size"), ev(3, "unblocked", "a")]));
  assert.equal(cards(s).length, 1);
});

test("a multi-select re-read with ticks (no title then) keeps its name and answer in the box", () => {
  const s = createStore();
  const body = "Which?", kind = "multi";
  applyPoll(s, poll([page(1, "Colour", { kind, body })]));
  const first = cards(s)[0];
  applyPoll(s, poll([page(2, "", { kind, body, checked: [0] })]));
  first.answered = "you chose: x";
  assert.equal(pageTitle(cards(s)[0]), "Colour");
  applyPoll(s, poll([page(3, "Size")]));
  assert.deepEqual(cards(s)[0].steps.map((r) => [pageTitle(r), pageAnswer(r)]), [["Colour", "you chose: x"]]);
});
