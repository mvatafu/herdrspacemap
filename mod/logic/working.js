// "Working..." bubbles: after a chat send to an agent, until its reply arrives or it goes idle without one.
// state: { [addr]: { agent, addr, at, sawWorking } }. Pure; the caller supplies the clock.
export const GRACE_MS = 8000; // status may still read idle right after a send
export const MAX_MS = 30 * 60 * 1000;

export function markSent(w, agent, addr, now) {
  if (!addr) return;
  w[addr] = { agent, addr, at: now, sawWorking: false };
}

export function dropWorking(w, addr) {
  delete w[addr];
}

// A reply event from `addr` arrived (live, not history).
export function replyArrived(w, addr) {
  delete w[addr];
}

// roster: [{addr,name,status}]. Drops entries whose agent is gone, or idle/done without a reply
// (after it was seen working, or after the grace period).
export function sweepWorking(w, roster, now) {
  for (const addr of Object.keys(w)) {
    const e = w[addr];
    const a = (roster || []).find((x) => x.addr === addr);
    if (!a || now - (e.born ?? e.at) > MAX_MS) { delete w[addr]; continue; }
    if (a.status === "working" || a.status === "blocked") { e.sawWorking = true; continue; }
    if ((a.status === "idle" || a.status === "done") && (e.sawWorking || now - e.at > GRACE_MS)) delete w[addr];
  }
}

// An agent the roster shows working gets a bubble even when the turn was not sent from this tab (another tab,
// its own tab, a reopened map). since: { [agent]: ms of its last message }, so the turn's steps land in it.
// Returns true when a bubble was added.
export function adoptWorking(w, roster, since, now) {
  let added = false;
  for (const a of roster || []) {
    if (a.status !== "working" || !a.addr || w[a.addr]) continue;
    // born: when the bubble appeared (its age limit); at: where it sits in the feed
    w[a.addr] = { agent: a.name, addr: a.addr, at: since?.[a.name] ?? now, born: now, sawWorking: true };
    added = true;
  }
  return added;
}

const MSG = new Set(["user_msg", "pending", "say", "reply", "note_in"]);
// { [agent]: ms of the latest message to or from it }: where an adopted bubble starts.
export function lastMessageAt(rows) {
  const out = {};
  const put = (name, ts) => { const t = Date.parse(ts); if (name && t && !(out[name] >= t)) out[name] = t; };
  for (const r of rows || []) {
    if (MSG.has(r.type)) put(r.agent, r.ts);
    else if (r.type === "a2a") put(r.to, r.ts);
  }
  return out;
}

export const hasWorking = (w) => Object.keys(w).length > 0;

export function workingRows(w, doing = {}, peek = {}) {
  return Object.values(w).map((e) => ({
    key: "w" + e.addr, type: "working", agent: e.agent, addr: e.addr, ts: new Date(e.at).toISOString(), at: e.at, action: doing[e.agent] || "",
    spinner: peek[e.addr]?.spinner ?? null, lines: peek[e.addr]?.lines ?? [],
  }));
}

// Addrs that currently have a bubble: the ones to ask the server to peek at.
export const peekAddrs = (w) => Object.keys(w);

export function prunePeek(peek, w) {
  for (const addr of Object.keys(peek)) if (!w[addr]) delete peek[addr];
}

// peek: { [addr]: { spinner, lines, stale } }. polled: the poll's `peek` map (may be undefined).
// Drops addrs without a bubble; an addr missing from `polled` keeps its previous value for one poll, then clears.
export function applyPeek(peek, w, polled) {
  prunePeek(peek, w);
  for (const addr of Object.keys(w)) {
    const got = polled && polled[addr];
    if (got) peek[addr] = { spinner: got.spinner ?? null, lines: Array.isArray(got.lines) ? got.lines : [], stale: false };
    else if (peek[addr] && !peek[addr].stale) peek[addr].stale = true;
    else delete peek[addr];
  }
}

export const SPIN_GLYPHS = ["✻", "✽", "✶", "✳", "✢"];

// Swap the spinner line's leading glyph for the animated one; text without a leading glyph is left as is.
export function spinnerText(text, now) {
  const g = SPIN_GLYPHS[Math.floor(now / 500) % SPIN_GLYPHS.length];
  const m = /^[^\p{L}\p{N}\s]\s+(.*)$/su.exec(text);
  return m ? `${g} ${m[1]}` : text;
}

export function workingText(now) {
  return "working" + ".".repeat(1 + (Math.floor(now / 500) % 3));
}

// Herdr says "working" while background jobs run, even after the agent's turn ended. The collector reports
// waiting_bg (jobs left once the turn is over); such an agent is idle, just waiting on its jobs.
export function liveStatus(status, polled) {
  return status === "working" && polled?.waiting_bg > 0 ? "idle" : status;
}

const HC_WAIT = /(?:^|[;&|(]\s*)hc\s+wait\s+([\w.-]+)/g;

// Agents an agent waits for through its background `hc wait <agent>` jobs, once its turn is over.
export function waitTargets(a) {
  if (!(a?.waiting_bg > 0)) return [];
  const out = [];
  for (const r of a.running || []) {
    if (!r.bg) continue;
    for (const m of String(r.label || "").matchAll(HC_WAIT)) if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export function waitingText(a, D = (n) => n) {
  if (a?.status !== "idle" || !(a.waiting_bg > 0)) return "";
  const on = waitTargets(a);
  if (on.length) return "waiting on " + on.map(D).join(", ");
  const n = a.waiting_bg;
  return `waiting on ${n} background job${n === 1 ? "" : "s"}`;
}

// A quiet card per agent that ended its turn and now waits on other agents (`hc wait`); a lone server job is not news (the store's polled agents).
export function waitingRows(agents, now) {
  return (agents || []).filter((a) => waitTargets(a).length > 0).map((a) => ({
    key: "wait-" + a.addr, type: "waiting", agent: a.name, addr: a.addr, ts: new Date(now).toISOString(),
    on: waitTargets(a), jobs: a.waiting_bg,
  }));
}

// "a>b" for every agent a waiting on agent b; isWaitLink matches a map link in either direction.
export function waitPairs(roster) {
  const out = new Set();
  for (const a of roster || []) for (const b of waitTargets(a)) out.add(a.name + ">" + b);
  return out;
}

export const isWaitLink = (pairs, l) => pairs.has(l.from + ">" + l.to) || pairs.has(l.to + ">" + l.from);
