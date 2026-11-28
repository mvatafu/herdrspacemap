import { displayName } from "./displayname.js";

// "clear all": /clear into every agent of the roster, then the map forgets everything except the agents that were skipped.
// Pure parts: who, why one was skipped, when the run is settled, the summary line.

// One entry per address (leads and helpers). An agent without an address cannot be typed to: skipped up front.
export function planClearAll(roster) {
  const seen = new Set();
  const targets = [];
  const skipped = [];
  for (const a of roster || []) {
    if (!a || !a.name) continue;
    if (!a.addr) { skipped.push({ name: a.name, reason: "no address yet" }); continue; }
    if (seen.has(a.addr)) continue;
    seen.add(a.addr);
    targets.push({ name: a.name, addr: a.addr });
  }
  return { targets, skipped };
}

// The refusal text of the slash path -> a short reason for the summary.
export function skipReason(msg) {
  const m = String(msg ?? "");
  if (/gone|no agent/.test(m)) return "gone";
  if (/busy/.test(m)) return "busy";
  if (/input line|unsent text/.test(m)) return /can't see/.test(m) ? "input line not visible" : "text on its input line";
  if (/cannot read/.test(m)) return "terminal unreadable";
  if (/in flight/.test(m)) return "command in flight";
  return "not sent";
}

// A run over `plan.targets`; every target settles exactly once ({ typed: true } or { skip: reason }).
export function newRun(plan) {
  return { total: plan.targets.length, done: {}, skipped: [...plan.skipped] };
}

export function settle(run, target, res) {
  if (run.done[target.addr]) return false; // each agent settles once
  run.done[target.addr] = { name: target.name, typed: Boolean(res?.typed) };
  if (!res?.typed) run.skipped.push({ name: target.name, reason: res?.skip || "not sent" });
  return true;
}

export const runSettled = (run) => Object.keys(run.done).length >= run.total;

export const typedNames = (run) => Object.values(run.done).filter((d) => d.typed).map((d) => d.name);

// "cleared 3 agents · skipped: Bolt (busy), Wasp (text on its input line)"
export function summaryText(typedCount, skipped) {
  const head = typedCount ? `cleared ${typedCount} agent${typedCount === 1 ? "" : "s"}` : "nothing cleared";
  if (!skipped.length) return head;
  return `${head} · skipped: ${skipped.map((s) => `${displayName(s.name)} (${s.reason})`).join(", ")}`;
}

// Watchdog: every target that has not settled counts as skipped ("timed out"). -> how many were forced.
export const CLEAR_WATCHDOG_MS = 45000;
export function forceSettle(run, targets) {
  let n = 0;
  for (const t of targets) if (settle(run, t, { skip: "timed out" })) n++;
  return n;
}

// The set of agents a confirm click is about: compared between the arming click and the confirming one.
export function rosterSig(roster) {
  const p = planClearAll(roster);
  return JSON.stringify([p.targets.map((t) => `${t.addr}:${t.name}`).sort(), p.skipped.map((x) => x.name).sort()]);
}
