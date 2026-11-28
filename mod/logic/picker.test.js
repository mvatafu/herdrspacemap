import test from "node:test";
import assert from "node:assert/strict";
import { newWatch, startWatch, wantPicker, watchResult, moveSelected, clickKeys, selectedIndex, keyFor, keysArgv } from "./picker.js";

const P = (sel) => ({ title: "Rewind", desc: "d", footer: "Esc to cancel", items: ["a", "b", "c"].map((text, i) => ({ text, sub: "", selected: i === sel })) });

test("watch: wanted until closed, never-seen, or too long", () => {
  const w = newWatch();
  assert.equal(wantPicker(w, 0), null);
  startWatch(w, "t1", 0);
  assert.equal(wantPicker(w, 5000), "t1");
  assert.equal(wantPicker(w, 11000), null); // never appeared
  startWatch(w, "t1", 0);
  assert.equal(watchResult(w, { t1: P(0) }, 1000).title, "Rewind");
  assert.equal(wantPicker(w, 50000), "t1");
  assert.equal(wantPicker(w, 91000), null); // 90 s
});
test("watch: two empty polls after seen stop it", () => {
  const w = newWatch(); startWatch(w, "t1", 0);
  watchResult(w, { t1: P(0) }, 1);
  assert.equal(watchResult(w, { t1: null }, 2), null);
  assert.equal(wantPicker(w, 3), "t1");
  watchResult(w, { t1: null }, 4);
  assert.equal(wantPicker(w, 5), null);
  // a missing addr (deadline) does not count
  startWatch(w, "t1", 0); watchResult(w, { t1: P(0) }, 1); watchResult(w, {}, 2); watchResult(w, {}, 3);
  assert.equal(wantPicker(w, 4), "t1");
});
test("optimistic move, click keys, key names", () => {
  assert.equal(selectedIndex(moveSelected(P(0), 1)), 1);
  assert.equal(selectedIndex(moveSelected(P(2), 1)), 2);
  assert.equal(selectedIndex(moveSelected(P(0), -1)), 0);
  assert.deepEqual(clickKeys(P(0), 2), ["down", "down", "enter"]);
  assert.deepEqual(clickKeys(P(2), 1), ["up", "enter"]);
  assert.deepEqual(clickKeys(P(1), 1), ["enter"]);
  assert.equal(keyFor("escape"), "esc"); assert.equal(keyFor("x"), null);
  assert.deepEqual(keysArgv("m/t1", ["up", "enter"]), ["keys", "m/t1", "up", "enter"]);
});

import { descLines } from "./picker.js";
test("descLines: multi-line, quote lines, no outer blanks", () => {
  const d = "Restore to the point before you sent this message:\n\n│ please add a footer\n│ (7m ago)\n\nThe conversation goes back.\nThe code will be unchanged.";
  assert.deepEqual(descLines(d).map((l) => [l.text, l.quote]), [
    ["Restore to the point before you sent this message:", false], ["", false], ["please add a footer", true], ["(7m ago)", true], ["", false],
    ["The conversation goes back.", false], ["The code will be unchanged.", false]]);
  assert.deepEqual(descLines(""), []);
  assert.deepEqual(descLines(undefined), []);
});

import { newGate, gateBusy, requestBurst, verify, burstDone, resetGate, arrowAllowed, nextRefreshDelay } from "./picker.js";
test("gate: verify then send; busy until burstDone", () => {
  const g = newGate();
  assert.equal(requestBurst(g, P(1), ["down", "enter"], 1000), true);
  assert.equal(requestBurst(g, P(1), ["enter"], 1000), false); // a second click is ignored
  assert.equal(arrowAllowed(g), false);
  assert.deepEqual(verify(g, P(1), 1100), { send: ["down", "enter"] });
  assert.equal(gateBusy(g), true); // keys in flight
  assert.equal(requestBurst(g, P(1), ["enter"], 1100), false);
  burstDone(g);
  assert.equal(gateBusy(g), false);
  assert.equal(arrowAllowed(g), true);
});
test("gate: changed or closed picker sends nothing", () => {
  const g = newGate();
  requestBurst(g, P(0), ["enter"], 0);
  assert.deepEqual(verify(g, P(2), 10), { mismatch: "changed" });
  assert.equal(gateBusy(g), false);
  requestBurst(g, P(0), ["enter"], 0);
  assert.deepEqual(verify(g, { ...P(0), title: "Other" }, 10), { mismatch: "changed" });
  requestBurst(g, P(0), ["enter"], 0);
  assert.deepEqual(verify(g, null, 10), { mismatch: "closed" });
  requestBurst(g, P(0), ["enter"], 0); resetGate(g);
  assert.equal(gateBusy(g), false);
  assert.equal(verify(g, P(0), 1), null);
});
test("gate: a screen that lags behind just-pressed arrows is re-read (3 tries), a stale one is not", () => {
  const g = newGate();
  requestBurst(g, P(2), ["enter"], 1000); // the highlight shown (optimistic) is item 2
  assert.deepEqual(verify(g, P(0), 1100, 1050), { retry: true });
  assert.deepEqual(verify(g, P(1), 1250, 1050), { retry: true });
  assert.deepEqual(verify(g, P(2), 1400, 1050), { send: ["enter"] });
  burstDone(g);
  requestBurst(g, P(2), ["enter"], 3000);
  assert.deepEqual(verify(g, P(0), 3100, 1050), { mismatch: "changed" }); // no recent key
  requestBurst(g, P(2), ["enter"], 4000);
  for (let i = 0; i < 3; i++) assert.deepEqual(verify(g, P(0), 4100, 4050), { retry: true });
  assert.deepEqual(verify(g, P(0), 4100, 4050), { mismatch: "changed" });
});
test("gate: a pending burst expires after 5 s", () => {
  const g = newGate();
  requestBurst(g, P(1), ["enter"], 1000);
  assert.deepEqual(verify(g, P(1), 6001), { mismatch: "expired" });
  assert.equal(gateBusy(g), false);
  requestBurst(g, P(1), ["enter"], 10000);
  assert.deepEqual(verify(g, P(1), 15000), { send: ["enter"] }); // exactly 5 s is still fine
});
test("refresh schedule: 150 ms, 400 ms after keys, then every 700 ms", () => {
  assert.equal(nextRefreshDelay(null), 700);
  assert.equal(nextRefreshDelay(0), 150);
  assert.equal(nextRefreshDelay(150), 250);
  assert.equal(nextRefreshDelay(400), 700);
});

import { pickerSig, pickerChanged } from "./picker.js";
test("pickerChanged: appear, move, error, close", () => {
  const none = pickerSig(null, "");
  assert.equal(pickerChanged(none, pickerSig(null, "")), false);
  assert.equal(pickerChanged(none, pickerSig(P(0), "")), true); // the pop-up appears
  assert.equal(pickerChanged(pickerSig(P(0), ""), pickerSig(P(0), "")), false);
  assert.equal(pickerChanged(pickerSig(P(0), ""), pickerSig(P(1), "")), true);
  assert.equal(pickerChanged(pickerSig(P(0), ""), pickerSig(P(0), "nothing sent")), true);
  assert.equal(pickerChanged(pickerSig(P(0), ""), pickerSig(null, "")), true);
});

import { shownAfterRead } from "./picker.js";
test("shownAfterRead: a transient empty read keeps the pop-up until the watch has closed", () => {
  const n = P(0);
  assert.equal(shownAfterRead(n, P(1), true), n);
  assert.deepEqual(shownAfterRead(null, P(1), true), P(1));
  assert.equal(shownAfterRead(null, P(1), false), null);
  assert.equal(shownAfterRead(null, null, true), null);
});
