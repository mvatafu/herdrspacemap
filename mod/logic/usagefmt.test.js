import test from "node:test";
import assert from "node:assert/strict";
import { shortModel, ctxWindow, usageLine } from "./usagefmt.js";

test("shortModel", () => {
  assert.equal(shortModel("claude-opus-5-5"), "opus 5.5");
  assert.equal(shortModel("claude-sonnet-4-6"), "sonnet 4.6");
  assert.equal(shortModel("claude-opus-5-5[1m]"), "opus 5.5");
  assert.equal(shortModel("claude-haiku-5"), "haiku 5");
  assert.equal(shortModel("weird"), "weird");
  assert.equal(shortModel("claude-fable-5-2"), "fable 5.2");
  assert.equal(shortModel("12345"), "");
  assert.equal(shortModel("<synthetic>"), "");
  assert.equal(shortModel("claude-haiku-5-5-20261001"), "haiku 5.5");
  assert.equal(shortModel("claude-3-5-sonnet-20241022"), "sonnet 3.5");
  assert.equal(shortModel(""), "");
});
test("ctxWindow", () => {
  assert.equal(ctxWindow("claude-opus-5-5", 58370), 200000);
  assert.equal(ctxWindow("claude-opus-5-5[1m]", 10), 1000000);
  assert.equal(ctxWindow("claude-opus-5-5", 250000), 1000000);
  assert.equal(ctxWindow("claude-opus-5-5", 200000), 200000);
});
test("usageLine", () => {
  assert.equal(usageLine({ model: "claude-opus-5-5", ctx: 58370 }), "opus 5.5 · 29%");
  assert.equal(usageLine({ model: "claude-opus-5-5[1m]", ctx: 250000 }), "opus 5.5 · 25%");
  assert.equal(usageLine(undefined), "");
  assert.equal(usageLine({}), "");
  assert.equal(usageLine({ model: "claude-opus-5-5", ctx: 0 }), "opus 5.5 · 0%");
});
test("usageLine with unknown model shows only the percentage", () => {
  assert.equal(usageLine({ model: "<synthetic>", ctx: 58370 }), "29%");
  assert.equal(usageLine({ model: "123", ctx: 100000 }), "50%");
  assert.equal(usageLine({ model: "claude-haiku-5-5-20261001", ctx: 100000 }), "haiku 5.5 · 50%");
});
