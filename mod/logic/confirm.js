// Two-click confirm. state: null | { key, at }. press() -> { state, act }.
export const CONFIRM_MS = 4000;

export function press(state, key, now, ttl = CONFIRM_MS) {
  if (state && state.key === key && now - state.at <= ttl) return { state: null, act: true };
  return { state: { key, at: now }, act: false };
}

export const armed = (state, key, now, ttl = CONFIRM_MS) => Boolean(state && state.key === key && now - state.at <= ttl);
