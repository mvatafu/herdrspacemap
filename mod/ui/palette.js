// Map palette. Shared by map.js and feed.js.
export const P = {
  bg: "#0e1116", panel: "#151a21", line: "#2a323d", text: "#d7dde5", dim: "#7d8896", faint: "#4a5563",
  // agent status
  idle: "#56d39b", done: "#56d39b", working: "#f0b354", blocked: "#ff6b6b",
  waiting: "#8ea2ff", // turn over, waiting on its background jobs (e.g. its helpers)
  // who
  main: "#6cb6ff",   // a main session (no parent)
  helper: "#f78fb3",  // an agent started by another agent (has a parent)
  // team colours: one per top lead (and its helpers); distinct from status green/amber/red
  teams: ["#6cb6ff", "#f78fb3", "#b392f0", "#4fd6e0", "#ff9f5a", "#c4e05c", "#e08cff", "#8ea2ff"],
  you: "#56d39b",
  // action kinds
  files: "#b392f0", shell: "#79c0ff", other: "#8bd5ca", mcp: "#c9d16b",
  // feed bubbles
  meBg: "#12281f", meLine: "#1f4d3a",
  agentBg: "#132033", agentLine: "#24405f",
  monoBg: "#121519", monoLine: "#232a33",   // a helper talking to itself (muted)
  a2aBg: "#1b1a30", a2aLine: "#3a356e",     // one agent writing to another
};
export const statusColor = (s) => P[s] ?? P.idle;
export const kindColor = (k) => P[k] ?? P.other;
