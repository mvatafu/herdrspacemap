import { topOf } from "./placement.js";

// A helper's own end-of-turn text after another agent wrote to it: what it says in its session, not what it
// sends back (that arrives as an a2a message). The person rarely reads it, so the feed shows it muted and short.
export function isMonologue(r, roster) {
  if ((r?.type !== "reply" && r?.type !== "say") || typeof r.re !== "string" || !r.re) return false;
  const a = roster.find((x) => x.name === r.agent);
  return Boolean(a) && topOf(a, roster) !== null;
}

// The first `maxLines` non-blank lines, at most `maxChars` characters in all; `cut` when anything was left out.
export function previewText(text, maxLines, maxChars) {
  const all = String(text || "").split("\n").filter((l) => l.trim());
  let out = all.slice(0, maxLines).join("\n");
  let cut = all.length > maxLines;
  if (out.length > maxChars) { out = out.slice(0, maxChars) + "…"; cut = true; }
  return { text: out, cut };
}
