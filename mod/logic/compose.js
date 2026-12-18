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
  if (kind !== "question" && kind !== "permission" && kind !== "submit") return [];
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count) return [];
  if (kind !== "permission") return [String(index + 1)];
  if (!Number.isInteger(cursor) || cursor < 0 || cursor >= count) return [];
  const d = index - cursor;
  return [...Array(Math.abs(d)).fill(d > 0 ? "down" : "up"), "enter"];
}

// A multi-select: digits toggle the options that differ from what is ticked on screen, then `done` leaves the question.
export function multiKeys(want, checked, count, done) {
  if (!Array.isArray(want) || !want.length || !Array.isArray(done) || !done.length) return [];
  if (count > 9 || want.some((i) => !Number.isInteger(i) || i < 0 || i >= count)) return [];
  const on = new Set(checked || []);
  const flip = [];
  for (let i = 0; i < count; i++) if (on.has(i) !== want.includes(i)) flip.push(String(i + 1));
  return [...flip, ...done];
}

// Keys for a card. picked: an option index, or the ticked indexes of a multi-select. polled: the latest poll's prompt.
export function rowKeys(row, picked, polled) {
  const n = (row.options || []).length;
  if (row.kind === "multi") return multiKeys(picked, polled?.checked ?? row.checked, n, row.done);
  return answerKeys(row.kind, picked, n, row.cursor);
}

export const toggled = (list, i) => (list.includes(i) ? list.filter((x) => x !== i) : [...list, i].sort((a, b) => a - b));
export const answeredMulti = (list, options) => `you chose: ${list.map((i) => options[i]).join(", ")}`;
export const polledPrompt = (store, addr) => (store.agents || []).find((a) => a.addr === addr)?.blocked;

export const answerHint = (index, agent) => `sends ${index + 1} to ${agent}`;
export const answeredText = (index, options) => `you chose: ${index + 1}. ${options[index]}`;

export const pageTitle = (row) => row.title || row.again?.title || "";
export const pageAnswer = (row) => row.answered || row.again?.answered || "";

// "question 2 of 3" for a page of a form with several questions, else "".
export function formPlace(row) {
  const n = (row.tabs || []).length, i = (row.tabs || []).indexOf(pageTitle(row));
  return n > 1 && i >= 0 && row.kind !== "submit" ? `question ${i + 1} of ${n}` : "";
}

const same = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

// Every check that must hold before keys go to an agent. liveAgents: [{addr, status}] (the roster).
// Remaining gap: the screen can still change between this check and `hc keys` landing.
export function answerGate(store, row, liveAgents) {
  if (!row || row.type !== "blocked") return { ok: false, reason: "not a prompt" };
  if (row.answered) return { ok: false, reason: "answered" };
  if (row.superseded || row.resolved) return { ok: false, reason: "prompt changed, open its tab" };
  if (rowKeys(row, row.kind === "multi" ? [0] : 0, null).length === 0) return { ok: false, reason: "unsupported" };
  const newest = [...store.rows].reverse().find((r) => r.type === "blocked" && r.addr === row.addr);
  if (newest !== row) return { ok: false, reason: "prompt changed, open its tab" };
  const live = (liveAgents || []).find((a) => a.addr === row.addr);
  if (!live || live.status !== "blocked") return { ok: false, reason: "not blocked" };
  const polled = polledPrompt(store, row.addr);
  if (!polled || polled.kind !== row.kind || polled.title !== row.title || !same(polled.options, row.options)
      || ((row.kind === "submit" || row.kind === "multi") && polled.body !== row.body)
      || (row.kind === "permission" && (polled.cursor !== row.cursor || polled.body !== row.body))) {
    return { ok: false, reason: "prompt changed, open its tab" };
  }
  return { ok: true, reason: "" };
}
