// Pure helpers for the chat feed (no host imports, so node can test them).

export const NOT_SEEN_MS = 90000;
export const KEPT_LINES = 40;
export const AT_BOTTOM_PX = 24;

const p2 = (n) => String(n).padStart(2, "0");

// Local HH:MM of an ISO timestamp ("" when it does not parse).
export function hhmm(ts) {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? "" : p2(d.getHours()) + ":" + p2(d.getMinutes());
}

// Lines of an output tail (a string, or the live list): the last `n`, or all of them.
export function tailLines(tail, n, all) {
  const l = Array.isArray(tail) ? tail : typeof tail === "string" && tail ? tail.split("\n") : [];
  return all ? l : l.slice(-n);
}

export function boxHeader({ running, source, lines, full }) {
  if (running) return "running · last 5 lines" + (source ? " · from " + source : "");
  const n = lines ?? 0;
  if (full) return n > KEPT_LINES ? `finished · all ${KEPT_LINES} of ${n} lines` : `finished · all ${n} lines`;
  return `finished · last ${Math.min(5, n)} of ${n} lines`;
}

export function pendingText(p, ageMs) {
  if (p.state === "failed") return "not delivered" + (p.error ? ": " + p.error : "");
  if (p.state === "sent") return ageMs > NOT_SEEN_MS ? "sent, not yet seen in transcript" : "sent";
  return "sending…";
}

export function elapsedS(since, now) {
  const t = Date.parse(since);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.floor((now - t) / 1000));
}

// s = { open, autoOpened, userClosed } (Sets of row keys).

// The person clicked the row (or "minimize").
export function toggleOpen(s, key, running) {
  if (s.open.has(key)) {
    s.open.delete(key);
    s.autoOpened.delete(key);
    if (running) s.userClosed.add(key);
  } else {
    s.open.add(key);
    s.autoOpened.delete(key); // opened by hand: it stays when the command ends
    s.userClosed.delete(key);
  }
}

// Dead-reckoned distance (px) from the bottom of the feed. The scroll handle reports no
// offset, so wheel deltas stand in: positive dy reveals earlier rows.
export function fromBottomAfter(prev, dy) {
  return Math.max(0, prev + dy);
}

// Redraw after a successful poll: new events, a changed roster, a cleared error, or any running
// command (its elapsed time and the 10 s auto-open need a redraw; no server call, no timer).
export function shouldRedraw({ events = 0, sigChanged = false, hadError = false, calls = {} }) {
  return events > 0 || sigChanged || hadError || Object.values(calls).some((l) => Array.isArray(l) && l.length > 0);
}

// Scroll to the last row only when following and the render follows a poll that changed the
// rows (a different last key or count, new events, or new live output). Never on a click or toggle.
export function shouldScrollToEnd(prev, cur, follow) {
  if (!follow || cur.count === 0) return false;
  return !prev || prev.key !== cur.key || prev.count !== cur.count || prev.seq !== cur.seq || prev.live !== cur.live;
}

// A wheel step. dy > 0 reveals earlier rows: follow goes off at once. dy < 0 comes back toward
// the bottom and resumes follow when it gets there. `cap` bounds the distance (the feed height).
export function wheelStep(s, dy, cap) {
  const fromBottom = Math.min(Math.max(0, cap), Math.max(0, s.fromBottom + dy));
  if (dy > 0) return { fromBottom, follow: false };
  if (dy < 0) return { fromBottom, follow: s.follow || fromBottom <= AT_BOTTOM_PX };
  return s;
}

// Pretty-print text that is entirely a JSON object/array (2-space indent). Anything else, including
// truncated JSON, comes back unchanged.
export function prettyJson(text) {
  const t = typeof text === "string" ? text.trim() : "";
  if (!(t.startsWith("{") || t.startsWith("["))) return text;
  try {
    const v = JSON.parse(t);
    return v !== null && typeof v === "object" ? JSON.stringify(v, null, 2) : text;
  } catch (_e) {
    return text;
  }
}

// A command text: the whole thing, or its first line (the label) followed by a JSON body, pretty-printed.
export function prettyCommand(text) {
  const whole = prettyJson(text);
  if (whole !== text || typeof text !== "string") return whole;
  const nl = text.indexOf("\n");
  if (nl < 0) return text;
  const rest = text.slice(nl + 1);
  const pr = prettyJson(rest);
  return pr === rest ? text : text.slice(0, nl) + "\n" + pr;
}

// What an expanded action row shows and copies: the whole command, every output line kept.
// `call`: the live call (running rows keep their lines there). JSON is shown pretty; copy matches the display.
export function actionDetail(r, call) {
  const command = prettyCommand(r.full ?? r.label ?? "");
  let lines = tailLines(call ? call.tail : r.out_tail, 0, true);
  const joined = lines.join("\n");
  const pj = prettyJson(joined);
  if (pj !== joined) lines = pj.split("\n");
  return { command, lines, copy: [command, ...lines].join("\n") };
}

// A running command with no tail text yet: its live line count when the collector knows one.
export function noOutputText(outLines) {
  if (!Number.isFinite(outLines) || outLines <= 0) return "no output yet";
  return `${outLines} ${outLines === 1 ? "line" : "lines"} so far · the text shows when the command ends`;
}
