import test from "node:test";
import assert from "node:assert/strict";
import { teamColor, topLead, tint } from "./teamcolor.js";
import { P } from "../ui/palette.js";

const A = (name, addr, parent = null) => ({ name, addr, parent, status: "idle" });
const roster = [
  A("bolt", "t7a"), A("fern", "t51"), A("wasp", "t4x"),
  A("bolt_s1", "s1", "t7a"), A("bolt_s2", "s2", "t7b"), A("fern_s1", "f1", "t51"),
];

test("three tops get three distinct colours", () => {
  const c = ["bolt", "fern", "wasp"].map((n) => teamColor(n, roster));
  assert.equal(new Set(c).size, 3);
  for (const x of c) assert.ok(P.teams.includes(x));
});

test("helpers match their lead (parent addr and name prefix)", () => {
  assert.equal(teamColor("bolt_s1", roster), teamColor("bolt", roster));
  assert.equal(teamColor("bolt_s2", roster), teamColor("bolt", roster)); // parent addr missing
  assert.equal(teamColor("fern_s1", roster), teamColor("fern", roster));
  assert.equal(topLead(roster[3], roster), "bolt");
});

test("stable regardless of roster order; unknown is dim", () => {
  const r2 = [...roster].reverse();
  for (const a of roster) assert.equal(teamColor(a.name, r2), teamColor(a.name, roster));
  assert.equal(teamColor("nobody", roster), P.dim);
});

test("tint blends", () => {
  assert.equal(tint("#ffffff", "#000000", 0.5), "#808080");
});
