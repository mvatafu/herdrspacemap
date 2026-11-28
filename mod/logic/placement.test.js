import test from "node:test";
import assert from "node:assert/strict";
import { leadOf, isHelper, place } from "./placement.js";

const A = (name, addr, parent = null) => ({ name, addr, parent, status: "idle" });
const roster = [
  A("bolt", "t7a"), A("fern", "t51"), A("wasp", "t4x"),
  ...[1, 2, 3, 4].map((i) => A("bolt_helper" + i, "s" + i, "t7b")),
];
const size = { width: 660, height: 470 };

test("leadOf by name rule and peers", () => {
  for (let i = 1; i <= 4; i++) assert.equal(leadOf(roster[2 + i], roster), "bolt");
  for (const a of roster.slice(0, 3)) assert.equal(leadOf(a, roster), null);
});

test("leadOf prefers a live roster parent", () => {
  const r = [A("bolt", "t1"), A("other", "t2"), A("bolt_x", "t3", "t2")];
  assert.equal(leadOf(r[2], r), "other");
});

test("leadOf longest prefix, nested placed in top lead's box", () => {
  const r = [A("bolt", "a"), A("bolt_ui", "b"), A("bolt_ui_1", "c")];
  assert.equal(leadOf(r[2], r), "bolt_ui");
  assert.equal(leadOf(r[1], r), "bolt");
  const p = place(r, size);
  assert.equal(p.boxes.length, 1);
  assert.equal(p.boxes[0].lead, "bolt");
  const n = p.nodes.find((x) => x.name === "bolt_ui_1");
  const b = p.boxes[0];
  assert.ok(n.x >= b.x && n.x <= b.x + b.w && n.y >= b.y && n.y <= b.y + b.h);
});

test("place top row, team row, box, links", () => {
  const p = place(roster, size);
  const top = p.nodes.filter((n) => !n.lead);
  assert.equal(top.length, 3);
  assert.equal(new Set(top.map((n) => n.y)).size, 1);
  assert.equal(top[0].y, 0.22 * 470);
  const gaps = top.slice(1).map((n, i) => n.x - top[i].x);
  assert.ok(gaps.every((g) => g > 0 && Math.abs(g - gaps[0]) < 1e-9));
  const team = p.nodes.filter((n) => n.lead === "bolt");
  assert.equal(team.length, 4);
  assert.equal(new Set(team.map((n) => n.y)).size, 1);
  assert.equal(team[0].y, 0.68 * 470);
  const g2 = team.slice(1).map((n, i) => n.x - team[i].x);
  assert.ok(g2.every((g) => Math.abs(g - g2[0]) < 1e-9));
  assert.equal(p.boxes.length, 1);
  const b = p.boxes[0];
  assert.equal(b.lead, "bolt");
  for (const n of team) assert.ok(n.x >= b.x && n.x <= b.x + b.w && n.y >= b.y && n.y <= b.y + b.h);
  const links = p.links.filter((l) => l.from === "bolt");
  assert.equal(links.length, 4);
  for (const l of p.links)
    for (let i = 1; i < l.points.length; i++) {
      const [a, c] = [l.points[i - 1], l.points[i]];
      assert.equal((a[0] !== c[0] ? 1 : 0) + (a[1] !== c[1] ? 1 : 0), 1);
    }
});

function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a[0] + t * dx), p.y - (a[1] + t * dy));
}

test("14 under one lead wrap into balanced rows of at most 6", () => {
  const r = [A("boss", "b0")];
  for (let i = 1; i <= 14; i++) r.push(A("boss_w" + i, "w" + i));
  const p = place(r, size);
  const team = p.nodes.filter((n) => n.lead === "boss");
  const ys = [...new Set(team.map((n) => n.y))].sort((a, b) => a - b);
  assert.equal(ys.length, 3);
  assert.deepEqual(ys.map((y) => team.filter((n) => n.y === y).length), [5, 5, 4]);
  assert.equal(ys[1] - ys[0], 110);
  for (let i = 0; i < p.nodes.length; i++)
    for (let j = i + 1; j < p.nodes.length; j++)
      assert.ok(Math.hypot(p.nodes[i].x - p.nodes[j].x, p.nodes[i].y - p.nodes[j].y) >= 60);
  // no link passes within 20 px of a node that is not one of its endpoints
  for (const l of p.links)
    for (const n of p.nodes) {
      if (n.name === l.from || n.name === l.to) continue;
      for (let i = 1; i < l.points.length; i++)
        assert.ok(segDist(n, l.points[i - 1], l.points[i]) >= 20, l.to + " near " + n.name);
    }
});

test("7 wraps 4,3", () => {
  const r = [A("boss", "b0")];
  for (let i = 1; i <= 7; i++) r.push(A("boss_w" + i, "w" + i));
  const team = place(r, size).nodes.filter((n) => n.lead === "boss");
  const ys = [...new Set(team.map((n) => n.y))];
  assert.deepEqual(ys.map((y) => team.filter((n) => n.y === y).length), [4, 3]);
});

test("parent cycle keeps both agents", () => {
  const r = [A("a", "ta", "tb"), A("b", "tb", "ta"), A("c", "tc", "ta")];
  const p = place(r, size);
  assert.deepEqual(p.nodes.map((n) => n.name).sort(), ["a", "b", "c"]);
});

test("two leads get separate non-overlapping boxes with own members", () => {
  const r = [A("x", "x0"), A("y", "y0")];
  for (let i = 1; i <= 3; i++) r.push(A("x_" + i, "xa" + i));
  for (let i = 1; i <= 2; i++) r.push(A("y_" + i, "ya" + i));
  const p = place(r, size);
  assert.equal(p.boxes.length, 2);
  const [b1, b2] = p.boxes;
  assert.ok(b1.x + b1.w <= b2.x || b2.x + b2.w <= b1.x);
  for (const b of p.boxes) {
    const inside = p.nodes.filter((n) => n.lead && n.x >= b.x && n.x <= b.x + b.w && n.y >= b.y && n.y <= b.y + b.h);
    assert.deepEqual(inside.map((n) => n.lead), inside.map(() => b.lead));
    assert.equal(inside.length, b.lead === "x" ? 3 : 2);
  }
});

test("isHelper follows leadOf: parent addr or name prefix", () => {
  const roster = [A("bolt", "t7a"), A("bolt_helper1", "t51", "t7b"), A("solo", "t60"), A("child", "t61", "t60")];
  assert.equal(isHelper(roster[1], roster), true); // parent addr missing, name prefix matches
  assert.equal(isHelper(roster[3], roster), true); // parent addr in roster
  assert.equal(isHelper(roster[0], roster), false);
  assert.equal(isHelper(roster[2], roster), false);
});

import { applyMoves } from "./placement.js";
const R2 = [{ name: "lead", addr: "t1" }, { name: "lead_a", addr: "t2" }, { name: "lead_b", addr: "t3" }];

test("applyMoves with no moves returns the layout unchanged", () => {
  const l = place(R2, { width: 600, height: 400 });
  assert.deepEqual(applyMoves(l, {}), l);
});
test("a moved node takes its new spot; its team box and link follow", () => {
  const l = applyMoves(place(R2, { width: 600, height: 400 }), { lead_a: { x: 50, y: 380 } });
  const a = l.nodes.find((n) => n.name === "lead_a");
  assert.deepEqual([a.x, a.y], [50, 380]);
  const box = l.boxes[0];
  assert.ok(box.x <= 50 - 30 && box.y + box.h >= 380 + 30);
  const link = l.links.find((k) => k.to === "lead_a");
  assert.deepEqual(link.points.at(-1), [50, 380]);
  const lead = l.nodes.find((n) => n.name === "lead");
  assert.deepEqual(link.points[0], [lead.x, lead.y]);
});
test("moving the lead re-routes links from it; moves of unknown names are ignored", () => {
  const l = applyMoves(place(R2, { width: 600, height: 400 }), { lead: { x: 10, y: 20 }, ghost: { x: 1, y: 1 } });
  for (const k of l.links) assert.deepEqual(k.points[0], [10, 20]);
  assert.equal(l.nodes.length, 3);
});
