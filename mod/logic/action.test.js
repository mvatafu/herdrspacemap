import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAction } from "./action.js";
import { createStore, applyPoll, clearAgentFeed, afterCutoff } from "./store.js";
import { prettyJson, prettyCommand, actionDetail } from "./feedfmt.js";

test("normalizeAction maps old mcp events", () => {
  const o = { type: "action", kind: "other", label: "mcp__acme__list_items", id: "1" };
  assert.deepEqual(normalizeAction(o), { type: "action", kind: "mcp", label: "acme list_items", id: "1" });
  assert.equal(normalizeAction({ kind: "other", label: "mcp__a__b__c" }).label, "a b__c");
});
test("normalizeAction leaves others alone", () => {
  for (const e of [{ kind: "other", label: "mcp__x" }, { kind: "shell", label: "mcp__a__b" }, { kind: "mcp", label: "acme list_items" }, { kind: "other", label: "Read" }, { kind: "other", label: "mcp____t" }]) {
    assert.equal(normalizeAction(e), e);
  }
});
test("store normalizes actions on the way in", () => {
  const s = createStore();
  applyPoll(s, { seq: 1, events: [{ seq: 1, type: "action", agent: "a", addr: "t", ts: "2026-01-01T00:00:00Z", id: "x", kind: "other", label: "mcp__s__t", status: "ok" }], agents: [] });
  assert.equal(s.rows[0].kind, "mcp");
  assert.equal(s.rows[0].label, "s t");
});

const ev = (seq, type, extra = {}) => ({ seq, type, agent: "a", addr: "t", ts: "2026-01-01T00:00:00Z", ...extra });
test("afterCutoff is per agent", () => {
  assert.equal(afterCutoff(ev(5, "reply"), { a: 5 }), false);
  assert.equal(afterCutoff(ev(6, "reply"), { a: 5 }), true);
  assert.equal(afterCutoff(ev(1, "reply"), { b: 5 }), true);
  assert.equal(afterCutoff(ev(1, "reply"), {}), true);
  assert.equal(afterCutoff(ev(1, "usage"), { a: 5 }), true);
});
test("clearAgentFeed empties that agent only, keeps roster and usage; replays stay hidden", () => {
  const s = createStore();
  const agents = [{ name: "a", addr: "t", status: "idle", running: [] }];
  applyPoll(s, { seq: 3, events: [ev(1, "reply", { text: "x" }), ev(2, "reply", { agent: "b", text: "y" }), ev(3, "usage", { model: "m", ctx: 5 })], agents }, Date.now(), { history: true });
  s.unread.a = 2;
  assert.equal(clearAgentFeed(s, "a"), 3);
  assert.deepEqual(s.rows.map((r) => r.agent), ["b"]);
  assert.equal(s.unread.a, 0);
  assert.equal(s.usage.a.ctx, 5);
  applyPoll(s, { seq: 4, events: [ev(4, "reply", { text: "new" })], agents });
  assert.equal(s.rows.length, 2);
  const s2 = createStore();
  s2.agentCutoff = { a: 3 };
  applyPoll(s2, { seq: 4, events: [ev(1, "reply"), ev(2, "reply"), ev(3, "usage", { model: "m", ctx: 9 }), ev(4, "reply")], agents });
  assert.equal(s2.rows.length, 1);
  assert.equal(s2.usage.a.ctx, 9);
});

test("prettyJson", () => {
  assert.equal(prettyJson('{"a":1,"b":[1,2]}'), '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
  assert.equal(prettyJson('{"a":1'), '{"a":1');
  assert.equal(prettyJson("42"), "42");
  assert.equal(prettyJson("hello"), "hello");
  assert.equal(prettyJson('"x"'), '"x"');
});
test("prettyCommand: label line then JSON body", () => {
  assert.equal(prettyCommand('acme list\n{"a":1}'), 'acme list\n{\n  "a": 1\n}');
  assert.equal(prettyCommand('acme list\n{"a":'), 'acme list\n{"a":');
  assert.equal(prettyCommand("ls -la\nfoo"), "ls -la\nfoo");
  assert.equal(prettyCommand("[1]"), "[\n  1\n]");
});
test("actionDetail copies what is displayed", () => {
  const d = actionDetail({ label: "s t", full: 's t\n{"q":1}', out_tail: ['{"r":', "2}"] }, null);
  assert.equal(d.command, 's t\n{\n  "q": 1\n}');
  assert.deepEqual(d.lines, ["{", '  "r": 2', "}"]);
  assert.equal(d.copy, d.command + "\n" + d.lines.join("\n"));
  const plain = actionDetail({ label: "ls", out_tail: "a\nb" }, null);
  assert.deepEqual(plain.lines, ["a", "b"]);
});

test("stale cutoff is reset when the server seq is lower", () => {
  const s = createStore();
  s.agentCutoff = { a: 50 };
  applyPoll(s, { seq: 3, events: [ev(1, "reply"), ev(2, "reply"), ev(3, "reply")], agents: [] });
  assert.deepEqual(s.agentCutoff, {});
  assert.equal(s.rows.length, 3);
});
test("clearAgentFeed keeps that agent's rows still running", () => {
  const s = createStore();
  applyPoll(s, { seq: 1, events: [ev(1, "reply")], agents: [] });
  s.rows.push({ key: "n9", type: "note", agent: "a", running: true, text: "running" }, { key: "n8", type: "note", agent: "a", text: "done" });
  clearAgentFeed(s, "a");
  assert.deepEqual(s.rows.map((r) => r.key), ["n9"]);
});
test("end event of an action running at clear time does not come back", () => {
  const s = createStore();
  const a = (seq, status) => ev(seq, "action", { id: "x", kind: "shell", label: "ls", status });
  applyPoll(s, { seq: 1, events: [a(1, "run")], agents: [] });
  clearAgentFeed(s, "a");
  applyPoll(s, { seq: 2, events: [a(2, "ok")], agents: [] });
  assert.equal(s.rows.length, 0);
  assert.equal((s.open.a || []).length, 0);
  assert.equal(s.clearedIds.size, 0);
  applyPoll(s, { seq: 3, events: [ev(3, "action", { id: "y", kind: "shell", label: "pwd", status: "ok" })], agents: [] });
  assert.equal(s.rows.length, 1);
});

import { noOutputText } from "./feedfmt.js";
test("noOutputText: live line count when known, else today's text", () => {
  assert.equal(noOutputText(1), "1 line so far · the text shows when the command ends");
  assert.equal(noOutputText(42), "42 lines so far · the text shows when the command ends");
  for (const v of [0, undefined, null, NaN, "5", -1]) assert.equal(noOutputText(v), "no output yet");
});
test("out_lines of a running entry reaches store.calls", () => {
  const s = createStore();
  applyPoll(s, { seq: 0, events: [], agents: [{ name: "a", addr: "t", status: "working", running: [{ id: "x", kind: "shell", label: "ls", since: "2026-01-01T00:00:00Z", tail: [], out_lines: 7 }] }] });
  assert.equal(s.calls.a[0].out_lines, 7);
});
