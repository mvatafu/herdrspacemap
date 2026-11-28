import { parseCompose, hcAddress } from "./compose.js";

// The argv for `hc`: the body is one element exactly as typed (exec runs no shell).
export function buildSendArgv(machine, addr, body) {
  return ["send", hcAddress(machine, addr), body, "--json"];
}

// hc's stderr -> a short reason: JSON .error.message, otherwise the first non-blank line.
export function sendError(stderr) {
  const s = String(stderr ?? "").trim();
  if (!s) return "";
  try {
    const m = JSON.parse(s)?.error?.message;
    if (typeof m === "string" && m) return m;
  } catch {}
  return s.split("\n").find((l) => l.trim())?.trim() ?? "";
}

export function skippedLine(skipped) {
  return skipped.length ? "skipped (blocked): " + skipped.join(", ") : "";
}

// Tab: the next agent in map order, wrapping. Nothing selected (null) starts at the first. There is no "everyone".
export function cycleNext(names, selected) {
  if (!names.length) return null;
  const i = names.indexOf(selected);
  return names[(i + 1) % names.length];
}

// What Enter does with `text`. -> { recipients, skipped, text, tagged, refused }
// tagged: the text named its recipient with @name (select it); refused: a note, send nothing.
const ambiguous = (name) => `not sent: ambiguous target (two agents named ${name})`;

// Chat plan; planSend adds each recipient's addr (targets) so the send loop never looks up by name.
export function planSend(text, roster, selected) {
  const p = planChat(text, roster, selected);
  if (p.targets) return p;
  return { ...p, targets: p.recipients.map((n) => ({ name: n, addr: roster.find((a) => a.name === n)?.addr })) };
}

function planChat(text, roster, selected) {
  const body = (text || "").trim();
  const tag = /^@(\S+)/.exec(body)?.[1];
  const none = { recipients: [], skipped: [], text: body, tagged: false, refused: "" };
  if (!body) return none;
  if (tag === undefined) {
    if (!selected) return { ...none, refused: "not sent: pick an agent first (@name or Tab)" };
    const n = roster.filter((a) => a.name === selected).length;
    if (n === 0) return { ...none, refused: `not sent: ${selected} is gone` };
    if (n > 1) return { ...none, refused: ambiguous(selected) };
    return { ...none, recipients: [selected] };
  }
  const t0 = tag.toLowerCase();
  if (t0 === "all") return { ...none, targets: [], refused: "not sent: messages go to one agent, there is no @all" };
  const exact = roster.filter((a) => a.name.toLowerCase() === t0);
  if (exact.length > 1 && new Set(exact.map((a) => a.addr)).size > 1) return { ...none, refused: ambiguous(exact[0].name) };
  const r = parseCompose(body, roster, selected);
  if (r.text === body) {
    const t = tag.toLowerCase();
    const subs = roster.filter((a) => a.name.toLowerCase().includes(t)).map((a) => a.name);
    const refused = subs.length > 1 && new Set(subs).size === 1
      ? ambiguous(subs[0])
      : subs.length > 1
      ? `not sent: "@${tag}" matches ${subs.join(", ")}`
      : `not sent: no agent "@${tag}"`;
    return { ...none, refused };
  }
  return { ...r, tagged: true, refused: "" };
}

// ---- slash commands (/cost): typed with `hc keys`, because `hc send` wraps text as chat ----
const KEY_PUNCT = new Set("-.,/;=[]`\\'");
const charName = (ch) => (ch === "\t" ? "tab" : ch === "\n" || ch === "\r" ? "newline" : ch);

// "/cost" -> { keys: ["/","c","o","s","t"] }, or { error } naming the first character hc cannot type.
export function slashKeys(text) {
  const keys = [];
  for (const ch of String(text ?? "").trim()) {
    if (/^[A-Za-z0-9]$/.test(ch) || KEY_PUNCT.has(ch)) keys.push(ch);
    else if (ch === " ") keys.push("space");
    else return { error: `not sent: hc cannot type "${charName(ch)}" in a slash command` };
  }
  return { keys };
}

export function keysArgv(machine, addr, keys) {
  return ["keys", hcAddress(machine, addr), ...keys, "enter"];
}

// The one agent a / or ! line goes to. verb: "sent" | "run" for the refusal wording.
function oneTarget(roster, selected, what, pickHint) {
  const no = (why) => ({ error: `${what}: ${why}` });
  if (!selected) return no(pickHint);
  const hits = roster.filter((a) => a.name === selected);
  if (!hits.length) return no(`${selected} is gone`);
  if (new Set(hits.map((a) => a.addr)).size > 1) return no(`ambiguous target (two agents named ${selected})`);
  return { agent: hits[0] };
}

// "@name" -> the one roster agent, by the chat rules (exact, else unique substring); { error } otherwise.
function resolveTag(roster, tag, what) {
  const no = (why) => ({ error: `${what}: ${why}` });
  const t = tag.toLowerCase();
  const exact = roster.filter((a) => a.name.toLowerCase() === t);
  if (exact.length) {
    if (new Set(exact.map((a) => a.addr)).size > 1) return no(`ambiguous target (two agents named ${exact[0].name})`);
    return { agent: exact[0] };
  }
  const subs = roster.filter((a) => a.name.toLowerCase().includes(t));
  if (subs.length === 1) return { agent: subs[0] };
  if (subs.length > 1) {
    const names = subs.map((a) => a.name);
    return new Set(names).size === 1 ? no(`ambiguous target (two agents named ${names[0]})`) : no(`"@${tag}" matches ${names.join(", ")}`);
  }
  return no(`no agent "@${tag}"`);
}

const SLASH_ALL = "a slash command goes to one agent, pick one first";
const SHELL_ALL = "! runs in one agent's folder, pick one first";

// What Enter does with a line, before chat rules apply. A "/" or "!" line (also after one @name) is
// never chat: it is a slash command or a server command for exactly one agent, or it is refused.
// -> { kind: "chat" } | { kind: "slash", target, keys } | { kind: "shell", target, cmd } | { error }
export function planLine(text, roster, selected) {
  let body = String(text ?? "").trim();
  let tag;
  if (/^@[^\s/!]+\s+@[^\s/!]+(\s+@\S+)*\s*[/!]/.test(body)) {
    const bang = /^(@\S+\s+)+!/.test(body);
    return { error: bang ? "not run: ! goes to one agent, name only one" : "not sent: a slash command goes to one agent, name only one" };
  }
  const m = /^@([^\s/!]+)\s*([/!][\s\S]*)$/.exec(body);
  if (m) { tag = m[1]; body = m[2].trim(); }
  const bang = body.startsWith("!");
  if (!bang && !body.startsWith("/")) return { kind: "chat" };
  const what = bang ? "not run" : "not sent";
  const cmd = bang ? body.slice(1).trim() : "";
  if (bang && !cmd) return { error: "not run: no command after !" };
  let t;
  if (tag === undefined) t = oneTarget(roster, selected, what, bang ? SHELL_ALL : SLASH_ALL);
  else if (tag.toLowerCase() === "all") return { error: `${what}: ${bang ? SHELL_ALL : SLASH_ALL}` };
  else t = resolveTag(roster, tag, what);
  if (t.error) return t;
  const target = { name: t.agent.name, addr: t.agent.addr };
  if (bang) return { kind: "shell", target, cmd };
  if (t.agent.status === "working" || t.agent.status === "blocked") return { error: `not sent: ${t.agent.name} is busy` };
  const k = slashKeys(body);
  if (k.error) return k;
  return { kind: "slash", target, keys: k.keys };
}

// The composer's hint under the input: what this line will do when it is a / or ! line.
export function lineHint(text, roster, selected) {
  const p = planLine(text, roster, selected);
  const body = String(text ?? "").trim().replace(/^@\S+\s*(?=[/!])/, "");
  if (p.kind === "slash") return `types ${body} into ${p.target.name}`;
  if (p.kind === "shell") return `runs on ${p.target.name}'s machine, not sent to the agent`;
  return "";
}

// The agent's own input line on `hc read` output: the last line starting with the prompt mark
// (a box border before it is allowed). -> "empty" | "draft" | "none" (no such line).
export function inputState(screen) {
  const lines = String(screen ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*[│|]?\s*❯(.*)$/.exec(lines[i]);
    if (m) return m[1].replace(/[│|\s]+$/, "").trim() ? "draft" : "empty";
  }
  return "none";
}

// The text on the agent's input line ("" when empty or not found).
export function inputText(screen) {
  const lines = String(screen ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*[│|]?\s*❯(.*)$/.exec(lines[i]);
    if (m) return m[1].replace(/[│|\s]+$/, "").trim();
  }
  return "";
}

// {} when typing is safe, else { error } (a draft also carries its `line` text). Fails closed.
export function draftCheck(name, screen) {
  const st = inputState(screen);
  if (st === "empty") return {};
  if (st === "draft") return { error: `not sent: ${name} has unsent text in its terminal`, line: inputText(screen) };
  return { error: `not sent: can't see ${name}'s input line` };
}

// ---- ! shell command, run in the agent's folder over exec (never delivered to the agent) ----
export const SHELL_LIMIT_S = 30;
export const SHELL_TIMEOUT_MS = 40000; // exec's own backstop; the server's `timeout` stops it at 30 s
export const OUT_LINES = 200;
export const OUT_BYTES = 32 * 1024;
const CUT = "…(earlier output cut)";

// exec runs no shell: sh gets the folder and the command as positional args (no quoting), stderr merged into stdout.
// remote: GNU `timeout` on the server stops it; locally (stock macOS has none) exec's own timeout does.
export function shellArgv(cwd, cmd, remote = false) {
  return [...(remote ? ["timeout", "-k", "2", String(SHELL_LIMIT_S)] : []), "sh", "-c", 'exec 2>&1\ncd -- "$1" || exit 126\neval "$2"', "sh", cwd, cmd];
}

// exit 124 (timeout) or 137 (killed after -k): the server stopped it at the limit.
export function shellOutcome(r, elapsedMs = 0) {
  return r.code === 124 || (r.code === 137 && elapsedMs >= SHELL_LIMIT_S * 1000) ? "timeout" : "done";
}

export const shellExecTimeout = (remote) => (remote ? SHELL_TIMEOUT_MS : SHELL_LIMIT_S * 1000);

// Claims `key` (an addr) for one send at a time: true when it was free. The caller deletes it when done.
export function inFlight(set, key) {
  if (set.has(key)) return false;
  set.add(key);
  return true;
}

// `hc get <addr> --json` -> the agent's folder ("" when absent).
export function parseCwd(stdout) {
  try {
    const o = JSON.parse(String(stdout ?? ""));
    const c = o?.cwd ?? o?.terminal?.cwd ?? o?.result?.cwd;
    return typeof c === "string" ? c : "";
  } catch {
    return "";
  }
}

// The last 200 lines / 32 KB of output, with a marker when something was cut.
export function capOutput(out) {
  let text = String(out ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (!text) return "";
  let cut = false;
  let l = text.split("\n");
  if (l.length > OUT_LINES) { l = l.slice(-OUT_LINES); cut = true; }
  text = l.join("\n");
  // keep the last OUT_BYTES UTF-8 bytes, whole characters only (no Buffer in the mod runtime)
  const cps = Array.from(text);
  let bytes = 0;
  let i = cps.length;
  while (i > 0) {
    const c = cps[i - 1].codePointAt(0);
    const n = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (bytes + n > OUT_BYTES) break;
    bytes += n;
    i--;
  }
  if (i > 0) { text = cps.slice(i).join(""); cut = true; }
  return cut ? CUT + "\n" + text : text;
}

// The row's headline. state: running | done | timeout | failed.
export function shellRowText({ cmd, name, state, code, error }) {
  const tail = " (not sent to the agent)";
  if (state === "running") return `you are running \`${cmd}\` in ${name}'s folder…`;
  if (state === "timeout") return `you ran \`${cmd}\` in ${name}'s folder, stopped after ${SHELL_LIMIT_S} s${tail}`;
  if (state === "failed") return `could not run \`${cmd}\` in ${name}'s folder: ${error}${tail}`;
  return `you ran \`${cmd}\` in ${name}'s folder, exit ${code}${tail}`;
}
