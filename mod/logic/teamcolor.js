import { P } from "../ui/palette.js";
import { topOf } from "./placement.js";

// Name of the top lead of an agent (itself if it has no lead).
export function topLead(agent, roster) {
  return topOf(agent, roster) ?? agent.name;
}

// Team colour: top leads sorted by name get P.teams in order; a helper takes its top lead's colour.
export function teamColor(name, roster) {
  const a = roster.find((x) => x.name === name);
  if (!a) return P.dim;
  const top = topLead(a, roster);
  const tops = [...new Set(roster.filter((x) => topOf(x, roster) === null).map((x) => x.name))].sort();
  const i = tops.indexOf(top);
  return i < 0 ? P.dim : P.teams[i % P.teams.length];
}

// Blend a #rrggbb colour over a background by fraction f (opaque result, no alpha needed).
export function tint(color, bg, f) {
  const c = (h, k) => parseInt(h.slice(1 + 2 * k, 3 + 2 * k), 16);
  const out = [0, 1, 2].map((k) => Math.round(c(color, k) * f + c(bg, k) * (1 - f)).toString(16).padStart(2, "0"));
  return "#" + out.join("");
}
