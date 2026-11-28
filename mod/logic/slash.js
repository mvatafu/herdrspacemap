// "/" autocomplete for the composer. Pure: text + commands in, ranked suggestions out.
// Plain data, easy to edit: [name, one-line description].
export const BUILTINS = [
  ["model", "Set the AI model"], ["clear", "Clear the conversation and free context"], ["compact", "Summarize the conversation to free context"],
  ["cost", "Show token usage and cost"], ["context", "Show how the context window is used"], ["usage", "Show plan usage and limits"],
  ["status", "Show version, model and account status"], ["config", "Open settings"], ["memory", "Edit CLAUDE.md memory files"],
  ["agents", "Manage subagents"], ["mcp", "Manage MCP servers"], ["permissions", "Manage tool permissions"],
  ["hooks", "Manage hooks"], ["resume", "Resume a past conversation"], ["rewind", "Rewind the conversation or code"],
  ["export", "Export the conversation"], ["review", "Review a pull request"], ["init", "Create a CLAUDE.md for this project"],
  ["help", "Show help and commands"], ["doctor", "Check the installation"], ["add-dir", "Add a working directory"],
  ["plugin", "Manage plugins"], ["ide", "Manage the IDE integration"], ["login", "Sign in"], ["logout", "Sign out"],
  ["exit", "Exit Claude Code"], ["bug", "Report a bug"], ["vim", "Toggle vim editing mode"],
  ["terminal-setup", "Set up terminal key bindings"], ["statusline", "Set up the status line"], ["output-style", "Choose the output style"],
  ["todos", "Show the todo list"], ["release-notes", "Show release notes"],
].map(([name, desc]) => ({ name, desc, src: "" }));

export const MODELS = ["opus", "sonnet", "haiku", "fable", "default"];
export const MAX_ITEMS = 8;

// customs: [{name, desc, src}] of the current @target (none for @all). Built-ins win a name clash only when no custom has it.
export function allCommands(customs) {
  const seen = new Set();
  const out = [];
  for (const c of [...(customs || []), ...BUILTINS]) {
    if (!c || !c.name || seen.has(c.name)) continue;
    seen.add(c.name);
    out.push({ name: c.name, desc: c.desc || "", src: c.src || "" });
  }
  return out;
}

// Prefix matches first, then substring matches, each in list order.
export function rank(items, query, limit = MAX_ITEMS) {
  const q = String(query || "").toLowerCase();
  if (!q) return items.slice(0, limit);
  const pre = items.filter((i) => i.name.toLowerCase().startsWith(q));
  const sub = items.filter((i) => !i.name.toLowerCase().startsWith(q) && i.name.toLowerCase().includes(q));
  return [...pre, ...sub].slice(0, limit);
}

// -> [{ name, desc, src, text }] where `text` is what the input becomes on completion. [] = no list.
export function suggestions(text, customs, limit = MAX_ITEMS) {
  const v = String(text ?? "");
  const m = /^\/(\S*)$/.exec(v);
  if (m) return rank(allCommands(customs), m[1], limit).map((i) => ({ ...i, text: `/${i.name} ` }));
  const m2 = /^\/model[ \t]+(\S*)$/.exec(v);
  if (m2) return rank(MODELS.map((n) => ({ name: n, desc: "", src: "" })), m2[1], limit).map((i) => ({ ...i, text: `/model ${i.name} ` }));
  return []; // inline @name / !shell syntax, or plain chat
}

// Highlight movement (wraps).
export function move(idx, dir, n) {
  if (n <= 0) return 0;
  return (((idx + dir) % n) + n) % n;
}

// Key -> action while the list is open: { idx } (moved), { complete: item }, { close: true } or null (not ours).
export function onKey(keystroke, idx, list) {
  if (!list.length) return null;
  const i = Math.min(idx, list.length - 1);
  if (keystroke === "down") return { idx: move(i, 1, list.length) };
  if (keystroke === "up") return { idx: move(i, -1, list.length) };
  if (keystroke === "tab") return { complete: list[i] };
  if (keystroke === "escape") return { close: true };
  return null;
}

// Keep the last commands per addr: an addr in the response replaces its list, an absent addr keeps the old one.
// Bad entries are dropped (a bad name must never reach render); desc/src are coerced to strings.
export function cleanCommands(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && typeof c.name === "string" && /^[\w:.-]+$/.test(c.name))
    .map((c) => ({ name: c.name, desc: c.desc == null ? "" : String(c.desc), src: c.src == null ? "" : String(c.src) }));
}

export function mergeCommands(cur, polled) {
  if (!polled || typeof polled !== "object" || Array.isArray(polled)) return cur;
  const out = { ...cur };
  for (const [addr, list] of Object.entries(polled)) out[addr] = cleanCommands(list);
  return out;
}

// Drop entries of addrs that left the roster.
export function pruneCommands(cur, roster) {
  const live = new Set((roster || []).map((a) => a.addr));
  const out = {};
  for (const [addr, list] of Object.entries(cur)) if (live.has(addr)) out[addr] = list;
  return Object.keys(out).length === Object.keys(cur).length ? cur : out;
}
