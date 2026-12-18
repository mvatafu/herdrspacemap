import { pageAnswer } from "./compose.js";
import { normalizeAction } from "./action.js";
import { noteActivity, dropActivity } from "./activity.js";
import { replyArrived, workingRows, waitingRows } from "./working.js";
import { filterAgent } from "./filters.js";

const MAX_ROWS = 500;

export function createStore() {
  return {
    rows: [], pending: [], agents: [], seq: 0, selected: null,
    unread: {}, doing: {}, calls: {}, open: {}, nextPending: 1,
    pulses: [], ended: {}, usage: {}, working: {}, peek: {}, agentCutoff: {}, globalCutoff: 0, globalKeep: [], usageFloor: {}, rewinds: {}, restore: [], localRewinds: [], bgEnded: new Set(), ownClear: {}, clearedIds: new Set(), activity: {},
  };
}

const norm = (t) => (t || "").replace(/\s+/g, " ").trim(); // the agent can get tabs or spaces back changed

function addRow(store, row) {
  store.rows.push(row);
  while (store.rows.length > MAX_ROWS) store.rows.shift();
}

// Insert by time, still under the cap.
const at = (r) => Date.parse(r.ts) || 0;
function insertRow(store, row) {
  let i = store.rows.length;
  while (i > 0 && at(store.rows[i - 1]) > at(row)) i--;
  store.rows.splice(i, 0, row);
  while (store.rows.length > MAX_ROWS) store.rows.shift();
}

// The next page of a form still open in the feed takes over that form's box: removes the old row and returns the
// pages before this one as `steps`. The rows themselves are kept, as an answer may still be marked on one after this.
function takeForm(store, addr, page) {
  for (let i = store.rows.length - 1; i >= 0; i--) {
    const r = store.rows[i];
    if (r.type !== "blocked" || r.addr !== addr) continue;
    if (r.kind === "unknown" && !r.resolved) continue; // a screen caught half-drawn between two pages
    if (r.resolved || (r.kind === "submit" && r.answered) || JSON.stringify(r.tabs) !== JSON.stringify(page.tabs)) return {};
    store.rows = store.rows.filter((x, j) => j < i || x.type !== "blocked" || x.addr !== addr);
    const steps = [...(r.steps || []), r].filter((p) => p.kind !== "submit" && p.body !== page.body);
    // the same multi-select read again with ticks on it has no title: `again` is the row that has it
    const again = page.kind === "multi" && r.body === page.body ? { again: r.again || r } : {};
    return { ...(steps.length ? { steps } : {}), ...again };
  }
  return {};
}

export const PENDING_MAX_MS = 90000;

export const PULSE_MS = 4000;
export const ENDED_MS = 12000;

// Events of an agent at or before its "clear" cutoff are ignored (the agent's session was /clear-ed).
// `usage` is live state, not feed content, and `reset` is applied idempotently by onEvent: both always kept.
export function afterCutoff(e, agentCutoff = {}, rewinds = {}, globalClear = null) {
  if (e.type === "usage" || e.type === "reset" || e.type === "rewind") return true;
  if (hiddenByRewind(e, rewinds)) return false;
  const ac = e.agent ? agentCutoff[e.agent] : 0;
  if (ac > 0 && e.seq <= ac) return false;
  const g = globalClear || {};
  if (g.seq > 0 && e.seq <= g.seq && !(e.agent && (g.keep || []).includes(e.agent))) return false;
  return true;
}

// A rewind {to_ts, seq}: the agent's events after to_ts and before the rewind event are no longer part of its conversation.
export function hiddenByRewind(e, rewinds) {
  const list = e.agent ? rewinds[e.agent] : null;
  if (!list) return false;
  const t = Date.parse(e.ts) || 0;
  return list.some((r) => e.seq < r.seq && t > r.to);
}

// "Clear" for one agent: its rows and my messages to it up to now are hidden (also on later replays).
// "Clear all" after the sessions were cleared: the map forgets everything except the agents in `keep` (the skipped ones).
// Persisted as a global cutoff (+ keep list) so a replay hides the same events.
export function clearAllFeed(store, keep = []) {
  const k = new Set(keep);
  store.globalCutoff = store.seq;
  store.globalKeep = [...k];
  const mine = (r) => Boolean(r.agent) && k.has(r.agent);
  for (const r of store.rows) if (r.type === "action" && r.status === "run" && !mine(r)) store.clearedIds.add(r.id);
  store.rows = store.rows.filter((r) => mine(r) || r.running);
  store.pending = store.pending.filter(mine);
  for (const addr of Object.keys(store.working)) if (!k.has(store.working[addr].agent)) { delete store.working[addr]; delete store.peek[addr]; }
  for (const n of Object.keys(store.unread)) delete store.unread[n];
  store.pulses = store.pulses.filter((p) => k.has(p.from) || k.has(p.to));
  store.ended = {};
  for (const n of Object.keys(store.activity)) if (!k.has(n)) dropActivity(store.activity, n);
  return store.globalCutoff;
}

// cut: the cutoff seq (default: the newest seen). own: the map's own Clear typed it (a later reset event adds no second note).
export function clearAgentFeed(store, name, cut = store.seq, own = true) {
  store.agentCutoff[name] = Math.max(store.agentCutoff[name] || 0, cut);
  if (own) store.ownClear[name] = Date.now();
  dropActivity(store.activity, name);
  for (const r of store.rows) if (r.agent === name && r.type === "action" && r.status === "run") store.clearedIds.add(r.id);
  store.rows = store.rows.filter((r) => r.agent !== name || r.running);
  store.pending = store.pending.filter((p) => p.agent !== name);
  for (const addr of Object.keys(store.working)) if (store.working[addr].agent === name) { delete store.working[addr]; delete store.peek[addr]; }
  store.unread[name] = 0;
  store.pulses = store.pulses.filter((p) => p.from !== name && p.to !== name);
  return cut;
}

const hhmm = (ts) => { const d = new Date(ts); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

// The text of a message with its <hc from="…">…</hc> wrapper(s) removed, inner text kept.
export function stripHc(text) {
  return String(text ?? "").replace(/<hc\b[^>]*>([\s\S]*?)<\/hc>/g, "$1").trim();
}

// After a rewind or reset the % is unknown (model kept) until the next usage event.
function unknownCtx(store, name, seq) {
  store.usageFloor[name] = Math.max(store.usageFloor[name] || 0, seq);
  const u = store.usage[name];
  if (u) store.usage[name] = { model: u.model, ctx: null };
}

const collapse = (x) => String(x ?? "").replace(/\s+/g, " ").trim();

// The map itself confirmed "Restore conversation" at the message starting with `quote`: rewind locally, now.
// -> { matched }. Later events (seq > store.seq) still show; the rewind persists like a collector one.
export function applyLocalRewind(store, name, quote, now = Date.now()) {
  const q = collapse(quote);
  const none = () => { addNote(store, `rewound ${name}: the map could not find that message; the chat syncs at its next message`); return { matched: false }; };
  if (!q) return none();
  const msgs = store.rows.filter((r) => r.agent === name && r.type === "user_msg" && collapse(stripHc(r.text)).startsWith(q));
  const row = msgs.sort((a, b) => at(b) - at(a))[0];
  if (!row) return none();
  const t = at(row);
  const to = t - 1;
  const seq = store.seq + 0.5; // hides everything seen so far (<= store.seq), not what comes next
  const prev = Math.max(-Infinity, ...store.rows.filter((r) => r.agent === name && r.type !== "note" && at(r) < t).map(at));
  (store.rewinds[name] ||= []).push({ to, seq });
  store.localRewinds.push({ agent: name, to, prev });
  const text = stripHc(row.text);
  if (text) store.restore.push({ agent: name, text, seq });
  store.rows = store.rows.filter((r) => !(r.agent === name && r.type !== "note" && !r.running && at(r) > to));
  store.pending = store.pending.filter((p) => p.agent !== name || at(p) <= to);
  for (const addr of Object.keys(store.working)) if (store.working[addr].agent === name) { delete store.working[addr]; delete store.peek[addr]; }
  unknownCtx(store, name, store.seq);
  addRow(store, { key: "rwl" + seq, type: "note", agent: name, ts: new Date(now).toISOString(), text: `— rewound to ${hhmm(t)} —` });
  return { matched: true };
}

// The composer line for a restored message: tagged, so Enter can only go to the agent it came from.
export const restoreLine = (agent, text) => `@${agent} ${text}`;

function onRewind(store, e, now, history) {
  const name = e.agent;
  const to = Date.parse(e.to_ts);
  if (!name || !Number.isFinite(to)) return;
  const list = (store.rewinds[name] ||= []);
  if (!list.some((r) => r.seq === e.seq)) list.push({ to, seq: e.seq });
  unknownCtx(store, name, e.seq);
  // The map already rewound locally to this same point (the person confirmed the restore): no second note or restore.
  const li = store.localRewinds.findIndex((l) => l.agent === name && to <= l.to && to >= l.prev - 5000);
  if (li >= 0) { store.localRewinds.splice(li, 1); return; }
  const gone = (r) => r.agent === name && r.type !== "note" && !r.running && (r.seq ?? 0) < e.seq && at(r) > to;
  const first = !history && !store.rows.some((r) => r.key === "rw" + e.seq) ? store.rows.filter((r) => r.type === "user_msg" && gone(r)).sort((a, b) => at(a) - at(b))[0] : null;
  if (first) { const text = stripHc(first.text); if (text) store.restore.push({ agent: name, text, seq: e.seq }); }
  store.rows = store.rows.filter((r) => !gone(r));
  for (const addr of Object.keys(store.working)) if (store.working[addr].agent === name) { delete store.working[addr]; delete store.peek[addr]; }
  if (store.rows.some((r) => r.key === "rw" + e.seq)) return;
  addRow(store, { key: "rw" + e.seq, type: "note", agent: name, ts: e.ts || new Date(now).toISOString(), text: `— rewound to ${hhmm(to)} —` });
}

export const RESET_NOTE_DEDUP_MS = 30000;

// The agent's session was cleared (/clear typed anywhere) or replaced: no % until the next usage event,
// its earlier history is hidden, one short note. Replaying the same event again changes nothing.
function onReset(store, e, now) {
  const name = e.agent;
  if (!name || (store.usageFloor[name] || 0) >= e.seq) return;
  store.usageFloor[name] = e.seq;
  const u = store.usage[name];
  if (u) store.usage[name] = { model: u.model, ctx: null };
  clearAgentFeed(store, name, e.seq, false);
  if (now - (store.ownClear[name] || -Infinity) < RESET_NOTE_DEDUP_MS) return;
  addRow(store, { key: "rs" + e.seq, type: "note", agent: name, ts: e.ts || new Date(now).toISOString(), text: "— session cleared —" });
}

// A background job's completion: mark its step done/failed (the running entry may linger a poll longer).
function onActionEnd(store, e, now, history) {
  const status = e.status === "err" ? "err" : "ok";
  store.bgEnded.add(e.id);
  const row = store.rows.find((r) => r.type === "action" && r.id === e.id);
  if (row) { row.status = status; if (e.ms != null) row.ms = e.ms; }
  const open = store.open[row?.agent ?? e.agent] || [];
  const i = open.findIndex((o) => o.id === e.id);
  if (i >= 0) open.splice(i, 1);
  if (row && !history) store.ended[e.id] = { id: e.id, agent: row.agent, label: row.label, status, at: now };
}

// Insert `extra` rows into time-ordered `rows` by ts (after equal timestamps).
export function mergeByTime(rows, extra) {
  const out = rows.slice();
  for (const x of extra) {
    let i = out.length;
    while (i > 0 && at(out[i - 1]) > at(x)) i--;
    out.splice(i, 0, x);
  }
  return out;
}

// Background jobs: an entry in the agent's `running` list with bg:true keeps its step running (even though the
// step's own action event already said "ok"); a bg entry without any step row gets a row of its own.
export function bgRows(store, rows) {
  const out = [];
  const have = new Set(rows.filter((r) => r.type === "action").map((r) => r.id));
  const live = new Set();
  for (const [agent, list] of Object.entries(store.calls)) {
    for (const c of list) {
      if (!c.bg || store.bgEnded.has(c.id)) continue;
      live.add(c.id);
      if (!have.has(c.id)) out.push({ key: "bg" + c.id, type: "action", id: c.id, agent, kind: c.kind || "shell", label: c.label || "", ts: c.since || new Date().toISOString(), status: "run", bg: true });
    }
  }
  return { live, extra: out };
}

function onAction(store, e0, now, history) {
  const e = normalizeAction(e0);
  const { seq, id, ...rest } = e;
  const open = (store.open[e.agent] ||= []);
  if (store.clearedIds.has(id)) { // running when cleared: no row comes back, only the bookkeeping
    if (e.status !== "run") {
      store.clearedIds.delete(id);
      const j = open.findIndex((o) => o.id === id);
      if (j >= 0) open.splice(j, 1);
      store.doing[e.agent] = open.length ? open[open.length - 1].label : "";
    }
    return;
  }
  if (!history) noteActivity(store.activity, e, now);
  const existing = store.rows.find((r) => r.type === "action" && r.id === id);
  if (existing) Object.assign(existing, rest);
  else addRow(store, { key: "a" + id, ...e });
  const i = open.findIndex((o) => o.id === id);
  if (e.status === "run") {
    if (i < 0) open.push({ id, label: e.label });
  } else if (i >= 0) {
    open.splice(i, 1);
    if (!history) store.ended[id] = { id, agent: e.agent, label: e.label, status: e.status, at: now };
  }
  store.doing[e.agent] = open.length ? open[open.length - 1].label : "";
}

function onUserMsg(store, e) {
  const i = store.pending.findIndex((p) => p.agent === e.agent && norm(p.text) === norm(e.text));
  if (i >= 0) store.pending.splice(i, 1);
  addRow(store, { key: "e" + e.seq, ...e });
}

function onEvent(store, e, now, history) {
  switch (e.type) {
    case "action": return onAction(store, e, now, history);
    case "a2a":
      if (e.to_known && !history) store.pulses.push({ key: "e" + e.seq, from: e.agent, to: e.to, at: now });
      return addRow(store, { key: "e" + e.seq, ...e });
    case "usage":
      if (e.seq <= (store.usageFloor[e.agent] || 0)) return; // older than the session reset: must not bring the old % back
      if ((store.rewinds[e.agent] || []).some((r) => e.seq < r.seq)) return; // nor older than a rewind (also on replay)
      store.usage[e.agent] = { model: e.model, ctx: e.ctx };
      return;
    case "reset": return onReset(store, e, now);
    case "rewind": return onRewind(store, e, now, history);
    case "action_end": return onActionEnd(store, e, now, history);
    case "user_msg": return onUserMsg(store, e);
    case "reply":
      if (!history) replyArrived(store.working, e.addr);
      if (!history && e.agent !== store.selected) store.unread[e.agent] = (store.unread[e.agent] || 0) + 1;
      return addRow(store, { key: "e" + e.seq, ...e });
    case "blocked": {
      const { blocked, ...rest } = e;
      const form = blocked?.tabs ? takeForm(store, e.addr, blocked) : {};
      // A new prompt for the same agent replaces the old one even without an unblocked between.
      for (const r of store.rows) if (r.type === "blocked" && r.addr === e.addr && !r.answered) r.superseded = true;
      return addRow(store, { key: "e" + e.seq, ...rest, ...(blocked || {}), ...form });
    }
    case "unblocked":
      for (const r of store.rows) if (r.type === "blocked" && r.agent === e.agent) r.resolved = true;
      return;
    default: return addRow(store, { key: "e" + e.seq, ...e });
  }
}

// history: the first poll, or a poll that is still catching up (its last event is older than the
// log's newest seq). History rows add no unread, pulses or ended badges.
export function applyPoll(store, poll, now = Date.now(), opts = {}) {
  const evs = poll.events || [];
  if (Number.isFinite(poll.seq) && poll.seq < Math.max(0, ...Object.values(store.agentCutoff))) store.agentCutoff = {};
  if (Number.isFinite(poll.seq) && poll.seq < store.globalCutoff) { store.globalCutoff = 0; store.globalKeep = []; } // log was reset: a stale cutoff would hide new events
  if (Number.isFinite(poll.seq) && poll.seq < Math.max(0, ...Object.values(store.rewinds).flat().map((r) => Math.floor(r.seq)))) store.rewinds = {};
  const last = evs.length ? evs[evs.length - 1].seq : 0;
  const history = Boolean(opts.history) || (evs.length > 0 && Number.isFinite(poll.seq) && last < poll.seq);
  for (const e of evs) {
    if (e.seq <= store.seq) continue;
    store.seq = e.seq;
    if (!afterCutoff(e, store.agentCutoff, store.rewinds, { seq: store.globalCutoff, keep: store.globalKeep })) continue;
    onEvent(store, e, now, history);
  }
  sweepPending(store, now);
  store.pulses = store.pulses.filter((p) => now - p.at <= PULSE_MS);
  for (const k of Object.keys(store.ended)) if (now - store.ended[k].at > ENDED_MS) delete store.ended[k];
  if (Array.isArray(poll.agents)) {
    store.agents = poll.agents;
    const live = new Set(poll.agents.map((a) => a.name));
    for (const a of poll.agents) store.calls[a.name] = (a.running || []).map(normalizeAction);
    for (const k of Object.keys(store.calls)) if (!live.has(k)) delete store.calls[k];
    for (const k of Object.keys(store.doing)) if (!live.has(k)) delete store.doing[k];
    for (const k of Object.keys(store.open)) if (!live.has(k)) delete store.open[k];
  }
}

// The first successful poll is history: no pulses or badges for it. `state.polled` is the flag.
export function settleFirstPoll(store, state) {
  if (state.polled) return false;
  state.polled = true;
  store.pulses = [];
  store.ended = {};
  return true;
}

// Pending bubbles older than 90 s become ordinary rows (no matching user_msg is coming).
function sweepPending(store, now) {
  for (const p of store.pending.filter((x) => now - x.at > PENDING_MAX_MS)) {
    store.pending.splice(store.pending.indexOf(p), 1);
    insertRow(store, p);
  }
}

export function addPending(store, agent, text, now = Date.now()) {
  const id = "p" + store.nextPending++;
  const a = store.agents.find((x) => x.name === agent);
  store.pending.push({
    key: id, type: "pending", agent, addr: a ? a.addr : "",
    ts: new Date(now).toISOString(), at: now, text, state: "sending",
  });
  return id;
}

export function settlePending(store, id, { ok, error }) {
  const p = store.pending.find((x) => x.key === id);
  if (!p) return;
  p.state = ok ? "sent" : "failed";
  if (!ok) {
    p.error = error;
    store.pending.splice(store.pending.indexOf(p), 1);
    insertRow(store, p);
  }
}

export function markRead(store, name) {
  store.unread[name] = 0;
}

export function addNote(store, text) {
  const row = { key: "n" + store.nextPending++, type: "note", ts: new Date().toISOString(), text };
  addRow(store, row);
  return row;
}

const CHAT = new Set(["user_msg", "reply", "say", "pending", "blocked", "note"]);
const A2A = new Set(["a2a", "note_in"]);

const MINE = new Set(["user_msg", "reply", "say", "pending", "blocked", "note", "working", "waiting"]);

export function rowsFor(store, filter, selected = store.selected) {
  const bg = bgRows(store, store.rows);
  const rows = store.rows.map((r) => (r.type === "action" && bg.live.has(r.id) && r.status !== "run" ? { ...r, status: "run", bg: true } : r.type === "action" && bg.live.has(r.id) ? { ...r, bg: true } : r));
  const all = [...mergeByTime(rows, bg.extra), ...store.pending, ...workingRows(store.working, store.doing, store.peek), ...waitingRows(store.agents, Date.now())].filter(
    (r) => !(r.type === "blocked" && r.resolved && !r.answered && ![r, ...(r.steps || [])].some(pageAnswer)),
  );
  if (filter === "chat") return all.filter((r) => CHAT.has(r.type) || r.type === "working" || r.type === "waiting");
  if (filter === "a2a") return all.filter((r) => A2A.has(r.type));
  if (filter === "sel") return all.filter((r) => r.agent === selected || (r.type === "a2a" && r.to === selected));
  const who = filterAgent(filter);
  if (who !== null) return all.filter((r) => MINE.has(r.type) && r.agent === who);
  return all;
}
