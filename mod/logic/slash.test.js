import test from "node:test";
import assert from "node:assert/strict";
import { suggestions, rank, allCommands, onKey, move, mergeCommands, pruneCommands, BUILTINS } from "./slash.js";

test("prefix before substring, max 8", () => {
  const names = suggestions("/c", []).map((i) => i.name);
  assert.ok(names.length > 3 && names.length <= 8);
  assert.ok(names[0].startsWith("c"));
  const r = rank(allCommands([]), "mp").map((i) => i.name);
  assert.ok(r.includes("compact") && r.includes("terminal-setup") === false);
  const ord = rank(allCommands([]), "co").map((i) => i.name);
  assert.ok(ord.indexOf("compact") < ord.indexOf("memory") || !ord.includes("memory"));
  assert.equal(suggestions("/", []).length, 8);
});
test("completion text and customs", () => {
  assert.equal(suggestions("/mod", [])[0].text, "/model ");
  const c = [{ name: "deploy", desc: "ship it", src: "project" }, { name: "clear", desc: "mine", src: "user" }];
  const s = suggestions("/de", c);
  assert.equal(s[0].name, "deploy"); assert.equal(s[0].src, "project");
  assert.equal(allCommands(c).filter((i) => i.name === "clear").length, 1);
  assert.equal(allCommands(c).find((i) => i.name === "clear").desc, "mine");
});
test("no list for chat, @name, !shell, or text after args", () => {
  for (const t of ["hello", "@b /cost", "!ls", "/cost now", " /c", ""]) assert.deepEqual(suggestions(t, []), []);
});
test("/model second level", () => {
  assert.deepEqual(suggestions("/model ", []).map((i) => i.name), ["opus", "sonnet", "haiku", "fable", "default"]);
  assert.equal(suggestions("/model op", [])[0].text, "/model opus ");
});
test("keys", () => {
  const l = suggestions("/c", []);
  assert.deepEqual(onKey("down", 0, l), { idx: 1 });
  assert.deepEqual(onKey("up", 0, l), { idx: l.length - 1 });
  assert.equal(onKey("tab", 2, l).complete, l[2]);
  assert.deepEqual(onKey("escape", 0, l), { close: true });
  assert.equal(onKey("a", 0, l), null);
  assert.equal(onKey("tab", 0, []), null);
  assert.equal(move(0, -1, 3), 2);
});
test("mergeCommands keeps last per addr", () => {
  const a = mergeCommands({}, { t1: [{ name: "x" }] });
  assert.deepEqual(mergeCommands(a, undefined), a);
  assert.deepEqual(Object.keys(mergeCommands(a, { t2: [] })), ["t1", "t2"]);
  assert.ok(BUILTINS.length > 20);
});

test("mergeCommands validates entries", () => {
  const m = mergeCommands({}, { t1: [{ name: "ok:x.y-z", desc: 5 }, { name: "bad name" }, { name: 3 }, null, { name: "a", src: null }] });
  assert.deepEqual(m.t1, [{ name: "ok:x.y-z", desc: "5", src: "" }, { name: "a", desc: "", src: "" }]);
  assert.deepEqual(mergeCommands({ a: [] }, [1]), { a: [] });
  assert.deepEqual(mergeCommands({}, { t1: "nope" }), { t1: [] });
});
test("pruneCommands drops addrs not in the roster", () => {
  const cur = { t1: [], t2: [] };
  assert.deepEqual(Object.keys(pruneCommands(cur, [{ addr: "t1" }])), ["t1"]);
  assert.equal(pruneCommands(cur, [{ addr: "t1" }, { addr: "t2" }]), cur);
});
test("shift-tab is not claimed by the list", () => {
  assert.equal(onKey("shift-tab", 0, suggestions("/", [])), null);
});

import { newSched, wantCmds, triedCmds, gotCmds } from "./cmdsched.js";
test("cmds scheduling: first poll, 60 s, retry no faster than 10 s", () => {
  const st = newSched();
  assert.equal(wantCmds(st, 0), true);
  triedCmds(st, 0);
  assert.equal(wantCmds(st, 5000), false); // in flight / just tried
  assert.equal(wantCmds(st, 10000), true); // failed or lacked commands: retry after 10 s
  triedCmds(st, 10000); gotCmds(st, 10000, true);
  assert.equal(wantCmds(st, 40000), false);
  assert.equal(wantCmds(st, 70000), true);
  triedCmds(st, 70000); gotCmds(st, 70000, false);
  assert.equal(wantCmds(st, 75000), false);
  assert.equal(wantCmds(st, 80000), true);
  assert.equal(wantCmds(newSched(), 1), true); // after a reboot
});
