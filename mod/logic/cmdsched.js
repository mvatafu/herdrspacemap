// When to ask the collector for slash-command lists (`poll --cmds`): after (re)boot, then at most every 60 s;
// a failed or empty attempt is retried, but not more than once every 10 s. Pure; the caller supplies the clock.
export const CMDS_EVERY_MS = 60000;
export const CMDS_RETRY_MS = 10000;

export const newSched = () => ({ last: null, tried: null });

export function wantCmds(st, now) {
  if (st.tried != null && now - st.tried < CMDS_RETRY_MS) return false;
  return st.last == null || now - st.last >= CMDS_EVERY_MS;
}

export function triedCmds(st, now) {
  st.tried = now;
}

// The response to a poll that carried --cmds.
export function gotCmds(st, now, ok) {
  if (ok) st.last = now;
}
