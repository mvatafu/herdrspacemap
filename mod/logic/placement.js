// Map placement: pure geometry, pixels, origin top-left, x/y are node centres.
const ROW_GAP = 110;
const BOX_PAD = 40;
const MAX_ROW = 6;

export function leadOf(agent, roster) {
  if (agent.parent) {
    const p = roster.find((a) => a.addr === agent.parent && a.name !== agent.name);
    if (p) return p.name;
  }
  let best = null;
  for (const a of roster) {
    if (a.name === agent.name) continue;
    if (agent.name.startsWith(a.name + "_") && (!best || a.name.length > best.length)) best = a.name;
  }
  return best;
}

// An agent is a helper iff it has a lead (same rule as the team grouping).
export const isHelper = (agent, roster) => leadOf(agent, roster) !== null;

// Top lead of an agent. Follows the chain; if it runs into a cycle, the first
// agent on the cycle is the top (an agent on a cycle is itself a top).
export function topOf(agent, roster) {
  const path = [agent.name];
  let cur = agent;
  for (;;) {
    const l = leadOf(cur, roster);
    if (!l) return cur.name === agent.name ? null : cur.name;
    if (path.includes(l)) return l === agent.name ? null : l;
    path.push(l);
    cur = roster.find((a) => a.name === l);
  }
}

// Balanced rows of at most 6: 14 -> 5,5,4; 7 -> 4,3.
function rowSizes(n) {
  if (n <= 0) return [];
  const rows = Math.ceil(n / MAX_ROW);
  const per = Math.ceil(n / rows);
  const out = [];
  for (let left = n; left > 0; left -= per) out.push(Math.min(per, left));
  return out;
}

function layoutRows(items, x0, width, y0) {
  const out = [];
  let i = 0;
  rowSizes(items.length).forEach((count, r) => {
    for (let k = 0; k < count; k++, i++) {
      out.push({ item: items[i], x: x0 + (width * (k + 1)) / (count + 1), y: y0 + r * ROW_GAP });
    }
  });
  return out;
}

function dedupe(points) {
  return points.filter((p, i) => !i || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
}

export function place(roster, { width, height }) {
  const tops = [];
  const teams = new Map();
  for (const a of roster) {
    const top = topOf(a, roster);
    if (top === null) tops.push(a);
    else {
      if (!teams.has(top)) teams.set(top, []);
      teams.get(top).push(a);
    }
  }
  const nodes = layoutRows(tops, 0, width, 0.22 * height).map(({ item, x, y }) => ({
    name: item.name, addr: item.addr, x, y, lead: null,
  }));
  const withTeam = tops.filter((t) => (teams.get(t.name) || []).length);
  const total = withTeam.reduce((s, t) => s + teams.get(t.name).length, 0);
  const boxes = [];
  const links = [];
  let x0 = 0;
  for (const t of withTeam) {
    const list = teams.get(t.name);
    const slice = (width * list.length) / total;
    const mine = layoutRows(list, x0, slice, 0.68 * height).map(({ item, x, y }) => ({
      name: item.name, addr: item.addr, x, y, lead: t.name,
    }));
    x0 += slice;
    nodes.push(...mine);
    const xs = mine.map((n) => n.x);
    const ys = mine.map((n) => n.y);
    const bx = Math.min(...xs) - BOX_PAD;
    const by = Math.min(...ys) - BOX_PAD;
    boxes.push({
      lead: t.name, x: bx, y: by,
      w: Math.max(...xs) + BOX_PAD - bx,
      h: Math.max(...ys) + BOX_PAD - by,
    });
    const from = nodes.find((n) => n.name === t.name);
    const gutter = bx + BOX_PAD - 30;
    const bus = Math.min(...ys) - 55;
    for (const n of mine) {
      const pts = n.y === Math.min(...ys)
        ? [[from.x, from.y], [from.x, bus], [n.x, bus], [n.x, n.y]]
        : [[from.x, from.y], [from.x, bus], [gutter, bus], [gutter, n.y - 55], [n.x, n.y - 55], [n.x, n.y]];
      links.push({ from: t.name, to: n.name, points: dedupe(pts) });
    }
  }
  return { nodes, boxes, links };
}

// Positions the person dragged (world coords by name) on top of an automatic layout. Moved nodes take their spot;
// a team's box is refitted and links touching a moved node are re-routed as a simple elbow.
export function applyMoves(layout, moves) {
  const has = (n) => moves && Object.hasOwn(moves, n);
  if (!layout.nodes.some((n) => has(n.name))) return layout;
  const nodes = layout.nodes.map((n) => (has(n.name) ? { ...n, x: moves[n.name].x, y: moves[n.name].y } : n));
  const at = new Map(nodes.map((n) => [n.name, n]));
  const boxes = layout.boxes.map((b) => {
    const team = nodes.filter((n) => n.lead === b.lead);
    if (!team.some((n) => has(n.name))) return b;
    const xs = team.map((n) => n.x), ys = team.map((n) => n.y);
    const bx = Math.min(...xs) - BOX_PAD, by = Math.min(...ys) - BOX_PAD;
    return { ...b, x: bx, y: by, w: Math.max(...xs) + BOX_PAD - bx, h: Math.max(...ys) + BOX_PAD - by };
  });
  const links = layout.links.map((k) => {
    if (!has(k.from) && !has(k.to)) return k;
    const f = at.get(k.from), t = at.get(k.to);
    const mid = f.y + (t.y - f.y) / 2;
    return { ...k, points: dedupe([[f.x, f.y], [f.x, mid], [t.x, mid], [t.x, t.y]]) };
  });
  return { nodes, boxes, links };
}
