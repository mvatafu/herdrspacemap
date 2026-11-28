import { isHelper } from "./placement.js";

// Feed filters: "all" (everything), "a2a" (their chat: agent to agent), "agent:<name>" (my conversation with one main agent).
export const BASE_FILTERS = [["all", "everything"], ["a2a", "their chat"]];
const PREFIX = "agent:";

export const agentFilter = (name) => PREFIX + name;
export const filterAgent = (id) => (typeof id === "string" && id.startsWith(PREFIX) ? id.slice(PREFIX.length) : null);

// Main (top-level, non-helper) agents in roster order.
export function mainAgents(roster) {
  return (roster || []).filter((a) => !isHelper(a, roster));
}

export function filterChips(roster) {
  return [...BASE_FILTERS.map(([id, label]) => ({ id, label })), ...mainAgents(roster).map((a) => ({ id: agentFilter(a.name), label: a.name }))];
}

// A selected agent chip whose agent is gone (or became a helper) falls back to everything.
export function resolveFilter(filter, roster) {
  const n = filterAgent(filter);
  if (n === null) return filter;
  return mainAgents(roster).some((a) => a.name === n) ? filter : "all";
}
