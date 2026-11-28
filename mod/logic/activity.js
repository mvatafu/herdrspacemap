// Recent work per agent and kind, for the icon badges around a map ring.
// act[agent][kind] = { open: {id: at}, hits: {id: at}, last: {id, status} | null }; times are Date.now() ms.

export const KINDS = ["mcp", "files", "shell"];
export const WINDOW_MS = 5000; // a badge stays this long after the last call of its kind
export const FADE_MS = 700;    // then fades out over this long

export function noteActivity(act, { agent, kind, id, status }, now) {
  if (!agent || !KINDS.includes(kind) || id == null) return;
  const k = ((act[agent] ||= {})[kind] ||= { open: {}, hits: {}, last: null });
  k.hits[id] = now;
  if (status === "run") k.open[id] = now;
  else {
    delete k.open[id];
    k.last = { id, status };
  }
}

export function dropActivity(act, agent) {
  delete act[agent];
}

export function activityBadges(act, agent, now) {
  const out = [];
  for (const kind of KINDS) {
    const k = act[agent]?.[kind];
    if (!k) continue;
    for (const [id, at] of Object.entries(k.hits)) if (now - at > WINDOW_MS + FADE_MS && !(id in k.open)) delete k.hits[id];
    const openIds = Object.keys(k.open);
    const running = openIds.length > 0;
    const times = Object.values(k.hits);
    if (!running && !times.length) continue;
    const lastAt = Math.max(-Infinity, ...times);
    const ids = new Set(openIds);
    for (const [id, at] of Object.entries(k.hits)) if (now - at <= WINDOW_MS) ids.add(id);
    out.push({
      kind,
      running,
      count: Math.max(1, ids.size),
      failed: kind === "shell" && k.last?.status === "err",
      fading: !running && now - lastAt > WINDOW_MS,
      lastId: openIds[openIds.length - 1] ?? k.last?.id ?? null,
    });
  }
  return out;
}

export function activityLive(act, now) {
  return Object.keys(act).some((agent) => activityBadges(act, agent, now).length > 0);
}
