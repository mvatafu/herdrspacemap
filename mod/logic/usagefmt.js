// "claude-opus-5-5[1m]" -> "opus 5.5": drop "claude-" and any [..] suffix, join version digits with ".".
export function shortModel(model) {
  const parts = String(model || "").replace(/\[.*?\]/g, "").replace(/^claude-/, "").split("-");
  if (String(model || "").startsWith("<")) return "";
  const family = parts.filter((p) => /^[a-z]+$/i.test(p));
  if (!family.length) return "";
  const ver = parts.filter((p) => /^\d{1,5}$/.test(p)); // 6+ digit parts are date stamps
  return [family[0], ver.join(".")].filter(Boolean).join(" ");
}

export function ctxWindow(model, ctx) {
  return /\[1m\]/.test(model || "") || ctx > 200000 ? 1000000 : 200000;
}

// "opus 5.5 · 29%", or "" when there is no usage.
export function usageLine(u) {
  if (!u || !u.model) return "";
  if (!Number.isFinite(u.ctx)) return shortModel(u.model); // after a session reset: the model, no %
  const pct = `${Math.round((u.ctx / ctxWindow(u.model, u.ctx)) * 100)}%`;
  const name = shortModel(u.model);
  return name ? `${name} · ${pct}` : pct;
}
