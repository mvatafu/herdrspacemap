// MCP tool calls: old collectors send kind "other" and label "mcp__<server>__<tool>";
// new ones send kind "mcp" and label "<server> <tool>". Map the old form to the new one.
export function normalizeAction(ev) {
  if (!ev || typeof ev.label !== "string" || !ev.label.startsWith("mcp__")) return ev;
  if (ev.kind && ev.kind !== "other") return ev;
  const parts = ev.label.split("__");
  if (parts.length < 3 || !parts[1] || !parts.slice(2).join("__")) return ev;
  return { ...ev, kind: "mcp", label: parts[1] + " " + parts.slice(2).join("__") };
}
