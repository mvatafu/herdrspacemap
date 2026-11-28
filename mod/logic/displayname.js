// Agent names as DISPLAYED: first character upper-cased, the rest unchanged. Data is never changed (store keys,
// @mentions, what is sent): only the text drawn goes through this.
export function displayName(name) {
  const s = String(name ?? "");
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Compiled patterns are cached per name set (the roster changes rarely, notes are drawn every frame).
const cache = new Map();
function patternFor(names) {
  const list = [...new Set((names || []).filter(Boolean))].sort((a, b) => b.length - a.length);
  const key = list.join("\u0000");
  if (cache.has(key)) return cache.get(key);
  // not after @ / . / a word character, not before a word character, "/" or ".word" (paths and file names)
  const re = list.length ? new RegExp(`(^|[^@/.\\w])(${list.map(esc).join("|")})(?![\\w/]|\\.\\w)`, "g") : null;
  if (cache.size >= 8) cache.delete(cache.keys().next().value);
  cache.set(key, re);
  return re;
}

// Capitalise known agent names inside a sentence (notes, hints). Only whole words; never an @mention, a path or file
// name, text in `backticks` or "double quotes" (a quoted message, a shell command).
export function displayText(text, names) {
  const re = patternFor(names);
  const str = String(text ?? "");
  if (!re) return str;
  return str.split(/(`[^`]*`|"[^"]*")/).map((part, i) => (i % 2 ? part : part.replace(re, (_m, pre, n) => pre + displayName(n)))).join("");
}

// The dim part of an agent reply card header: " → you", plus " · re <Agent>" when the reply answers another agent's note.
export function replyTail(re) {
  return " → you" + (typeof re === "string" && re ? ` · re ${displayName(re)}` : "");
}
