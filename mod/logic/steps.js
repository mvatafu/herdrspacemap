import { rowsFor } from "./store.js";
import { filterAgent } from "./filters.js";

// Steps: an agent's action rows between my send to it and its reply. They render inside its working bubble,
// then stay grouped ("N steps") right above the reply. Pure: rows in, rows out.
const ts = (r) => Date.parse(r.ts) || 0;

// rows: the feed rows (any order). Returns rows where grouped actions are removed; working rows get `steps`;
// a { type: "steps", key, agent, steps } row is inserted right before each reply that closed a turn with steps,
// and before each mid-turn "say", so a turn reads: steps, say, steps, …, reply (as in the agent's own tab).
const same = (a, b) => a.agent === b.agent && (!a.addr || !b.addr || a.addr === b.addr);

export function groupSteps(rows) {
  // A turn starts with my message, or with another agent's note to this one (its reply then carries `re`).
  const sends = [
    ...rows.filter((r) => r.type === "user_msg" || r.type === "pending"),
    ...rows.filter((r) => r.type === "a2a" && r.to && r.to_known !== false).map((r) => ({ type: "a2a", agent: r.to, ts: r.ts })),
    ...rows.filter((r) => r.type === "note_in" && r.agent).map((r) => ({ type: "note_in", agent: r.agent, ts: r.ts })),
  ];
  const replies = rows.filter((r) => r.type === "reply").sort((x, y) => ts(x) - ts(y));
  const closers = rows.filter((r) => r.type === "reply" || r.type === "say").sort((x, y) => ts(x) - ts(y) || (x.seq ?? 0) - (y.seq ?? 0));
  // Action r comes before closer x. A say is written at its tool call's time, so on a tie seq decides.
  const before = (r, x) => ts(r) < ts(x) || (ts(r) === ts(x) && (x.type === "reply" || (x.seq ?? 0) > (r.seq ?? 0)));
  const workings = rows.filter((r) => r.type === "working");
  const byReply = {}; // reply key -> steps
  const taken = new Set();
  const steps = new Map(); // working row -> steps
  for (const r of rows) {
    if (r.type !== "action") continue;
    const t = ts(r);
    let send = null; // the latest send to this agent at or before the action
    for (const s of sends) if (same(s, r) && ts(s) <= t && (!send || ts(s) > ts(send))) send = s;
    if (!send) continue; // not tied to a send
    const rep = replies.find((x) => same(x, r) && ts(x) >= ts(send));
    if (rep && t > ts(rep)) continue; // after the answer: an autonomous turn, a normal row
    const cl = closers.find((x) => same(x, r) && ts(x) >= ts(send) && before(r, x));
    if (cl) (byReply[cl.key] ||= []).push(r);
    else {
      const w = workings.find((x) => same(x, r) && t >= (x.at ?? ts(x)));
      if (!w) continue;
      if (!steps.has(w)) steps.set(w, []);
      steps.get(w).push(r);
    }
    taken.add(r.key);
  }
  const out = [];
  for (const r of rows) {
    if (taken.has(r.key)) continue;
    if ((r.type === "reply" || r.type === "say") && byReply[r.key]) out.push({ type: "steps", key: "st" + r.key, agent: r.agent, addr: r.addr, ts: byReply[r.key][0].ts, steps: byReply[r.key] });
    out.push(r.type === "working" ? { ...r, steps: steps.get(r) || [] } : r);
  }
  return foldRuns(out);
}

// Two or more loose actions in a row by one agent (no send ties them to a turn, e.g. after a compaction)
// become one "N steps" row, keyed by its first action so it grows in place and keeps its open state.
// A running action stays a row of its own (it shows its live output).
function foldRuns(rows) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) out.push({ type: "steps", key: "run" + run[0].key, agent: run[0].agent, addr: run[0].addr, ts: run[0].ts, steps: run });
    else out.push(...run);
    run = [];
  };
  for (const r of rows) {
    const loose = r.type === "action" && r.status !== "run";
    if (loose && run.length && same(run[0], r)) run.push(r);
    else {
      flush();
      if (loose) run.push(r);
      else out.push(r);
    }
  }
  flush();
  return out;
}

const MINE = new Set(["user_msg", "reply", "say", "pending", "blocked", "note", "working", "waiting"]);

// The feed's rows for a filter, with steps grouped. In an agent chip view, that agent's actions are only
// used for grouping: the ones tied to a send show as steps, the rest stay hidden.
export function feedRows(store, filter, selected) {
  const who = filterAgent(filter);
  if (who === null) return groupSteps(rowsFor(store, filter, selected));
  const rows = rowsFor(store, "all", selected).filter((r) => r.agent === who && (MINE.has(r.type) || r.type === "action"));
  return groupSteps(rows).filter((r) => r.type !== "action");
}
