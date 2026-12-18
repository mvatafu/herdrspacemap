import test from "node:test";
import assert from "node:assert/strict";
import { literalChunks, literalMarkdown, LITERAL_MAX } from "./blocks.js";

test("literalChunks: a short text stays one block", () => {
  assert.deepEqual(literalChunks("a\n  b\n\nc"), ["a\n  b\n\nc"]);
  assert.deepEqual(literalChunks(""), [""]);
});

test("literalChunks: a long text splits at line ends, every block under the limit, nothing lost", () => {
  const text = Array.from({ length: 120 }, (_, i) => `    <Item><Name>part ${i}</Name></Item>`).join("\n");
  const out = literalChunks(text);
  assert.ok(out.length > 1);
  for (const c of out) assert.ok(literalMarkdown(c).length <= LITERAL_MAX);
  assert.equal(out.join("\n"), text);
});

test("literalChunks: one over-long line is cut too, without splitting a character", () => {
  const text = "<a>😀</a>".repeat(900);
  const out = literalChunks(text);
  for (const c of out) assert.ok(literalMarkdown(c).length <= LITERAL_MAX);
  assert.equal(out.join(""), text);
  assert.ok(out.every((c) => c.isWellFormed()));
});
