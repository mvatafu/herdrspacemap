import test from "node:test";
import assert from "node:assert/strict";
import { displayName, displayText } from "./displayname.js";
import { planSend } from "./send.js";

test("displayName: first character up, the rest unchanged", () => {
  assert.equal(displayName("bolt"), "Bolt");
  assert.equal(displayName("bolt_helper1"), "Bolt_helper1");
  assert.equal(displayName("fern"), "Fern");
  assert.equal(displayName("Already"), "Already");
  assert.equal(displayName("mixedCase"), "MixedCase");
  assert.equal(displayName(""), "");
  assert.equal(displayName(undefined), "");
});
test("displayText: whole names in a sentence, not @mentions, longest name first", () => {
  const names = ["bolt", "bolt_helper1", "wasp"];
  assert.equal(displayText("not sent: bolt is busy", names), "not sent: Bolt is busy");
  assert.equal(displayText("typed /clear into bolt_helper1's terminal", names), "typed /clear into Bolt_helper1's terminal");
  assert.equal(displayText('no agent "@bolt"', names), 'no agent "@bolt"');
  assert.equal(displayText("unbolted wasp", names), "unbolted Wasp");
  assert.equal(displayText("plain", names), "plain");
  assert.equal(displayText("x", []), "x");
});
test("an @Bolt mention still resolves to bolt", () => {
  const roster = [{ name: "bolt", addr: "t1", status: "idle" }, { name: "wasp", addr: "t2", status: "idle" }];
  const p = planSend("@Bolt hello", roster, "wasp");
  assert.deepEqual(p.targets.map((t) => t.name), ["bolt"]);
  assert.equal(p.text, "hello");
});

test("displayText leaves paths, file names, backticks and quotes alone", () => {
  const names = ["bolt", "wasp"];
  assert.equal(displayText("cat bolt.py", names), "cat bolt.py");
  assert.equal(displayText("run ./bolt/x now", names), "run ./bolt/x now");
  assert.equal(displayText("see src/bolt and wasp.js", names), "see src/bolt and wasp.js");
  assert.equal(displayText("rewound bolt: gone", names), "rewound Bolt: gone");
  assert.equal(displayText("you ran `ls bolt` in bolt's folder", names), "you ran `ls bolt` in Bolt's folder");
  assert.equal(displayText('bolt has text on its input line: "ask bolt now"', names), 'Bolt has text on its input line: "ask bolt now"');
  assert.equal(displayText("wasp. bolt, and bolt.", names), "Wasp. Bolt, and Bolt.");
  // the cache follows the names
  assert.equal(displayText("bolt", ["other"]), "bolt");
  assert.equal(displayText("bolt", ["bolt"]), "Bolt");
});

test("displayText cache: several name sets alternate correctly", () => {
  for (let i = 0; i < 20; i++) {
    assert.equal(displayText("a x", ["a"]), "A x");
    assert.equal(displayText("a x", ["x"]), "a X");
    assert.equal(displayText("a x", ["n" + i]), "a x");
  }
});

import { replyTail } from "./displayname.js";
import { createStore, applyPoll, rowsFor } from "./store.js";
import { groupSteps } from "./steps.js";
test("replyTail: re part only when the reply answers another agent", () => {
  assert.equal(replyTail(undefined), " → you");
  assert.equal(replyTail(""), " → you");
  assert.equal(replyTail("bolt_helper1"), " → you · re Bolt_helper1");
});
test("re survives applyPoll, replay, unread and steps grouping", () => {
  const ts = (s) => new Date(2026, 0, 1, 0, 0, s).toISOString();
  const evs = [
    { seq: 1, type: "a2a", agent: "bolt_helper1", to: "bolt", to_known: true, ts: ts(1), text: "status?" },
    { seq: 2, type: "action", id: "x", agent: "bolt", addr: "t1", ts: ts(2), kind: "shell", label: "ls", status: "ok" },
    { seq: 3, type: "reply", agent: "bolt", addr: "t1", ts: ts(3), text: "all fine", re: "bolt_helper1" },
    { seq: 4, type: "reply", agent: "bolt", addr: "t1", ts: ts(4), text: "person answer" },
  ];
  const s = createStore();
  applyPoll(s, { events: evs, seq: 4 }, 0);
  const replies = rowsFor(s, "all").filter((r) => r.type === "reply");
  assert.equal(replies[0].re, "bolt_helper1");
  assert.equal(replies[1].re, undefined);
  assert.equal(s.unread.bolt, 2); // like any reply
  assert.equal(rowsFor(s, "a2a").length, 1);
  const h = createStore();
  applyPoll(h, { events: evs, seq: 4 }, 0, { history: true });
  assert.equal(h.rows.find((r) => r.key === "e3").re, "bolt_helper1");
  assert.equal(h.unread.bolt ?? 0, 0); // replay adds no unread
  // a reply to a note folds its steps like any reply when the turn began with a person send
  const rows = [{ key: "u", type: "user_msg", agent: "bolt", addr: "t1", ts: ts(0) }, { key: "a", type: "action", id: "x", agent: "bolt", addr: "t1", ts: ts(2), kind: "shell", label: "ls", status: "ok" }, { key: "r", type: "reply", agent: "bolt", addr: "t1", ts: ts(3), re: "bolt_helper1" }];
  const g = groupSteps(rows);
  assert.deepEqual(g.map((x) => x.type), ["user_msg", "steps", "reply"]);
  assert.equal(g[2].re, "bolt_helper1");
});

test("a reply to another agent's note folds the steps of that turn", () => {
  const ts = (s) => new Date(2026, 0, 1, 0, 0, s).toISOString();
  const rows = [
    { key: "n", type: "a2a", agent: "bolt_helper1", to: "bolt", to_known: true, ts: ts(1), text: "status?" },
    { key: "a", type: "action", id: "x", agent: "bolt", addr: "t1", ts: ts(2), kind: "shell", label: "ls", status: "ok" },
    { key: "r", type: "reply", agent: "bolt", addr: "t1", ts: ts(3), re: "bolt_helper1" },
    { key: "a2", type: "action", id: "y", agent: "bolt", addr: "t1", ts: ts(9), kind: "shell", label: "pwd", status: "ok" },
  ];
  assert.deepEqual(groupSteps(rows).map((x) => x.key), ["n", "str", "r", "a2"]); // the steps group key is "st" + the reply key
});
