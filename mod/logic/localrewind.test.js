import test from "node:test";
import assert from "node:assert/strict";
import { createStore, applyPoll, applyLocalRewind, rowsFor } from "./store.js";
import { restoreChoice, rewindQuote, RESTORE_DESC } from "./picker.js";

const T = (s) => new Date(2026, 0, 1, 10, 0, s).toISOString();
const ev = (seq, type, extra = {}) => ({ seq, type, agent: "b", addr: "t1", ts: T(seq), ...extra });
const LOG = [
  ev(1, "user_msg", { text: "first question about the header" }),
  ev(2, "reply", { text: "header answer" }),
  ev(3, "usage", { model: "claude-opus-5-5", ctx: 60000 }),
  ev(4, "user_msg", { text: '<hc from="you">please add a footer to the landing page and keep the old colours</hc>' }),
  ev(5, "reply", { text: "footer done" }),
  ev(6, "usage", { model: "claude-opus-5-5", ctx: 108000 }),
];
const fresh = () => { const s = createStore(); applyPoll(s, { events: LOG, seq: 6 }, 0, { history: true }); return s; };
const menu = (sel, desc) => ({ title: "Rewind", desc, footer: "", items: ["1. Restore conversation", "2. Summarize from here", "3. Summarize up to here", "4. Never mind"].map((text, i) => ({ text, sub: "", selected: i === sel })) });
const DESC = `${RESTORE_DESC}\n\n│ please add a footer to the landing page…\n│ (7m ago)\n\nThe conversation goes back to before this message.`;
const keys = (s) => s.rows.map((r) => r.key).sort();

test("rewindQuote and restoreChoice: only a restore on the second menu", () => {
  assert.equal(rewindQuote(DESC), "please add a footer to the landing page");
  assert.deepEqual(restoreChoice(menu(0, DESC), ["enter"]), { quote: "please add a footer to the landing page" });
  assert.deepEqual(restoreChoice(menu(2, DESC), ["up", "up", "enter"]), { quote: "please add a footer to the landing page" }); // a click's keys
  assert.equal(restoreChoice(menu(1, DESC), ["enter"]), null); // Summarize from here
  assert.equal(restoreChoice(menu(3, DESC), ["enter"]), null); // Never mind
  assert.equal(restoreChoice(menu(0, "Pick one"), ["enter"]), null); // not the second menu
  assert.equal(restoreChoice(menu(0, DESC), ["down"]), null); // an arrow is not a confirm
  const both = menu(0, DESC); both.items[0].text = "1. Restore code and conversation";
  assert.ok(restoreChoice(both, ["enter"]));
  both.items[0].text = "1. Restore code";
  assert.equal(restoreChoice(both, ["enter"]), null);
});

test("matching quote (… and hc wrapper): hides that message and what follows, one note, one restore, ctx unknown", () => {
  const s = fresh();
  assert.equal(s.usage.b.ctx, 108000);
  const r = applyLocalRewind(s, "b", "please add a footer to the landing page", Date.now());
  assert.equal(r.matched, true);
  assert.deepEqual(keys(s).filter((k) => k !== "e1" && k !== "e2" && !k.startsWith("rwl")), []);
  assert.equal(s.rows.filter((r) => r.text?.startsWith("— rewound to")).length, 1);
  assert.deepEqual(s.restore, [{ agent: "b", text: "please add a footer to the landing page and keep the old colours", seq: 6.5 }]);
  assert.equal(s.usage.b.ctx, null); assert.equal(s.usage.b.model, "claude-opus-5-5");
  // events newer than the rewind still show, and usage sets the % again
  applyPoll(s, { events: [ev(7, "user_msg", { text: "next" }), ev(8, "usage", { model: "claude-opus-5-5", ctx: 5000 })], seq: 8 }, 0);
  assert.ok(s.rows.some((x) => x.key === "e7"));
  assert.equal(s.usage.b.ctx, 5000);
});

test("no match: the note only, feed unchanged", () => {
  const s = fresh();
  const before = keys(s);
  assert.equal(applyLocalRewind(s, "b", "something never said", 0).matched, false);
  assert.equal(applyLocalRewind(s, "b", "", 0).matched, false);
  assert.deepEqual(keys(s).filter((k) => before.includes(k)), before);
  assert.equal(s.rows.filter((r) => /could not find that message/.test(r.text || "")).length, 2);
  assert.deepEqual(s.restore, []);
});

test("the collector's own rewind event for the same point adds no second note or restore", () => {
  const s = fresh();
  applyLocalRewind(s, "b", "please add a footer to the landing page", Date.now());
  s.restore.splice(0);
  applyPoll(s, { events: [ev(7, "rewind", { to_ts: T(2) })], seq: 7 }, Date.now());
  assert.equal(s.rows.filter((r) => r.type === "note" && /rewound to/.test(r.text)).length, 1);
  assert.deepEqual(s.restore, []);
  assert.equal(s.usage.b.ctx, null);
});

test("replay keeps the hidden rows hidden and the % unknown", () => {
  const s = fresh();
  applyLocalRewind(s, "b", "please add a footer to the landing page", Date.now());
  const s2 = createStore(); s2.rewinds = JSON.parse(JSON.stringify(s.rewinds));
  applyPoll(s2, { events: LOG, seq: 6 }, 0, { history: true });
  assert.deepEqual(keys(s2), ["e1", "e2"]);
  assert.equal(s2.usage.b?.ctx ?? null, null); // the older usage events do not bring the stale % back
  applyPoll(s2, { events: [ev(7, "reply", { text: "later" })], seq: 7 }, 0);
  assert.ok(s2.rows.some((r) => r.key === "e7"));
});

test("a collector rewind event alone sets ctx to null; a later usage sets it again", () => {
  const s = fresh();
  applyPoll(s, { events: [ev(7, "rewind", { to_ts: T(2) })], seq: 7 }, Date.now());
  assert.equal(s.usage.b.ctx, null);
  applyPoll(s, { events: [ev(8, "usage", { model: "claude-opus-5-5", ctx: 9000 })], seq: 8 }, 0);
  assert.equal(s.usage.b.ctx, 9000);
});

import { clearAllFeed } from "./store.js";
import { planClearAll, skipReason, newRun, settle, runSettled, typedNames, summaryText, forceSettle, rosterSig } from "./clearall.js";

test("clear all plan, skip reasons, run settling and summary", () => {
  const roster = [{ name: "bolt", addr: "t1" }, { name: "bolt_helper1", addr: "t2" }, { name: "ghost" }, { name: "dup", addr: "t1" }];
  const plan = planClearAll(roster);
  assert.deepEqual(plan.targets, [{ name: "bolt", addr: "t1" }, { name: "bolt_helper1", addr: "t2" }]);
  assert.deepEqual(plan.skipped, [{ name: "ghost", reason: "no address yet" }]);
  assert.equal(skipReason("not sent: bolt is busy"), "busy");
  assert.equal(skipReason('not sent: bolt has unsent text in its terminal'), "text on its input line");
  assert.equal(skipReason("not sent: can't see bolt's input line"), "input line not visible");
  assert.equal(skipReason("not sent: bolt is gone"), "gone");
  assert.equal(skipReason("not sent: bolt still has a command in flight"), "command in flight");
  const run = newRun(plan);
  assert.equal(runSettled(run), false);
  assert.equal(settle(run, plan.targets[0], { typed: true }), true);
  assert.equal(settle(run, plan.targets[0], { typed: true }), false); // once per agent
  settle(run, plan.targets[1], { skip: "busy" });
  assert.equal(runSettled(run), true);
  assert.deepEqual(typedNames(run), ["bolt"]);
  assert.equal(summaryText(1, run.skipped), "cleared 1 agent · skipped: Ghost (no address yet), Bolt_helper1 (busy)");
  assert.equal(summaryText(3, []), "cleared 3 agents");
});

test("clearAllFeed: skipped agents stay, the rest goes, and a replay agrees", () => {
  const mk = (seq, type, agent, extra = {}) => ({ seq, type, agent, addr: "t" + agent, ts: T(seq), ...extra });
  const evs = [mk(1, "reply", "a"), mk(2, "reply", "b"), mk(3, "user_msg", "all", { text: "to everyone" }), mk(4, "a2a", "a", { to: "b", to_known: true })];
  const s = createStore();
  applyPoll(s, { events: evs, seq: 4 }, 0, { history: true });
  s.unread.a = 2;
  clearAllFeed(s, ["b"]);
  assert.deepEqual(s.rows.map((r) => r.key), ["e2"]);
  assert.deepEqual(s.unread, {});
  assert.equal(s.globalCutoff, 4);
  applyPoll(s, { events: [mk(5, "reply", "a")], seq: 5 }, 0);
  assert.deepEqual(s.rows.map((r) => r.key), ["e2", "e5"]);
  const s2 = createStore(); s2.globalCutoff = 4; s2.globalKeep = ["b"];
  applyPoll(s2, { events: [...evs, mk(5, "reply", "a")], seq: 5 }, 0, { history: true });
  assert.deepEqual(s2.rows.map((r) => r.key), ["e2", "e5"]);
  const s3 = createStore(); s3.globalCutoff = 99;
  applyPoll(s3, { events: [mk(1, "reply", "a")], seq: 1 }, 0); // the log was reset
  assert.equal(s3.globalCutoff, 0);
});

test("clear all: watchdog force-settles the rest, late reports are ignored, one finish", () => {
  const plan = planClearAll([{ name: "a", addr: "t1" }, { name: "b", addr: "t2" }, { name: "c", addr: "t3" }]);
  const run = newRun(plan);
  settle(run, plan.targets[0], { typed: true });
  assert.equal(runSettled(run), false); // a path that never reports
  assert.equal(forceSettle(run, plan.targets), 2);
  assert.equal(runSettled(run), true);
  assert.deepEqual(run.skipped, [{ name: "b", reason: "timed out" }, { name: "c", reason: "timed out" }]);
  assert.equal(settle(run, plan.targets[1], { typed: true }), false); // the late report changes nothing
  assert.deepEqual(typedNames(run), ["a"]);
  assert.equal(forceSettle(run, plan.targets), 0);
});
test("clear all: nothing typed reads 'nothing cleared'; the roster signature freezes the agent set", () => {
  assert.equal(summaryText(0, [{ name: "bolt", reason: "busy" }]), "nothing cleared · skipped: Bolt (busy)");
  const r = [{ name: "b", addr: "t2" }, { name: "a", addr: "t1" }];
  assert.equal(rosterSig(r), rosterSig([...r].reverse()));
  assert.notEqual(rosterSig(r), rosterSig([...r, { name: "c", addr: "t3" }]));
  assert.notEqual(rosterSig(r), rosterSig([r[0]]));
});
