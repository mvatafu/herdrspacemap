import test from "node:test";
import assert from "node:assert/strict";
import { buildSendArgv, sendError, skippedLine, cycleNext, planSend, slashKeys, keysArgv, inputState, draftCheck, lineHint, shellOutcome, shellExecTimeout, inFlight, planLine, shellArgv, parseCwd, capOutput, shellRowText } from "./send.js";

test("body is one argv element, untouched, no quoting", () => {
  const body = `a "b" 'c' $(rm -rf ~) \`x\` ; | & * \\n\n  line2  --json`;
  const argv = buildSendArgv("devbox", "t7a", body);
  assert.deepEqual(argv, ["send", "devbox/t7a", body, "--json"]);
  assert.equal(argv.length, 4);
  assert.equal(argv[2], body);
  assert.deepEqual(buildSendArgv(null, "t7", "hi"), ["send", "t7", "hi", "--json"]);
});
test("error from JSON stderr, else first line", () => {
  assert.equal(sendError('{"error":{"message":"agent is blocked"}}\n'), "agent is blocked");
  assert.equal(sendError("\n  boom happened\nsecond"), "boom happened");
  assert.equal(sendError('{"error":{}}'), '{"error":{}}');
  assert.equal(sendError("{not json\nx"), "{not json");
  assert.equal(sendError(""), "");
  assert.equal(sendError(undefined), "");
});
test("skipped line", () => {
  assert.equal(skippedLine(["a", "b"]), "skipped (blocked): a, b");
  assert.equal(skippedLine([]), "");
});
test("tab cycle: map order only, never an all choice; nothing selected starts at the first", () => {
  const n = ["bolt", "fern", "wasp"];
  assert.equal(cycleNext(n, null), "bolt");
  assert.equal(cycleNext(n, "bolt"), "fern");
  assert.equal(cycleNext(n, "wasp"), "bolt");
  assert.equal(cycleNext(n, "gone"), "bolt");
  assert.equal(cycleNext([], null), null);
});
test("planSend: with nothing selected a plain message is refused; @name still works", () => {
  const r = [{ name: "a", status: "idle" }, { name: "b", status: "blocked" }, { name: "c", status: "working" }];
  const p = planSend("hi", r, null);
  assert.deepEqual([p.recipients, p.refused], [[], "not sent: pick an agent first (@name or Tab)"]);
  assert.deepEqual(planSend("hi", r, "c").recipients, ["c"]);
  assert.deepEqual(planSend("@b yo", r, null).recipients, ["b"]);
  assert.deepEqual(planSend("  ", r, null).recipients, []);
});
test("planSend: @all is refused, never sent to everyone", () => {
  const r = [{ name: "a", addr: "t1", status: "idle" }, { name: "b", addr: "t2", status: "idle" }];
  for (const sel of ["a", null]) {
    const p = planSend("@all hi", r, sel);
    assert.deepEqual(p.recipients, []);
    assert.deepEqual(p.targets, []);
    assert.equal(p.refused, "not sent: messages go to one agent, there is no @all");
  }
});
test("planSend: unresolved tags are refused, never sent to the selected agent", () => {
  const r = [{ name: "bolt", status: "idle" }, { name: "bolt_helper1", status: "idle" }, { name: "wasp", status: "idle" }];
  for (const sel of ["wasp", null]) {
    const u = planSend("@nobody hi", r, sel);
    assert.deepEqual(u.recipients, []);
    assert.equal(u.refused, 'not sent: no agent "@nobody"');
    const a = planSend("@bol hi", r, sel);
    assert.deepEqual(a.recipients, []);
    assert.equal(a.refused, 'not sent: "@bol" matches bolt, bolt_helper1');
  }
});
test("planSend: tagged flag only when a tag named the recipient", () => {
  const r = [{ name: "bolt", status: "idle" }, { name: "wasp", status: "idle" }];
  assert.equal(planSend("@wasp hi", r, "bolt").tagged, true);
  assert.equal(planSend("hi", r, "bolt").tagged, false);
});
test("an agent named all is an ordinary agent", () => {
  const r = [{ name: "all", addr: "t1", status: "idle" }, { name: "b", addr: "t2", status: "idle" }];
  assert.deepEqual(planSend("hi", r, "all").recipients, ["all"]);
  assert.deepEqual(cycleNext(["all", "b"], "all"), "b");
});
test("planSend: duplicate names are refused, never guessed", () => {
  const r = [{ name: "x", addr: "t1", status: "idle" }, { name: "x", addr: "t2", status: "idle" }, { name: "y", addr: "t3", status: "idle" }];
  const note = "not sent: ambiguous target (two agents named x)";
  for (const [text, sel] of [["hi", "x"], ["@x hi", "y"], ["@X hi", null]]) {
    const p = planSend(text, r, sel);
    assert.deepEqual(p.recipients, [], text);
    assert.equal(p.refused, note, text);
  }
  assert.deepEqual(planSend("hi", r, "y").recipients, ["y"]);
  assert.deepEqual(planSend("@y hi", r, "x").recipients, ["y"]);
});
test("planSend: a selected agent that left the roster is gone, not sent", () => {
  const r = [{ name: "a", addr: "t1", status: "idle" }];
  const p = planSend("hi", r, "ghost");
  assert.deepEqual(p.recipients, []);
  assert.equal(p.refused, "not sent: ghost is gone");
  assert.deepEqual(planSend("@a hi", r, "ghost").recipients, ["a"]);
});
test("planSend: targets carry addrs", () => {
  assert.deepEqual(planSend("@b yo", [{ name: "a", addr: "t1", status: "idle" }, { name: "b", addr: "t2", status: "idle" }], "a").targets, [{ name: "b", addr: "t2" }]);
  assert.deepEqual(planSend("hi", [{ name: "a", addr: "t1", status: "idle" }], "a").targets, [{ name: "a", addr: "t1" }]);
});

const R = [
  { name: "a", addr: "t1", status: "idle" }, { name: "b", addr: "t2", status: "working" },
  { name: "c", addr: "t3", status: "blocked" }, { name: "d", addr: "t4", status: "idle" },
];
test("slashKeys: letters, digits, space and the allowed punctuation map to hc key names", () => {
  assert.deepEqual(slashKeys("/cost"), { keys: ["/", "c", "o", "s", "t"] });
  assert.deepEqual(slashKeys("/model Opus-4.5"), { keys: ["/", "m", "o", "d", "e", "l", "space", "O", "p", "u", "s", "-", "4", ".", "5"] });
  assert.deepEqual(slashKeys("/a-b.c,d/e;f=g[h]i`j\\k'l").keys.slice(2, 5), ["-", "b", "."]);
  assert.equal(slashKeys("  /cost  ").keys.join(""), "/cost");
});
test("slashKeys: a character hc cannot type is refused by name", () => {
  for (const ch of "!|><&:+*?(){}$#@%^~\"_") {
    const r = slashKeys("/x" + ch);
    assert.equal(r.keys, undefined, ch);
    assert.equal(r.error, `not sent: hc cannot type "${ch}" in a slash command`);
  }
  assert.match(slashKeys("/é").error, /"é"/);
  assert.match(slashKeys("/a\tb").error, /tab/);
});
test("keysArgv ends with enter", () => {
  assert.deepEqual(keysArgv("devbox", "t5", ["/", "c"]), ["keys", "devbox/t5", "/", "c", "enter"]);
  assert.deepEqual(keysArgv(null, "t5", ["/"]), ["keys", "t5", "/", "enter"]);
});
test("planLine: slash goes to one idle target through keys", () => {
  const p = planLine("/cost", R, "a");
  assert.deepEqual(p, { kind: "slash", target: { name: "a", addr: "t1" }, keys: ["/", "c", "o", "s", "t"] });
  assert.equal(planLine("hi", R, "a").kind, "chat");
  assert.equal(planLine("@d hi /cost", R, "a").kind, "chat");
});
test("planLine: slash refusals send nothing", () => {
  assert.equal(planLine("/cost", R, null).error, "not sent: a slash command goes to one agent, pick one first");
  assert.equal(planLine("/cost", R, "b").error, "not sent: b is busy");
  assert.equal(planLine("/cost", R, "c").error, "not sent: c is busy");
  assert.equal(planLine("/cost", R, "zz").error, "not sent: zz is gone");
  assert.equal(planLine("/co$t", R, "a").error, 'not sent: hc cannot type "$" in a slash command');
  const dup = [...R, { name: "a", addr: "t9", status: "idle" }];
  assert.match(planLine("/cost", dup, "a").error, /ambiguous/);
});
test("planLine: ! runs a shell command on one target, busy or not", () => {
  assert.deepEqual(planLine("!ls -la | head", R, "b"), { kind: "shell", target: { name: "b", addr: "t2" }, cmd: "ls -la | head" });
  assert.deepEqual(planLine("!  pwd ", R, "a").cmd, "pwd");
  assert.equal(planLine("!", R, "a").error, "not run: no command after !");
  assert.equal(planLine("!ls", R, null).error, "not run: ! runs in one agent's folder, pick one first");
  assert.equal(planLine("!ls", R, "zz").error, "not run: zz is gone");
});
test("shellScript/shellArgv: cwd and command are positional args, stderr merged", () => {
  const full = shellArgv("/w/proj", "echo $HOME; ls 'x'", true);
  assert.deepEqual(full.slice(0, 5), ["timeout", "-k", "2", "30", "sh"]);
  const argv = full.slice(4);
  assert.equal(argv[0], "sh");
  assert.equal(argv[1], "-c");
  assert.deepEqual(argv.slice(3), ["sh", "/w/proj", "echo $HOME; ls 'x'"]);
  assert.match(argv[2], /cd -- "\$1"/);
  assert.match(argv[2], /2>&1/);
  assert.ok(!argv[2].includes("echo $HOME"));
});
test("shellArgv locally has no timeout binary; exec's own timeout is the limit", () => {
  const argv = shellArgv("/w/proj", "ls", false);
  assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
  assert.deepEqual(argv.slice(3), ["sh", "/w/proj", "ls"]);
  assert.ok(!argv.includes("timeout"));
  assert.deepEqual(shellArgv("/w/proj", "ls"), argv);
  assert.equal(shellExecTimeout(false), 30000);
  assert.equal(shellExecTimeout(true), 40000);
});
test("inFlight guard: one send per addr until released", () => {
  const g = new Set();
  assert.equal(inFlight(g, "t1"), true);
  assert.equal(inFlight(g, "t1"), false);
  assert.equal(inFlight(g, "t2"), true);
  g.delete("t1");
  assert.equal(inFlight(g, "t1"), true);
});
test("parseCwd reads .cwd from hc get json", () => {
  assert.equal(parseCwd('{"cwd":"/w/proj","x":1}'), "/w/proj");
  assert.equal(parseCwd('{"terminal":{"cwd":"/w/p2"}}'), "/w/p2");
  assert.equal(parseCwd("nope"), "");
  assert.equal(parseCwd('{"cwd":""}'), "");
});
test("capOutput keeps the last 200 lines and 32 KB", () => {
  assert.equal(capOutput("a\nb\n"), "a\nb");
  const many = Array.from({ length: 300 }, (_, i) => "l" + i).join("\n");
  const c = capOutput(many);
  assert.equal(c.split("\n").length, 201);
  assert.equal(c.split("\n")[0], "…(earlier output cut)");
  assert.equal(c.split("\n").pop(), "l299");
  const big = "x".repeat(40000) + "\nend";
  const b = capOutput(big);
  assert.ok(Buffer.byteLength(b) <= 32 * 1024 + 40);
  assert.ok(b.endsWith("end"));
  assert.ok(b.startsWith("…(earlier output cut)"));
  assert.equal(capOutput(""), "");
});
test("shellRowText: header names the folder, exit code and that the agent got nothing", () => {
  assert.equal(shellRowText({ cmd: "ls", name: "a", state: "running" }), "you are running `ls` in a's folder…");
  assert.equal(shellRowText({ cmd: "ls", name: "a", state: "done", code: 0 }), "you ran `ls` in a's folder, exit 0 (not sent to the agent)");
  assert.equal(shellRowText({ cmd: "ls", name: "a", state: "done", code: 2 }), "you ran `ls` in a's folder, exit 2 (not sent to the agent)");
  assert.equal(shellRowText({ cmd: "sleep 99", name: "a", state: "timeout" }), "you ran `sleep 99` in a's folder, stopped after 30 s (not sent to the agent)");
  assert.equal(shellRowText({ cmd: "ls", name: "a", state: "failed", error: "no such folder" }), "could not run `ls` in a's folder: no such folder (not sent to the agent)");
});

test("planLine: a tagged / or ! line goes to that one agent, never to hc send", () => {
  assert.deepEqual(planLine("@d /cost", R, "a"), { kind: "slash", target: { name: "d", addr: "t4" }, keys: ["/", "c", "o", "s", "t"] });
  assert.equal(planLine("@D /cost", R, null).kind, "slash");
  assert.deepEqual(planLine("@d !rm -rf build", R, "a"), { kind: "shell", target: { name: "d", addr: "t4" }, cmd: "rm -rf build" });
  assert.equal(planLine("@d/cost", R, "a").kind, "slash");
});
test("planLine: tagged / or ! refusals", () => {
  assert.equal(planLine("@all /cost", R, "a").error, "not sent: a slash command goes to one agent, pick one first");
  assert.equal(planLine("@all !ls", R, "a").error, "not run: ! runs in one agent's folder, pick one first");
  assert.match(planLine("@a @d /cost", R, "a").error, /one agent/);
  assert.equal(planLine("@zz /cost", R, "a").error, 'not sent: no agent "@zz"');
  assert.equal(planLine("@b /cost", R, "a").error, "not sent: b is busy");
  assert.equal(planLine("@b !ls", R, "a").kind, "shell");
  const s = [{ name: "bob", addr: "t1", status: "idle" }, { name: "bobby", addr: "t2", status: "idle" }];
  assert.equal(planLine("@bo !ls", s, "bob").error, 'not run: "@bo" matches bob, bobby');
  assert.equal(planLine("@bob !ls", s, "bobby").target.addr, "t1");
  const dup = [...R, { name: "d", addr: "t9", status: "idle" }];
  assert.match(planLine("@d !ls", dup, "a").error, /ambiguous/);
  assert.equal(planLine("@d hi", R, "a").kind, "chat");
});
test("inputState: the last line starting with the prompt mark", () => {
  const scr = (...l) => l.join("\n");
  assert.equal(inputState(scr("old", "❯ earlier message", "reply", "❯ ")), "empty");
  assert.equal(inputState(scr("❯ earlier", "x", "❯   ")), "empty");
  assert.equal(inputState(scr("x", "❯ half typed")), "draft");
  assert.equal(inputState(scr("│ ❯ half typed   │")), "draft");
  assert.equal(inputState(scr("╭──╮", "│ ❯           │", "╰──╯")), "empty");
  assert.equal(inputState(scr("no prompt here", "text")), "none");
  assert.equal(inputState(""), "none");
  assert.equal(inputState(undefined), "none");
});
test("draftCheck: refuses a draft or an unseen input line", () => {
  assert.deepEqual(draftCheck("a", "❯ "), {});
  assert.equal(draftCheck("a", "❯ draft").error, "not sent: a has unsent text in its terminal");
  assert.equal(draftCheck("a", "nothing").error, "not sent: can't see a's input line");
});
test("lineHint: what Enter will do with / and ! lines", () => {
  assert.equal(lineHint("/cost", R, "a"), "types /cost into a");
  assert.equal(lineHint("@d /cost", R, "a"), "types /cost into d");
  assert.equal(lineHint("!ls", R, "a"), "runs on a's machine, not sent to the agent");
  assert.equal(lineHint("hi", R, "a"), "");
  assert.equal(lineHint("/cost", R, null), "");
  assert.equal(lineHint("", R, "a"), "");
});
test("shellOutcome: 124 is a timeout; 137 only when it ran the full limit", () => {
  assert.equal(shellOutcome({ code: 124 }, 100), "timeout");
  assert.equal(shellOutcome({ code: 137 }, 31000), "timeout");
  assert.equal(shellOutcome({ code: 137 }, 2000), "done");
  assert.equal(shellOutcome({ code: 0 }, 99999), "done");
  assert.equal(shellOutcome({ code: 2 }, 31000), "done");
});
test("capOutput cuts by UTF-8 bytes without splitting a character", () => {
  const b = capOutput("é".repeat(20000) + "\nend");
  assert.ok(Buffer.byteLength(b) <= 32 * 1024 + 40);
  assert.ok(!b.includes("\ufffd"));
  assert.ok(b.endsWith("end"));
  assert.ok(b.startsWith("…(earlier output cut)"));
  const e = capOutput("😀".repeat(9000));
  assert.ok(!e.includes("\ufffd"));
  assert.ok(Buffer.byteLength(e) <= 32 * 1024 + 40);
});
