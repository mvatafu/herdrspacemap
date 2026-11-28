import { test } from "node:test";
import assert from "node:assert/strict";
import { isMonologue, previewText } from "./monologue.js";

const roster = [{ name: "bolt", addr: "t1" }, { name: "bolt_helper1", addr: "t2", parent: "t1" }, { name: "wasp", addr: "t3" }];

test("isMonologue: a helper's reply answering another agent", () => {
  assert.equal(isMonologue({ type: "reply", agent: "bolt_helper1", re: "bolt" }, roster), true);
  assert.equal(isMonologue({ type: "reply", agent: "bolt_helper1" }, roster), false); // answers a person
  assert.equal(isMonologue({ type: "reply", agent: "wasp", re: "bolt" }, roster), false); // not a helper
  assert.equal(isMonologue({ type: "a2a", agent: "bolt_helper1", re: "bolt" }, roster), false);
  assert.equal(isMonologue({ type: "reply", agent: "gone", re: "bolt" }, roster), false);
});

test("previewText keeps the first lines and says when it cut", () => {
  assert.deepEqual(previewText("a\nb", 3, 100), { text: "a\nb", cut: false });
  assert.deepEqual(previewText("a\n\nb\nc\nd", 3, 100), { text: "a\nb\nc", cut: true }); // blank lines skipped
  const long = "x".repeat(250);
  const p = previewText(long, 3, 100);
  assert.equal(p.cut, true);
  assert.equal(p.text, "x".repeat(100) + "…");
  assert.deepEqual(previewText("", 3, 100), { text: "", cut: false });
});
test("isMonologue: a helper's mid-turn say answering another agent too", () => {
  assert.equal(isMonologue({ type: "say", agent: "bolt_helper1", re: "bolt" }, roster), true);
  assert.equal(isMonologue({ type: "say", agent: "bolt_helper1" }, roster), false);
});
