// A slash send refused because the agent's input line has text (maybe only Claude's ghost suggestion).
// One pending request per target addr; the person may "send anyway" or "cancel". Pure; the caller supplies the clock.
export const DRAFT_TTL_MS = 60000;

export function setDraft(map, addr, req, now) {
  map[addr] = { ...req, addr, at: now };
}

export function activeDraft(map, addr, now, ttl = DRAFT_TTL_MS) {
  const d = map[addr];
  if (!d) return null;
  if (now - d.at > ttl) { delete map[addr]; return null; }
  return d;
}

// "send anyway": returns the request (once) and forgets it.
export function takeDraft(map, addr, now, ttl = DRAFT_TTL_MS) {
  const d = activeDraft(map, addr, now, ttl);
  delete map[addr];
  return d;
}

// "cancel", or any new send to that target.
export function dropDraft(map, addr) {
  delete map[addr];
}
