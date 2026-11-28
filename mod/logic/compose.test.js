import test from "node:test";
import assert from "node:assert/strict";
import { parseCompose, hcAddress } from "./compose.js";

const names = ["bolt", "fern", "wasp", "bolt_helper1", "bolt_helper2", "bolt_helper3", "bolt_helper4"];
const roster = names.map((name, i) => ({ name, addr: "t" + i, status: name === "wasp" ? "blocked" : "idle" }));
const r2 = roster.map((a) => ({ ...a, status: "idle" }));

test("exact name", () => {
  const r = parseCompose("@wasp hi", r2, "bolt");
  assert.deepEqual(r, { recipients: ["wasp"], skipped: [], text: "hi" });
});
test("unique substring", () => {
  assert.deepEqual(parseCompose("@helper2 x", r2, "bolt").recipients, ["bolt_helper2"]);
});
test("ambiguous falls back to selected, text unchanged", () => {
  const r = parseCompose("@helper x", r2, "fern");
  assert.deepEqual(r.recipients, ["fern"]);
  assert.equal(r.text, "@helper x");
});
test("@all is not a recipient: falls back like an unknown tag", () => {
  const r = parseCompose("@all go", roster, "bolt");
  assert.deepEqual(r.recipients, ["bolt"]);
  assert.equal(r.text, "@all go");
  assert.deepEqual(parseCompose("@all go", roster, null).recipients, []);
});
test("no prefix goes to selected; blank has no recipients", () => {
  assert.deepEqual(parseCompose("hello", r2, "bolt").recipients, ["bolt"]);
  assert.deepEqual(parseCompose("  ", r2, "bolt").recipients, []);
});
test("hcAddress", () => {
  assert.equal(hcAddress("devbox", "t7a"), "devbox/t7a");
  assert.equal(hcAddress(null, "t7"), "t7");
});

import { answerKeys, answerHint, answeredText, answerGate } from "./compose.js";

test("answerKeys: question sends the bare digit", () => {
  assert.deepEqual(answerKeys("question", 1, 3), ["2"]);
  assert.deepEqual(answerKeys("question", 0, 3), ["1"]);
});

test("answerKeys: unsupported kinds and bad indexes send nothing", () => {
  assert.deepEqual(answerKeys("plan", 0, 2), []);
  assert.deepEqual(answerKeys("unknown", 0, 0), []);
  assert.deepEqual(answerKeys("question", 3, 3), []);
  assert.deepEqual(answerKeys("question", -1, 3), []);
  assert.deepEqual(answerKeys("question", 1.5, 3), []);
  assert.deepEqual(answerKeys("question", 0, 0), []);
});

test("answer helpers", () => {
  assert.equal(answerHint(1, "bolt"), "sends 2 to bolt");
  assert.equal(answeredText(1, ["Red", "Green"]), "you chose: 2. Green");
});

import { createStore, applyPoll } from "./store.js";

const blockedEv = (seq, extra = {}) => ({ seq, type: "blocked", agent: "bolt", addr: "t4", ts: "2026-01-01T00:00:00Z",
  blocked: { kind: "question", title: "Map test", body: "Which color?", options: ["Red", "Green"], raw: ["x"], ...extra } });
const setup = (events, polledBlocked) => {
  const s = createStore();
  applyPoll(s, { seq: events.at(-1).seq, events, agents: [{ name: "bolt", addr: "t4", status: "blocked", blocked: polledBlocked }] });
  return s;
};
const q = { kind: "question", title: "Map test", options: ["Red", "Green"] };
const live = [{ name: "bolt", addr: "t4", status: "blocked" }];
const last = (s) => s.rows.at(-1);

test("answerGate: happy path", () => {
  const s = setup([blockedEv(1)], q);
  assert.equal(last(s).kind, "question");
  assert.equal(last(s).title, "Map test");
  assert.deepEqual(last(s).options, ["Red", "Green"]);
  assert.deepEqual(answerGate(s, last(s), live), { ok: true, reason: "" });
});

test("answerGate: superseded row and newer row", () => {
  const s = setup([blockedEv(1), blockedEv(2, { title: "Other" })], { ...q, title: "Other" });
  const [old, cur] = s.rows;
  assert.equal(old.superseded, true);
  assert.equal(answerGate(s, old, live).ok, false);
  assert.equal(answerGate(s, cur, live).ok, true);
  old.superseded = false; // even unmarked, a newer row exists
  assert.equal(answerGate(s, old, live).ok, false);
});

test("answerGate: live status, resolved, answered", () => {
  const s = setup([blockedEv(1)], q);
  assert.equal(answerGate(s, last(s), [{ addr: "t4", status: "working" }]).ok, false);
  assert.equal(answerGate(s, last(s), []).ok, false);
  last(s).resolved = true;
  assert.equal(answerGate(s, last(s), live).ok, false);
  last(s).resolved = false;
  last(s).answered = "1. Red";
  assert.equal(answerGate(s, last(s), live).ok, false);
});

test("answerGate: poll's prompt differs", () => {
  for (const p of [{ ...q, kind: "permission" }, { ...q, title: "Else" }, { ...q, options: ["Red"] }, null]) {
    const s = setup([blockedEv(1)], p);
    const g = answerGate(s, last(s), live);
    assert.equal(g.ok, false);
    assert.match(g.reason, /prompt changed/);
  }
});

test("answerGate: name matches but addr differs", () => {
  const s = setup([blockedEv(1)], q);
  assert.equal(answerGate(s, last(s), [{ name: "bolt", addr: "t9", status: "blocked" }]).ok, false);
});

test("answerGate: permission and unknown rows never pass", () => {
  const s = setup([blockedEv(1, { kind: "permission" })], { ...q, kind: "permission" });
  assert.equal(answerGate(s, last(s), live).ok, false);
});

test("answerKeys: permission moves the cursor with arrows from where it is, then enter", () => {
  assert.deepEqual(answerKeys("permission", 0, 2, 0), ["enter"]);
  assert.deepEqual(answerKeys("permission", 1, 2, 0), ["down", "enter"]);
  assert.deepEqual(answerKeys("permission", 0, 3, 2), ["up", "up", "enter"]);
  assert.deepEqual(answerKeys("permission", 0, 2), []);      // cursor unknown: send nothing
  assert.deepEqual(answerKeys("permission", 2, 2, 0), []);
});

test("answerGate: permission prompt", () => {
  const p = { kind: "permission", title: "Do you want to proceed?", body: "git push", options: ["Yes", "No"], cursor: 0 };
  const s = setup([{ seq: 1, type: "blocked", agent: "bolt", addr: "t4", ts: "2026-01-01T00:00:00Z", blocked: { ...p, raw: [] } }], p);
  assert.deepEqual(answerGate(s, last(s), live), { ok: true, reason: "" });
  const moved = setup([{ seq: 1, type: "blocked", agent: "bolt", addr: "t4", ts: "2026-01-01T00:00:00Z", blocked: { ...p, raw: [] } }], { ...p, cursor: 1 });
  assert.equal(answerGate(moved, last(moved), live).ok, false);
});
