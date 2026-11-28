import test from "node:test";
import assert from "node:assert/strict";
import { filterChips, resolveFilter, mainAgents, agentFilter, filterAgent } from "./filters.js";
import { createStore, applyPoll, rowsFor, addPending } from "./store.js";

const roster = [
  { name: "wasp", addr: "t1", parent: null },
  { name: "wasp_a", addr: "t2", parent: "t1" },
  { name: "bolt", addr: "t3", parent: null },
];

test("chips: everything, their chat, then main agents only", () => {
  assert.deepEqual(filterChips(roster).map((c) => c.id), ["all", "a2a", "agent:wasp", "agent:bolt"]);
  assert.deepEqual(mainAgents(roster).map((a) => a.name), ["wasp", "bolt"]);
  assert.equal(filterAgent(agentFilter("x")), "x");
  assert.equal(filterAgent("all"), null);
});

test("resolveFilter falls back to all when the agent is gone or a helper", () => {
  assert.equal(resolveFilter("agent:bolt", roster), "agent:bolt");
  assert.equal(resolveFilter("agent:bolt", roster.slice(0, 2)), "all");
  assert.equal(resolveFilter("agent:wasp_a", roster), "all");
  assert.equal(resolveFilter("a2a", []), "a2a");
});

test("rowsFor agent filter: only my conversation with that agent", () => {
  const s = createStore();
  const ev = (seq, type, agent, extra = {}) => ({ seq, type, agent, addr: "t" + agent, ts: "2026-01-01T00:00:0" + seq + "Z", ...extra });
  applyPoll(s, { seq: 6, agents: roster, events: [
    ev(1, "user_msg", "wasp", { text: "hi" }),
    ev(2, "reply", "wasp", { text: "yo" }),
    ev(3, "reply", "wasp_a", { text: "helper reply" }),
    ev(4, "a2a", "wasp", { to: "bolt", to_known: true, text: "x" }),
    ev(5, "action", "wasp", { id: "i", kind: "shell", label: "ls", status: "ok" }),
    ev(6, "reply", "bolt", { text: "other" }),
  ] });
  addPending(s, "wasp", "later");
  const r = rowsFor(s, "agent:wasp");
  assert.deepEqual(r.map((x) => x.type), ["user_msg", "reply", "pending"]);
  assert.ok(r.every((x) => x.agent === "wasp"));
  assert.deepEqual(rowsFor(s, "a2a").map((x) => x.type), ["a2a"]);
});
