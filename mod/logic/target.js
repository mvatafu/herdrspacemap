
// The agent the clear/compact buttons act on: the composer's selected @target. null for @all / none / an agent not in the roster.
export function sessionTarget(selected, roster) {
  if (!selected) return null;
  return (roster || []).some((a) => a.name === selected) ? selected : null;
}
