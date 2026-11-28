// A Claude Code picker (/rewind, /resume, /model …) mirrored as a pop-up. Pure: the poll's parsed screen in,
// which addr to watch and which keys to type out. The map types a key only on the person's keypress or click.
export const PICK_MAX_MS = 90000; // stop watching after this
export const PICK_WAIT_MS = 10000; // a picker that never showed up
export const PICK_NULLS = 2; // polls with no picker, once seen, that close the pop-up

export const newWatch = () => ({ addr: null, since: 0, seen: false, nulls: 0 });

export function startWatch(w, addr, now) {
  w.addr = addr; w.since = now; w.seen = false; w.nulls = 0;
}

export function stopWatch(w) {
  w.addr = null; w.seen = false; w.nulls = 0;
}

// The addr to pass as `--picker` on the next poll, or null.
export function wantPicker(w, now) {
  if (!w.addr) return null;
  if (now - w.since > PICK_MAX_MS || (!w.seen && now - w.since > PICK_WAIT_MS)) { stopWatch(w); return null; }
  return w.addr;
}

// The poll's `picker` map came back. Returns the picker to show (or null).
export function watchResult(w, polled, now) {
  if (!w.addr) return null;
  const p = polled && typeof polled === "object" ? polled[w.addr] : undefined;
  if (p && Array.isArray(p.items) && p.items.length) { w.seen = true; w.nulls = 0; return p; }
  if (polled && w.addr in polled) {
    w.nulls++;
    if (w.seen && w.nulls >= PICK_NULLS) stopWatch(w);
  }
  return null;
}

export const selectedIndex = (p) => Math.max(0, (p?.items || []).findIndex((i) => i.selected));

// Optimistic highlight move (clamped, like the real picker's ends).
export function moveSelected(p, dir) {
  if (!p || !p.items?.length) return p;
  const i = Math.min(p.items.length - 1, Math.max(0, selectedIndex(p) + dir));
  return { ...p, items: p.items.map((it, k) => ({ ...it, selected: k === i })) };
}

// Keys (hc names) from the highlighted item to item `to`, then Enter.
export function clickKeys(p, to) {
  const from = selectedIndex(p);
  const n = Math.abs(to - from);
  return [...Array(n).fill(to > from ? "down" : "up"), "enter"];
}

export function keyFor(keystroke) {
  return { up: "up", down: "down", escape: "esc", enter: "enter" }[keystroke] || null;
}

export function keysArgv(hcAddr, keys) {
  return ["keys", hcAddr, ...keys];
}

// desc (may hold "\n") -> [{ text, quote }]: lines starting with "│" are a quote (prefix dropped); blank lines are kept as spacers.
export function descLines(desc) {
  return String(desc ?? "").split("\n").map((l) => {
    const q = /^\s*│ ?(.*)$/.exec(l);
    return q ? { text: q[1], quote: true } : { text: l.trim(), quote: false };
  }).filter((l, i, a) => l.text || (i > 0 && i < a.length - 1 && a[i - 1].text));
}

// ---- gate: Enter/click bursts are verified against a fresh screen right before any key is typed (same title,
// same highlighted item, same count). Arrows are not verified (a wrong arrow only moves a highlight) but never go
// out while a burst is pending or in flight.
export const BURST_TTL_MS = 5000;
export const VERIFY_TRIES = 3; // re-reads while arrows the person just pressed may not have shown up yet
export const RECENT_KEY_MS = 1000;

export const newGate = () => ({ pending: null, burst: false });

export const gateBusy = (g) => g.pending != null || g.burst;

export const snapshot = (p) => ({ title: p?.title ?? "", sel: selectedIndex(p), n: p?.items?.length ?? 0 });

export const sameScreen = (snap, p) => Boolean(p && p.title === snap.title && selectedIndex(p) === snap.sel && (p.items?.length ?? 0) === snap.n);

// Ask for a burst (click / Enter) based on what is shown now. false: busy, ignored.
export function requestBurst(g, shown, keys, now = 0) {
  if (gateBusy(g) || !shown || !keys.length) return false;
  g.pending = { snap: snapshot(shown), keys, at: now, tries: 0 };
  return true;
}

// Arrows and Esc: arrows wait while a burst is pending or in flight.
export const arrowAllowed = (g) => !gateBusy(g);

// A fresh screen (the parsed picker or null) came back for the pending burst.
// -> { send: keys } | { retry: true } | { mismatch: "closed"|"changed"|"expired" } | null (nothing pending)
export function verify(g, fresh, now = 0, lastKeyAt = -Infinity) {
  const p = g.pending;
  if (!p) return null;
  if (now - p.at > BURST_TTL_MS) { g.pending = null; return { mismatch: "expired" }; }
  if (!fresh) { g.pending = null; return { mismatch: "closed" }; }
  if (sameScreen(p.snap, fresh)) { g.pending = null; g.burst = true; return { send: p.keys }; }
  if (p.tries < VERIFY_TRIES && now - lastKeyAt < RECENT_KEY_MS) { p.tries++; return { retry: true }; }
  g.pending = null;
  return { mismatch: "changed" };
}

// The burst's keys went out and the next refresh came back.
export function burstDone(g) {
  g.burst = false;
}

export function resetGate(g) {
  g.pending = null; g.burst = false;
}

// Light refresh schedule: after keys at ~150 ms then ~400 ms, otherwise every ~700 ms while the pop-up is open.
export const REFRESH_AFTER_KEYS = [150, 400];
export const REFRESH_EVERY_MS = 700;

// Delay until the next refresh. sinceKeys: ms since the last key (null: none lately).
export function nextRefreshDelay(sinceKeys) {
  if (sinceKeys == null) return REFRESH_EVERY_MS;
  if (sinceKeys < REFRESH_AFTER_KEYS[0]) return REFRESH_AFTER_KEYS[0] - sinceKeys;
  if (sinceKeys < REFRESH_AFTER_KEYS[1]) return REFRESH_AFTER_KEYS[1] - sinceKeys;
  return REFRESH_EVERY_MS;
}

// What the pop-up shows (picker + its error line), as a comparable string: a redraw is due when it differs.
export const pickerSig = (picker, error) => JSON.stringify([picker ?? null, error || ""]);
export const pickerChanged = (before, after) => before !== after;

// The picker to show after a read: a transient empty read keeps the current one until the watch has really closed
// (watchResult ends the watch after 2 empty reads), so the pop-up and composer do not flicker.
export function shownAfterRead(next, current, watchActive) {
  return next ?? (watchActive ? current : null);
}

// ---- local rewind: did the person's keys confirm "Restore … conversation" on the second Rewind menu?
export const RESTORE_DESC = "Restore to the point before you sent this message:";

// The text of the first "│ " quote line of desc, trimmed, trailing … / ... dropped, whitespace collapsed.
export function rewindQuote(desc) {
  const line = String(desc ?? "").split("\n").map((l) => /^\s*│ ?(.*)$/.exec(l)).find(Boolean);
  if (!line) return "";
  return line[1].trim().replace(/(…|\.\.\.)+$/, "").replace(/\s+/g, " ").trim();
}

// keys: what the burst types (arrows, then enter). -> { quote } when the chosen item is a restore on the second menu, else null.
export function restoreChoice(p, keys) {
  if (!p || !String(p.desc ?? "").includes(RESTORE_DESC) || !keys?.length || keys[keys.length - 1] !== "enter") return null;
  const n = p.items?.length ?? 0;
  let i = selectedIndex(p);
  for (const k of keys) i += k === "down" ? 1 : k === "up" ? -1 : 0;
  i = Math.min(n - 1, Math.max(0, i));
  const text = String(p.items?.[i]?.text ?? "").replace(/^\d+\.\s*/, "").trim();
  if (!/^Restore/i.test(text) || !/conversation/i.test(text)) return null;
  return { quote: rewindQuote(p.desc) };
}
