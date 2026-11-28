export function hcAddress(machine, addr) {
  return machine ? machine + "/" + addr : addr;
}

export function parseCompose(text, roster, selected) {
  const body = (text || "").trim();
  const fallback = () => ({ recipients: body && selected ? [selected] : [], skipped: [], text: body });
  const m = /^@(\S+)\s*([\s\S]*)$/.exec(body);
  if (!m) return fallback();
  const [, tag, rest] = m;
  const msg = rest.trim();
  const t = tag.toLowerCase();
  let hit = roster.find((a) => a.name.toLowerCase() === t);
  if (!hit) {
    const subs = roster.filter((a) => a.name.toLowerCase().includes(t));
    if (subs.length === 1) hit = subs[0];
  }
  if (!hit) return fallback();
  return { recipients: msg ? [hit.name] : [], skipped: [], text: msg };
}

// For a single-choice question a bare digit selects and submits. A permission prompt gets arrow keys
// from its cursor, then enter (no digit shortcut assumed). Plan and unknown prompts send nothing. Keys are argv elements.
export function answerKeys(kind, index, count, cursor) {
  if (kind !== "question" && kind !== "permission") return [];
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count) return [];
  if (kind === "question") return [String(index + 1)];
  if (!Number.isInteger(cursor) || cursor < 0 || cursor >= count) return [];
  const d = index - cursor;
  return [...Array(Math.abs(d)).fill(d > 0 ? "down" : "up"), "enter"];
}

export const answerHint = (index, agent) => `sends ${index + 1} to ${agent}`;
export const answeredText = (index, options) => `you chose: ${index + 1}. ${options[index]}`;

const same = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

// Every check that must hold before keys go to an agent. liveAgents: [{addr, status}] (the roster).
// Remaining gap: the screen can still change between this check and `hc keys` landing.
export function answerGate(store, row, liveAgents) {
  if (!row || row.type !== "blocked") return { ok: false, reason: "not a prompt" };
  if (row.answered) return { ok: false, reason: "answered" };
  if (row.superseded || row.resolved) return { ok: false, reason: "prompt changed, open its tab" };
  if (answerKeys(row.kind, 0, (row.options || []).length, row.cursor).length === 0) return { ok: false, reason: "unsupported" };
  const newest = [...store.rows].reverse().find((r) => r.type === "blocked" && r.addr === row.addr);
  if (newest !== row) return { ok: false, reason: "prompt changed, open its tab" };
  const live = (liveAgents || []).find((a) => a.addr === row.addr);
  if (!live || live.status !== "blocked") return { ok: false, reason: "not blocked" };
  const polled = (store.agents || []).find((a) => a.addr === row.addr)?.blocked;
  if (!polled || polled.kind !== row.kind || polled.title !== row.title || !same(polled.options, row.options)
      || (row.kind === "permission" && (polled.cursor !== row.cursor || polled.body !== row.body))) {
    return { ok: false, reason: "prompt changed, open its tab" };
  }
  return { ok: true, reason: "" };
}
