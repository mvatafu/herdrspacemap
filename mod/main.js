import { View, div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, TextareaState, h_resizable, v_resizable, resizable_panel } from "gpui-base";
import { exec, hc, run, nextCommand, props as hostProps, spaces, panes, terminals, theme, checking, shared, setShared, openOverlay } from "herdr";
import { COLLECTOR_B64, COLLECTOR_VERSION } from "./collector_text.js";
import { createStore, applyPoll, settleFirstPoll, markRead, addPending, settlePending, addNote, clearAgentFeed, clearAllFeed, restoreLine, applyLocalRewind } from "./logic/store.js";
import { rowKeys, answerGate, hcAddress, answeredText, answeredMulti, toggled, polledPrompt } from "./logic/compose.js";
import { buildSendArgv, sendError, skippedLine, cycleNext, planSend, planLine, lineHint, draftCheck, keysArgv, shellArgv, shellOutcome, shellExecTimeout, inFlight, parseCwd, capOutput, shellRowText } from "./logic/send.js";
import { markSent, dropWorking, sweepWorking, hasWorking, peekAddrs, applyPeek, prunePeek, adoptWorking, lastMessageAt, liveStatus } from "./logic/working.js";
import { filterAgent } from "./logic/filters.js";
import { newSched, wantCmds, triedCmds, gotCmds } from "./logic/cmdsched.js";
import { newWatch, startWatch, stopWatch, wantPicker, watchResult, pickerSig, pickerChanged, moveSelected, shownAfterRead, restoreChoice, clickKeys, keyFor, keysArgv as pickKeysArgv, newGate, gateBusy, requestBurst, verify, burstDone, resetGate, arrowAllowed, nextRefreshDelay } from "./logic/picker.js";
import { planClearAll, skipReason, newRun, settle, runSettled, typedNames, summaryText, forceSettle, rosterSig, CLEAR_WATCHDOG_MS } from "./logic/clearall.js";
import { suggestions, onKey as slashKey, mergeCommands, pruneCommands } from "./logic/slash.js";
import { setDraft, takeDraft, dropDraft } from "./logic/draftwait.js";
import { press, CONFIRM_MS } from "./logic/confirm.js";
import { renderComposer } from "./ui/composer.js";
import { renderMap, renderChips } from "./ui/map.js";
import { renderPopup } from "./ui/popup.js";
import { renderFeed } from "./ui/feed.js";
import { toggleOpen, shouldRedraw, tailLines } from "./logic/feedfmt.js";
import { activityLive } from "./logic/activity.js";
import { VP0, zoomAt, nextLayout } from "./logic/viewport.js";

const WRITER = [
  "import sys, base64, os",
  "d = os.path.expanduser('~/.local/share/agent-map')",
  "os.makedirs(d, exist_ok=True)",
  "tmp = d + '/agent_map_collector.py.tmp.%d' % os.getpid()",
  "open(tmp, 'wb').write(base64.b64decode(sys.argv[1]))",
  "os.replace(tmp, d + '/agent_map_collector.py')",
].join("\n");

const POPUP_LINES = 6; // what the popup draws
const firstLine = (s) => (s || "").split("\n").find((l) => l.trim()) || "";
const bare = (addr) => (addr == null ? addr : String(addr).replace(/^.*\//, ""));

export default class AgentMap extends View {
  init(props, cx) {
    const p = { ...(hostProps() ?? {}), ...(props ?? {}) };
    if (p.popup) { // popup copy: reads shared state only. No install, no polling, no server call.
      this.popup = true;
      this.alive = true;
      if (checking()) return;
      // UI-only redraw so "running Ns" counts while the command runs. No server call.
      this.timer = cx.timer.every(1000, (cx) => {
        if (!this.alive) return;
        const sel = shared("agent-map.popup") || {};
        if ((shared("agent-map.running") || {}).running?.[sel.id]) cx.notify();
      });
      return;
    }
    this.space = p.space ?? null;
    this.paneId = p.pane ?? null; // this copy's own pane
    this.machine = p.machine ?? null;
    this.store = createStore();
    try { // "clear" point of this (machine, space): survives a closed and reopened tab (host shared state)
      // The old key held map-only clears (the sessions still had that history): dropped once, never read.
      if (shared(this.oldClearKey()) != null) setShared(this.oldClearKey(), null);
      const ag = shared(this.clearKey())?.agents;
      if (ag && typeof ag === "object") for (const [k, v] of Object.entries(ag)) if (Number.isFinite(v) && v > 0) this.store.agentCutoff[k] = v;
      const gl = shared(this.clearKey())?.global;
      if (gl && Number.isFinite(gl.seq) && gl.seq > 0) { this.store.globalCutoff = gl.seq; this.store.globalKeep = Array.isArray(gl.keep) ? gl.keep.filter((x) => typeof x === "string") : []; }
      const rw = shared(this.rewindKey());
      if (rw && typeof rw === "object") for (const [k, v] of Object.entries(rw)) if (Array.isArray(v)) this.store.rewinds[k] = v.filter((x) => Number.isFinite(x?.to) && Number.isFinite(x?.seq));
    } catch (_e) { /* no stored cutoff */ }
    this.selected = null; // no recipient until the person picks one: nothing ever goes to everyone
    this.confirm = null;
    this.draftWait = {};
    this.pickWatch = newWatch();
    this.pickGate = newGate();
    this.pickFocus = cx.focus_handle(); // the pop-up's keyboard focus
    this.pickFocusFailed = false;
    this.lastKeyAt = -Infinity;
    this.nextRefreshAt = 0;
    this.pickFetching = false;
    this.pickLoop = false;
    this.burstAfter = false;
    this.pickerError = "";
    this.picker = null; // the parsed picker of the watched agent (null: no pop-up)
    this.repoll = false;
    this.cmdSched = newSched();
    this.customCmds = {}; // addr -> [{name, desc, src}]
    this.slashIdx = 0;
    this.slashClosedFor = null; // input text for which Esc closed the list
    this.size = null;
    this.error = null;
    this.filter = "all";
    this.open = new Set(); // expanded feed rows
    this.autoOpened = new Set(); // opened by themselves (running > 10 s)
    this.userClosed = new Set(); // closed by the person while running: never auto-open again
    this.feedScroll = ScrollHandle.new();
    this.atBottom = true;
    this.fromBottom = 0;
    this.feedH = 400;
    this.feedSeen = null; // {key, count} of the last rendered rows
    this.remote = null; // collector path on the machine, once its home is known
    this.ready = false; // collector installed and version-checked
    this.booting = false;
    this.bootFails = 0;
    this.nextBoot = 0;
    this.alive = true;
    this.rootSize = null;
    this.inflight = false;
    this.wasShown = false;
    this.lastAgents = "";
    this.popupOpen = false; // a popup is showing shared state: only then is it published
    this.pick = new Map(); // blocked row key -> chosen option index
    this.answerState = new Map(); // blocked row key -> {busy, error}
    this.pulseGo = new Set(); // pulse keys whose dot has been sent to the receiver
    this.pulseSeen = new Set();
    this.firstPoll = { polled: false };
    this.lastShared = "";
    this.revealKey = null;
    this.flash = new Set(); // agents whose ring flashes green after a send
    this.sending = new Set(); // addrs with a slash command or ! run in flight: one at a time
    this.sentBlocks = new Set(); // code blocks whose send button says "sent"
    this.copied = null; // feed row key whose copy button says "copied"
    this.input = TextareaState.new({ placeholder: "message…  (@name, /cmd, !shell)" });
    this.input.set_auto_grow(1, 8);
    this.input.set_soft_wrap(true);
    this.loadUi();
    this.inputLen = 0;
    this.hint = ""; // what the composer says a / or ! line will do
    this.input.on("change", (_e, cx) => {
      const v = this.input.value();
      // A paste (a jump of more than one character) leaves the cursor at the end of what was pasted.
      const r = this.input.selected_range();
      if (v.length - this.inputLen > 1 && r.start === r.end && r.end < v.length && !v.slice(r.end).trim()) {
        this.input.set_selected_range({ start: v.length, end: v.length });
      }
      this.inputLen = v.length;
      const h = /^\s*[@/!]/.test(v) ? lineHint(v, this.roster(), this.selected) : "";
      this.slashIdx = 0;
      const was = this.slashShown;
      this.slashShown = this.slashList().length > 0;
      if (h !== this.hint) { this.hint = h; cx.notify(); } else if (was || this.slashShown) cx.notify();
    });
    this.input.on("submit", (e, cx) => {
      if (e?.shift) return; // Shift-Enter never submits
      this.send(this.input.value().replace(/\n$/, ""), cx);
    });
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (!this.alive) return;
        if (c === "focus") this.input.focus();
      }
    });
    // No server call here: the first boot waits for the tab to be shown (tick).
    this.timer = cx.timer.every(1500, (cx) => this.tick(cx));
  }

  // Layout, legend, zoom and dragged positions: kept per space so a reopened tab looks the same.
  uiKey() { return `agent-map.ui.${this.machine ?? ""}.${this.space ?? ""}`; }
  loadUi() {
    let u = null;
    try { u = shared(this.uiKey()); } catch (_e) { /* none yet */ }
    u = u && typeof u === "object" ? u : {};
    this.layout = u.layout === "stacked" ? "stacked" : "side";
    this.legendHidden = Boolean(u.legendHidden);
    this.moves = u.moves && typeof u.moves === "object" ? u.moves : {};
    this.split = u.split && typeof u.split === "object" ? u.split : {};
    this.vp = { ...VP0 };
    this.mapEdit = false;
  }
  saveUi() {
    try {
      setShared(this.uiKey(), { layout: this.layout, legendHidden: this.legendHidden, moves: this.moves, split: this.split });
    } catch (_e) { /* not fatal */ }
  }
  toggleLayout(cx) { this.layout = nextLayout(this.layout); this.saveUi(); cx.notify(); }
  toggleLegend(cx) { this.legendHidden = !this.legendHidden; this.saveUi(); cx.notify(); }
  toggleEdit(cx) { this.mapEdit = !this.mapEdit; cx.notify(); }
  autoArrange(cx) { this.moves = {}; this.vp = { ...VP0 }; this.saveUi(); cx.notify(); }
  resetMap(cx) { this.vp = { ...VP0 }; cx.notify(); }
  zoomMap(f, cx) {
    const s = this.size ?? { width: 600, height: 440 };
    this.vp = zoomAt(this.vp ?? VP0, f, s.width / 2, s.height / 2);
    cx.notify();
  }

  // Suggestions for the input as typed now ([] when closed with Esc for this exact text).
  slashList() {
    const v = this.input.value();
    if (this.slashClosedFor === v) return [];
    const a = !this.selected ? null : this.roster().find((x) => x.name === this.selected);
    return suggestions(v, a ? this.customCmds[a.addr] : []);
  }

  // A key while the list is open. Returns true when handled (Tab then does not cycle agents).
  slashKey(keystroke, cx) {
    const list = this.slashList();
    const r = slashKey(keystroke, this.slashIdx, list);
    if (!r) return false;
    if (r.complete) this.slashComplete(r.complete, cx);
    else if (r.close) { this.slashClosedFor = this.input.value(); this.slashShown = false; }
    else this.slashIdx = r.idx;
    cx.notify();
    return true;
  }

  slashComplete(item, cx) {
    this.input.set_value(item.text);
    this.input.focus();
    cx.notify();
  }

  // The host calls close() when the copy goes (not while hidden).
  async close() {
    this.alive = false;
    if (this.popup) { try { setShared("agent-map.popup", null); } catch (_e) { /* shutting down */ } }
    this.timer?.cancel();
    this.feedScroll?.release();
    this.input?.release();
  }

  openPopup(agent, id) {
    this.popupOpen = true;
    this.popupId = id;
    setShared("agent-map.popup", { space: this.space, agent, id });
    this.publishRunning();
    openOverlay({ mod: "agent-map", kind: "popup", key: "agent-map-popup", width: 360, props: { popup: true } });
  }

  // The command the open popup shows (running, or recently ended), tail cut to what it draws.
  // Published only while a popup is open, and only when it changed.
  publishRunning() {
    if (this.popupOpen && !shared("agent-map.popup")) { // the popup closed and cleared its marker
      this.popupOpen = false;
      this.popupId = null;
    }
    const running = {};
    const ended = {};
    if (this.popupOpen) {
      const id = this.popupId;
      for (const [agent, list] of Object.entries(this.store.calls)) {
        for (const c of list) if (c.id === id) running[id] = { agent, label: c.label, since: c.since, tail: tailLines(c.tail, POPUP_LINES), out_lines: c.out_lines, source: c.source };
      }
      const e = this.store.ended[id];
      if (e && !running[id]) {
        const row = this.store.rows.find((r) => r.type === "action" && r.id === id);
        ended[id] = { agent: e.agent, label: e.label, status: e.status, tail: tailLines(row?.out_tail ?? "", POPUP_LINES), source: row?.source };
      }
    }
    const v = this.popupOpen ? { running, ended } : null;
    const sig = JSON.stringify(v);
    if (sig === this.lastShared) return;
    const hadValue = this.lastShared !== "";
    this.lastShared = sig;
    if (v || hadValue) setShared("agent-map.running", v);
  }

  // "show in chat" from the popup: open that row and scroll to it.
  takeReveal(cx) {
    const id = shared("agent-map.reveal");
    if (!id) return;
    setShared("agent-map.reveal", null);
    const key = "a" + id;
    if (!this.store.rows.some((r) => r.key === key)) return;
    this.filter = "all";
    this.open.add(key);
    this.atBottom = false;
    this.fromBottom = this.feedH || 400;
    this.revealKey = key;
    cx.notify();
  }

  // New pulses: send the dot on its way a moment after it is drawn at the sender, flash the receiver.
  startPulses(cx) {
    for (const p of this.store.pulses) {
      if (this.pulseSeen.has(p.key)) continue;
      this.pulseSeen.add(p.key);
      cx.spawn(async (cx) => {
        await cx.sleep(80);
        this.pulseGo.add(p.key);
        if (this.alive) cx.notify();
        await cx.sleep(900);
        this.flash.add(p.to);
        if (this.alive) cx.notify();
        await cx.sleep(900);
        this.flash.delete(p.to);
        if (this.alive) cx.notify();
      });
    }
  }

  toggleRow(key, cx) {
    const r = this.store.rows.find((x) => x.key === key);
    toggleOpen(this, key, r?.type === "action" && r.status === "run");
    if (this.atBottom) this.fromBottom = 0;
    cx.notify();
  }

  // The "copy" button of an expanded action row. Writes only to the clipboard.
  copyText(key, text, cx) {
    cx.write_to_clipboard(text);
    this.copied = key;
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(1200);
      if (this.copied === key) this.copied = null;
      if (this.alive) cx.notify();
    });
  }

  setFilter(f, cx) {
    this.filter = f;
    const who = filterAgent(f);
    if (who !== null) this.select(who, cx); // an agent chip also aims the composer at it (same state as Tab)
    this.atBottom = true;
    this.fromBottom = 0;
    this.feedSeen = null;
    cx.notify();
  }

  clearKey() {
    return `agent-map.cleared2.${this.machine ?? ""}.${this.space ?? ""}`;
  }

  rewindKey() {
    return `agent-map.rewind.${this.machine ?? ""}.${this.space ?? ""}`;
  }

  saveRewinds() {
    try { setShared(this.rewindKey(), { ...this.store.rewinds }); } catch (_e) { /* stays in memory */ }
  }

  // --- picker pop-up (/rewind, /resume, /model …): the agent's own screen, driven only by the person's keys ---
  // Refreshed with the light `picker` subcommand (one hc read), not a full poll: after keys at ~150 and ~400 ms,
  // otherwise every ~700 ms while the pop-up is open.
  pickerAddr() { return this.pickWatch.addr; }

  async fetchPicker(addr) {
    const r = await exec("python3", [this.remote, "picker", `--space=${this.space}`, addr], { ...this.on(), timeout: 6000 });
    if (r.code !== 0) throw new Error(firstLine(r.stderr) || "picker exited " + r.code);
    const o = JSON.parse(r.stdout.trim().split("\n").pop());
    return o.picker && addr in o.picker ? o.picker[addr] : undefined;
  }

  // The picker shown changed: the first time it appears the pop-up takes the keyboard; when it goes the text box comes back.
  setPicker(next, cx) {
    const prev = this.picker;
    this.picker = next;
    if (!prev && next) this.focusSoon(cx, () => this.focusPicker(cx)); // FocusHandle.focus() on the pop-up's tracked element
    else if (prev && !next) this.focusSoon(cx, () => this.input.focus()); // InputState.focus(): the composer's input again
  }

  // Give the pop-up the keyboard. If that is not possible the composer's text box stays and the footer says so.
  focusPicker(cx) {
    if (!this.picker) return;
    try {
      this.pickFocus.focus();
      if (this.pickFocusFailed) { this.pickFocusFailed = false; cx.notify(); }
    } catch (_e) {
      if (!this.pickFocusFailed) { this.pickFocusFailed = true; this.pickerError = "the pop-up could not take the keyboard: use the buttons"; cx.notify(); }
    }
  }

  focusSoon(cx, fn) {
    cx.spawn(async (cx) => {
      await cx.sleep(60); // the next render has to put the element on screen first
      if (this.alive) { try { fn(); } catch (_e) { /* not on screen */ } }
    });
  }

  startPicker(addr, cx) {
    startWatch(this.pickWatch, addr, Date.now());
    resetGate(this.pickGate);
    this.pickerError = "";
    this.setPicker(null, cx);
    this.nextRefreshAt = Date.now() + 250;
    this.pickerLoop(cx);
  }

  stopPicker(cx) {
    stopWatch(this.pickWatch);
    resetGate(this.pickGate);
    this.setPicker(null, cx);
    cx.notify();
  }

  pickerLoop(cx) {
    if (this.pickLoop) return;
    this.pickLoop = true;
    cx.spawn(async (cx) => {
      try {
        while (this.alive && this.pickWatch.addr) {
          await cx.sleep(50);
          if (!this.alive || !this.pickWatch.addr) break;
          if (!this.isShown() || !wantPicker(this.pickWatch, Date.now())) { this.stopPicker(cx); break; } // hidden or expired: the loop ends
          if (this.pickFetching || Date.now() < this.nextRefreshAt) continue;
          await this.pickerRefresh(cx);
        }
      } finally {
        this.pickLoop = false;
      }
    });
  }

  async pickerRefresh(cx) {
    const addr = this.pickWatch.addr;
    if (!addr) return;
    this.pickFetching = true;
    const t0 = Date.now();
    let fresh;
    try {
      fresh = await this.fetchPicker(addr);
    } catch (_e) {
      fresh = undefined; // a failed read changes nothing
    }
    this.pickFetching = false;
    if (!this.alive || this.pickWatch.addr !== addr) return;
    const now = Date.now();
    this.nextRefreshAt = now + nextRefreshDelay(now - this.lastKeyAt > 1000 ? null : now - this.lastKeyAt);
    if (fresh === undefined) return;
    const before = pickerSig(this.picker, this.pickerError);
    if (!wantPicker(this.pickWatch, now)) { this.stopPicker(cx); return; }
    // while keys are being typed the highlight shown is the person's; a read that started before the last key would undo it
    const next = watchResult(this.pickWatch, { [addr]: fresh }, now);
    if (!(this.lastKeyAt > t0 && next)) this.setPicker(shownAfterRead(next, this.picker, Boolean(this.pickWatch.addr)), cx);
    if (this.picker) this.focusPicker(cx); // keep the keyboard on the pop-up after every read
    if (this.burstAfter) { this.burstAfter = false; burstDone(this.pickGate); }
    const pend = this.pickGate.pending;
    if (pend && t0 >= pend.at) {
      const v = verify(this.pickGate, next, now, this.lastKeyAt);
      if (v?.send) {
        const rc = restoreChoice(next, v.send); // "Restore … conversation" on the second menu: rewind the map chat now
        const who = this.roster().find((a) => a.addr === addr)?.name;
        this.pickerKeys(v.send, cx, rc && who ? (cx) => {
          applyLocalRewind(this.store, who, rc.quote);
          this.saveRewinds();
          this.drainRestore(cx);
          this.followLatest(cx);
        } : null);
      }
      else if (v?.retry) this.nextRefreshAt = now + 150;
      else if (v?.mismatch) {
        this.pickerError = v.mismatch === "expired" ? "picker changed — click again" : v.mismatch === "closed" ? "the picker closed: nothing sent" : "the picker changed: nothing sent, check and try again";
      }
    } else if (pend) this.nextRefreshAt = now; // that read is older than the click: read again
    if (!this.pickWatch.addr) { this.setPicker(null, cx); }
    if (pickerChanged(before, pickerSig(this.picker, this.pickerError))) cx.notify();
  }

  // Type keys into the watched agent (one hc keys call); a refresh follows at ~150 ms.
  pickerKeys(keys, cx, onOk) {
    const addr = this.pickWatch.addr;
    if (!addr || !keys.length) return;
    const argv = pickKeysArgv(hcAddress(this.machine, addr), keys);
    this.lastKeyAt = Date.now();
    this.nextRefreshAt = this.lastKeyAt + 150;
    cx.spawn(async (cx) => {
      let err = "";
      try {
        const r = await hc(argv);
        if (r.code !== 0) err = `not sent: keys to the picker: ` + (sendError(r.stderr) || "hc exited " + r.code);
      } catch (e) {
        err = `not sent: keys to the picker: ` + firstLine(String(e?.message ?? e));
      }
      this.burstAfter = this.pickGate.burst; // the burst ends with the next screen read
      if (!err && onOk) onOk(cx); // only after hc keys returned 0
      if (err) { this.pickerError = err; resetGate(this.pickGate); this.burstAfter = false; addNote(this.store, err); this.followLatest(cx); }
      else if (this.pickerError) { this.pickerError = ""; cx.notify(); }
      this.lastKeyAt = Date.now();
      this.nextRefreshAt = Math.min(this.nextRefreshAt, this.lastKeyAt + 150);
    });
  }

  pickerKey(keystroke, cx) {
    if (!this.picker) return false;
    const k = keyFor(keystroke);
    if (!k) return false;
    if (k === "esc") { this.pickerKeys([k], cx); this.stopPicker(cx); return true; }
    if (k === "enter") { this.pickerBurst(["enter"], cx); return true; }
    if (!arrowAllowed(this.pickGate)) return true; // an Enter/click is being verified or typed
    this.picker = moveSelected(this.picker, k === "up" ? -1 : 1); // the highlight moves at once
    this.pickerKeys([k], cx);
    cx.notify();
    return true;
  }

  // Enter / click: verified against a fresh screen (same title, highlighted item, count) right before the keys go out.
  pickerBurst(keys, cx) {
    if (!requestBurst(this.pickGate, this.picker, keys, Date.now())) return;
    this.pickerError = "";
    this.nextRefreshAt = Date.now();
    cx.notify();
  }

  pickerClick(i, cx) {
    if (!this.picker) return;
    this.pickerBurst(clickKeys(this.picker, i), cx);
  }

  pickerCancel(cx) {
    this.pickerKey("escape", cx);
  }

  oldClearKey() {
    return `agent-map.cleared.${this.machine ?? ""}.${this.space ?? ""}`;
  }

  saveCutoffs() {
    try { setShared(this.clearKey(), { agents: { ...this.store.agentCutoff }, global: { seq: this.store.globalCutoff, keep: [...this.store.globalKeep] } }); } catch (_e) { /* stays in memory */ }
  }

  // A rewind removed one of the person's messages: its text goes back into the composer (never sent),
  // or, if the composer has text, into a note. Claude Code also puts it on the agent's own input line, so a later
  // map send to that agent meets the "has text on its input line" draft check (fail closed, as intended).
  drainRestore(cx) {
    const q = this.store.restore.splice(0);
    for (const r of q) {
      if (!this.input.value().trim()) { this.input.set_value(restoreLine(r.agent, r.text)); if (!this.picker) this.input.focus(); }
      else addNote(this.store, `rewound ${r.agent}: the removed message was "${r.text}" (composer not empty, not restored)`);
    }
  }

  // Two-click confirm for the per-agent buttons; the label reverts after CONFIRM_MS.
  confirmPress(key, cx) {
    const r = press(this.confirm, key, Date.now());
    this.confirm = r.state;
    if (!r.act) {
      cx.spawn(async (cx) => {
        await cx.sleep(CONFIRM_MS + 100);
        if (this.alive) cx.notify();
      });
    }
    cx.notify();
    return r.act;
  }

  // The one roster entry for a chip name; refuses (with a note) when several agents share the name.
  agentByName(name, cx) {
    const m = this.roster().filter((x) => x.name === name);
    if (m.length > 1) { addNote(this.store, `ambiguous: ${m.length} agents named ${name}`); this.followLatest(cx); return null; }
    if (!m[0]?.addr) { addNote(this.store, `not sent: ${name} has no address yet`); this.followLatest(cx); return null; }
    return m[0];
  }

  // clear with an agent chip selected: /clear is typed into its session, and only if that goes out the map forgets its conversation.
  clearSession(name, cx) {
    if (!this.confirmPress("clear:" + name, cx)) return;
    const a = this.agentByName(name, cx);
    if (!a) return;
    // the map forgets only once the keys actually went out (the slash path can still refuse: busy, draft)
    this.send("/clear", cx, { target: name, addr: a.addr, keep: true, onTyped: () => { clearAgentFeed(this.store, name); this.saveCutoffs(); } });
    this.followLatest(cx);
  }

  // "clear all" (everything view): /clear into every agent through the normal slash path (screen read, busy and draft
  // checks all apply; no "send anyway"), then the map forgets everything except the skipped agents.
  clearEverything(cx) {
    const roster = this.roster();
    const sig = rosterSig(roster);
    if (!this.confirmPress("clear:*", cx)) { this.clearSig = sig; this.clearN = roster.length; return; } // arming: the set of agents is frozen here
    if (this.clearRun) return; // one run at a time
    if (this.clearSig !== sig) {
      this.clearSig = null;
      addNote(this.store, "not cleared: the agents changed since you armed clear all, nothing was sent. Check and try again");
      this.followLatest(cx);
      return;
    }
    this.clearSig = null;
    const plan = planClearAll(roster);
    const run = newRun(plan);
    this.clearRun = run;
    const finish = (cx) => { // cx: the one of the settling spawn, never the click's
      if (run.closed) return;
      run.closed = true;
      this.clearRun = null;
      const typed = typedNames(run);
      const keep = run.skipped.map((x) => x.name);
      if (typed.length) {
        clearAllFeed(this.store, keep);
        this.open.clear(); this.autoOpened.clear(); this.userClosed.clear(); this.pulseGo.clear();
      }
      addNote(this.store, summaryText(typed.length, run.skipped));
      this.saveCutoffs();
      if (this.alive) this.followLatest(cx);
    };
    if (!plan.targets.length) { finish(cx); return; }
    const settleOne = (t, res, cx) => { if (settle(run, t, res) && runSettled(run)) finish(cx); };
    // watchdog: a path that never reports must not leave the run open (it would block every later clear all)
    cx.spawn(async (cx) => {
      await cx.sleep(CLEAR_WATCHDOG_MS);
      if (this.clearRun !== run || run.closed) return;
      forceSettle(run, plan.targets);
      finish(cx);
    });
    for (const t of plan.targets) {
      try {
        this.send("/clear", cx, {
          target: t.name, addr: t.addr, keep: true, bulk: true,
          onTyped: () => { if (!run.closed) clearAgentFeed(this.store, t.name); },
          onDone: (res, cx2) => settleOne(t, res, cx2 || cx),
        });
      } catch (_e) {
        settleOne(t, { skip: "not sent" }, cx);
      }
    }
  }

  compactSession(name, cx) {
    if (!this.confirmPress("compact:" + name, cx)) return;
    const a = this.agentByName(name, cx);
    if (!a) return;
    this.send("/compact", cx, { target: name, addr: a.addr, keep: true, onTyped: () => addNote(this.store, `compacting ${name}…`) });
    this.followLatest(cx);
  }

  followLatest(cx) {
    this.atBottom = true;
    this.fromBottom = 0;
    this.feedSeen = null; // the next render scrolls to the last row
    cx.notify();
  }

  failed() {
    this.cmdSched = newSched(); // the next boot asks for the lists again
    this.ready = false;
    this.bootFails++;
    this.nextBoot = Date.now() + Math.min(30000, 1500 * 2 ** (this.bootFails - 1));
  }

  on() {
    return { on: this.machine };
  }

  // Home first (exec runs no shell, so ~ is never expanded), then the collector.
  boot(cx) {
    if (this.booting) return;
    this.booting = true;
    cx.spawn(async (cx) => {
      const before = this.error + "|" + this.ready;
      try {
        if (!this.remote) {
          const h = await exec("printenv", ["HOME"], this.on());
          const home = h.stdout.trim();
          if (h.code !== 0 || !home) throw new Error(firstLine(h.stderr) || "cannot read HOME on " + (this.machine ?? "this machine"));
          this.remote = home + "/.local/share/agent-map/agent_map_collector.py";
        }
        const v = await exec("python3", [this.remote, "version"], { ...this.on(), timeout: 15000 });
        if (v.code !== 0 || v.stdout.trim() !== COLLECTOR_VERSION) {
          const w = await exec("python3", ["-c", WRITER, COLLECTOR_B64], { ...this.on(), timeout: 30000 });
          if (w.code !== 0) throw new Error(firstLine(w.stderr) || "installing the collector failed");
        }
        this.ready = true;
        this.error = null;
        this.bootFails = 0;
      } catch (e) {
        this.error = firstLine(String(e?.message ?? e));
        this.failed();
      }
      this.booting = false;
      if (!this.alive) return;
      if (before !== this.error + "|" + this.ready) cx.notify();
      if (this.ready && this.isShown()) this.poll(cx);
    });
  }

  // This mod's tab is the active tab of the active space named `space`.
  isShown() {
    const sp = spaces().find((s) => s.name === this.space && s.active);
    const tab = sp?.tabs.find((t) => t.active);
    if (!tab) return false;
    const own = this.paneId;
    return panes().some((p) => p.mod === "agent-map" && p.tab === tab.id && (own == null || p.pane === own));
  }

  tick(cx) {
    const shown = this.isShown();
    const justShown = shown && !this.wasShown;
    this.wasShown = shown;
    if (!shown) { resetGate(this.pickGate); return; } // a pending click never fires after the tab was hidden
    this.takeReveal(cx);
    if (!this.ready) {
      if (Date.now() >= this.nextBoot) this.boot(cx);
      return;
    }
    if (this.inflight && !justShown) return;
    this.poll(cx);
  }

  poll(cx) {
    if (this.inflight || !this.ready || !this.alive || !this.isShown()) return;
    this.inflight = true;
    const wantC = wantCmds(this.cmdSched, Date.now());
    if (wantC) triedCmds(this.cmdSched, Date.now());
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        const r = await exec(
          "python3",
          [this.remote, "poll", `--space=${this.space}`, "--after", String(this.store.seq), ...(wantC ? ["--cmds"] : []), ...(hasWorking(this.store.working) ? [`--peek=${peekAddrs(this.store.working).join(",")}`] : [])],
          { ...this.on(), timeout: 15000 },
        );
        if (r.code !== 0) throw new Error(firstLine(r.stderr) || "poll exited " + r.code);
        const poll = JSON.parse(r.stdout.trim().split("\n").pop());
        const sig = JSON.stringify(poll.agents ?? []);
        const sigChanged = sig !== this.lastAgents;
        this.lastAgents = sig;
        const visual = Object.keys(this.store.ended).length + this.store.pulses.length;
        const cuts0 = JSON.stringify([this.store.agentCutoff, this.store.globalCutoff]);
        const rw0 = JSON.stringify(this.store.rewinds);
        applyPoll(this.store, poll, Date.now(), { history: !this.firstPoll.polled });
        applyPeek(this.store.peek, this.store.working, poll.peek);
        // A turn started elsewhere (its own tab, another map, before this tab opened) still gets its live bubble.
        const adopted = adoptWorking(this.store.working, this.roster(), lastMessageAt(this.store.rows), Date.now());
        if (adopted) this.followWorking(cx);
        this.drainRestore(cx);
        if (JSON.stringify(this.store.rewinds) !== rw0) this.saveRewinds();
        if (wantC) gotCmds(this.cmdSched, Date.now(), Boolean(poll.commands && typeof poll.commands === "object"));
        this.customCmds = pruneCommands(mergeCommands(this.customCmds, poll.commands), this.roster());
        if (JSON.stringify([this.store.agentCutoff, this.store.globalCutoff]) !== cuts0) this.saveCutoffs(); // a session reset or a log reset changed them
        if (!settleFirstPoll(this.store, this.firstPoll)) this.startPulses(cx); // the first poll is history
        this.publishRunning();
        changed = adopted || visual + Object.keys(this.store.ended).length + this.store.pulses.length > 0 || activityLive(this.store.activity, Date.now()) || shouldRedraw({ events: poll.events?.length ?? 0, sigChanged, hadError: this.error !== null, calls: this.store.calls });
        this.error = null;
      } catch (e) {
        const msg = firstLine(String(e?.message ?? e));
        changed = msg !== this.error;
        this.error = msg;
        this.failed(); // re-boot (backoff) on the next shown tick
      }
      this.inflight = false;
      if (changed && this.alive) cx.notify();
    });
  }

  retry(cx) {
    this.error = null;
    this.nextBoot = 0;
    cx.notify();
    if (this.ready) this.poll(cx);
    else this.boot(cx);
  }

  select(name, cx) {
    this.selected = name;
    this.store.selected = name || null;
    if (name) markRead(this.store, name);
    cx.notify();
  }

  // Tab: the next agent in map order, then "all".
  cycle(cx) {
    this.select(cycleNext(this.roster().map((a) => a.name), this.selected), cx);
  }

  // Enter in the composer. Only this sends; the body goes to hc as one argv element.
  // opts.target: send to this agent instead of the composer's target; opts.keep: leave the composer text alone
  // (a code block's "send"). Returns true when something was dispatched.
  send(text, cx, opts = {}) {
    const roster = opts.addr ? this.roster().filter((a) => a.addr === opts.addr) : this.roster(); // by address: same-named agents never mix
    const sel = opts.target ?? this.selected;
    const pl = planLine(text, roster, sel);
    if (pl.error && opts.bulk) { opts.onDone?.({ skip: skipReason(pl.error) }, cx); return; } // clear all: listed in the summary, no note
    if (pl.error) {
      addNote(this.store, pl.error); // keep the input text
      this.followLatest(cx);
      return;
    }
    if (pl.kind === "slash") return this.sendSlash(pl, text, cx, opts);
    if (pl.kind === "shell") return this.runShell(pl, cx, opts);
    const plan = planSend(text, roster, sel);
    if (plan.refused) {
      addNote(this.store, plan.refused); // keep the input text
      this.followLatest(cx);
      return;
    }
    if (!plan.recipients.length) return;
    if (!opts.keep && plan.tagged && plan.recipients.length === 1 && plan.recipients[0] !== this.selected) this.select(plan.recipients[0], cx);
    for (const { name, addr } of plan.targets) { // the addr travels with the name: same-named agents never mix
      if (!addr) { addNote(this.store, `not sent: ${name} has no address yet`); continue; }
      dropDraft(this.draftWait, addr);
      const id = addPending(this.store, name, plan.text);
      markSent(this.store.working, name, addr, Date.now());
      const argv = buildSendArgv(this.machine, addr, plan.text);
      cx.spawn(async (cx) => {
        let res;
        try {
          const r = await hc(argv);
          res = { ok: r.code === 0, error: r.code === 0 ? "" : sendError(r.stderr) || "hc exited " + r.code };
        } catch (e) {
          res = { ok: false, error: firstLine(String(e?.message ?? e)) };
        }
        settlePending(this.store, id, res);
        if (!res.ok) dropWorking(this.store.working, addr);
        if (this.alive) cx.notify();
      });
      this.flash.add(name);
      cx.spawn(async (cx) => {
        await cx.sleep(900);
        this.flash.delete(name);
        if (this.alive) cx.notify();
      });
    }
    const line = skippedLine(plan.skipped);
    if (line) addNote(this.store, line);
    if (!opts.keep) this.input.set_value("");
    this.followWorking(cx);
    this.followLatest(cx);
    return true;
  }

  // Animated "working..." bubbles: a UI-only redraw loop (no server call) that stops when none is left.
  followWorking(cx) {
    if (this.workLoop) return;
    this.workLoop = true;
    cx.spawn(async (cx) => {
      try {
        while (this.alive && hasWorking(this.store.working)) {
          await cx.sleep(500);
          if (!this.alive) break;
          sweepWorking(this.store.working, this.roster(), Date.now());
          prunePeek(this.store.peek, this.store.working);
          if (this.isShown()) cx.notify(); // hidden tab: no redraw
        }
      } finally {
        this.workLoop = false;
      }
      if (this.alive) cx.notify();
    });
  }

  // A code block's "send": the block's text goes to the agent that wrote the reply, through send() as if typed.
  sendBlock(row, text, key, cx) {
    if (this.sentBlocks.has(key)) return;
    const body = String(text).trim();
    const fail = (m) => { addNote(this.store, m); this.followLatest(cx); };
    if (!body) return;
    if (!row.addr) return fail(`not sent: ${row.agent} has no address`);
    if (/^@/.test(body)) return fail(`not sent: the block starts with @, it would go to another agent`);
    if (!/^[/!]/.test(body) && this.sending.has(row.addr)) return fail(`not sent: ${row.agent} still has a command in flight`);
    if (!this.send(body, cx, { target: row.agent, addr: row.addr, keep: true })) return;
    this.sentBlocks.add(key);
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(1500);
      this.sentBlocks.delete(key);
      if (this.alive) cx.notify();
    });
  }

  // "/cmd": typed as keys (hc send would wrap it as chat). One target, only on Enter. Right before typing,
  // the agent's screen is read: its input line must be empty, else nothing is typed (fails closed).
  sendSlash(line, text, cx, opts = {}) {
    const { name, addr } = line.target;
    const argv = keysArgv(this.machine, addr, line.keys);
    const shown = text.trim();
    if (!opts.skipDraft) dropDraft(this.draftWait, addr); // a new send replaces a waiting one
    if (!inFlight(this.sending, addr)) {
      if (opts.bulk) { opts.onDone?.({ skip: "command in flight" }, cx); return; }
      addNote(this.store, `not sent: ${name} still has a command in flight`);
      this.followLatest(cx);
      return; // input kept
    }
    if (!opts.keep) this.input.set_value(""); // at once: a second Enter finds it empty
    cx.spawn(async (cx) => {
      let err = "";
      let typed = false;
      let draft = null;
      try {
        const s = await hc(["read", hcAddress(this.machine, addr), "--lines", "40"]);
        const live = this.roster().find((a) => a.addr === addr);
        if (s.code !== 0) err = `not sent: cannot read ${name}'s terminal`;
        else if (!live || live.status === "working" || live.status === "blocked") err = `not sent: ${name} is busy`;
        else if (!opts.skipDraft) {
          const dc = draftCheck(name, s.stdout);
          err = dc.error || "";
          if (dc.line) draft = dc.line;
        } else {
          const dc = draftCheck(name, s.stdout);
          if (dc.error && !dc.line) err = dc.error; // "send anyway" skips only a draft, not an unseen input line
        }
        if (!err) {
          const r = await hc(argv);
          if (r.code !== 0) err = `not sent: ${shown} to ${name}: ` + (sendError(r.stderr) || "hc exited " + r.code);
          else typed = true;
        }
      } catch (e) {
        err = `not sent: ${shown} to ${name}: ` + firstLine(String(e?.message ?? e));
      }
      this.sending.delete(addr);
      if (opts.bulk) { // clear all: no notes, no draft wait, no picker; the summary lists the skips
        if (typed && opts.onTyped) opts.onTyped();
        opts.onDone?.(typed ? { typed: true } : { skip: skipReason(draft ? "has text on its input line" : err) }, cx); // the spawn's own cx
        return;
      }
      if (typed && opts.onTyped) opts.onTyped();
      if (typed && this.alive) this.startPicker(addr, cx); // a slash command may open a picker
      if (!typed && !opts.keep && !this.input.value()) this.input.set_value(text); // refused: the text comes back
      if (draft && !typed) {
        const row = addNote(this.store, `not sent: ${name} has text on its input line: "${draft}" (may be only a suggestion)`);
        row.draftAddr = addr;
        setDraft(this.draftWait, addr, { name, line, text, noteKey: row.key, onTyped: opts.onTyped }, Date.now());
      } else addNote(this.store, typed ? `typed ${shown} into ${name}'s terminal` : err);
      if (this.alive) this.followLatest(cx);
    });
    return true;
  }

  // "send anyway" under a draft refusal: the same slash send, skipping only the draft check.
  sendAnyway(addr, cx) {
    const d = takeDraft(this.draftWait, addr, Date.now());
    if (!d) { cx.notify(); return; }
    if (this.input.value() === d.text) this.input.set_value("");
    this.sendSlash(d.line, d.text, cx, { keep: true, skipDraft: true, onTyped: d.onTyped });
    cx.notify();
  }

  cancelDraft(addr, cx) {
    dropDraft(this.draftWait, addr);
    cx.notify();
  }

  // "!cmd": a shell command in the agent's folder on its machine. Output stays in the feed; the agent gets nothing.
  runShell(line, cx, opts = {}) {
    const { name, addr } = line.target;
    const cmd = line.cmd;
    const base = { cmd, name };
    if (!inFlight(this.sending, addr)) {
      addNote(this.store, `not run: ${name} still has a command in flight`);
      this.followLatest(cx);
      return; // input kept
    }
    addNote(this.store, shellRowText({ ...base, state: "running" }));
    const row = this.store.rows[this.store.rows.length - 1];
    row.agent = name; // the "only <agent>" filter keeps it
    row.cmd = cmd;
    row.running = true; // "clear" keeps a row that is still in progress
    // cx must come from the cx.spawn callback: the one captured by send() is invalid after an await.
    const finish = (cx, info, out) => {
      this.sending.delete(addr);
      row.running = false;
      row.text = shellRowText({ ...base, ...info });
      if (out) { row.out = out; this.open.add(row.key); }
      if (this.alive) cx.notify();
    };
    if (!opts.keep) this.input.set_value("");
    this.followLatest(cx);
    cx.spawn(async (cx) => {
      const t0 = Date.now();
      const remote = Boolean(this.machine);
      const limit = shellExecTimeout(remote);
      try {
        const g = await hc(["get", hcAddress(this.machine, addr), "--json"]);
        const cwd = g.code === 0 ? parseCwd(g.stdout) : "";
        if (!cwd) return finish(cx, { state: "failed", error: sendError(g.stderr) || "cannot read its folder" });
        const argv = shellArgv(cwd, cmd, remote);
        const r = await exec(argv[0], argv.slice(1), { ...this.on(), timeout: limit });
        finish(cx, { state: shellOutcome(r, Date.now() - t0), code: r.code }, capOutput((r.stdout || "") + (r.stderr || "")));
      } catch (e) {
        // exec's own backstop fired (or it failed to start): told apart by elapsed time, not by message text
        const late = Date.now() - t0 >= limit - 1500;
        finish(cx, late ? { state: "timeout" } : { state: "failed", error: firstLine(String(e?.message ?? e)) });
      }
    });
    return true;
  }

  // Clicking an option only changes the pick; nothing is sent.
  // The picked option's index; for a multi-select the ticked indexes (what the screen shows until the person changes it).
  picked(row) {
    if (row.kind === "multi") return this.pick.get(row.key) ?? polledPrompt(this.store, row.addr)?.checked ?? row.checked ?? [];
    return this.pick.get(row.key) ?? 0;
  }

  choose(row, i, cx) {
    this.pick.set(row.key, row.kind === "multi" ? toggled(this.picked(row), i) : i);
    cx.notify();
  }

  openTab(row) {
    try { run("agent.focus", { terminal: hcAddress(this.machine, row.addr) }); } catch (_e) { /* tab gone */ }
  }

  // Send answer button: the only path that sends keys. One in flight per row.
  answer(row, cx) {
    const st = this.answerState.get(row.key) || {};
    if (st.busy || row.answered) return;
    const gate = answerGate(this.store, row, this.roster());
    if (!gate.ok) {
      if (gate.reason.startsWith("prompt changed") || gate.reason === "not blocked") {
        this.answerState.set(row.key, { error: "prompt changed, open its tab" });
        cx.notify();
      }
      return;
    }
    const idx = this.picked(row);
    const keys = rowKeys(row, idx, polledPrompt(this.store, row.addr));
    if (!keys.length) return;
    this.answerState.set(row.key, { busy: true });
    cx.notify();
    cx.spawn(async (cx) => {
      let err = "";
      try {
        const r = await hc(["keys", hcAddress(this.machine, row.addr), ...keys]);
        if (r.code !== 0) err = sendError(r.stderr) || "hc exited " + r.code;
      } catch (e) {
        err = firstLine(String(e?.message ?? e));
      }
      if (err) this.answerState.set(row.key, { error: err });
      else {
        this.answerState.delete(row.key);
        row.answered = row.kind === "multi" ? answeredMulti(idx, row.options) : answeredText(idx, row.options);
      }
      if (this.alive) cx.notify();
    });
  }

  // Live terminals of this space (on this machine) by bare address.
  liveTerminals() {
    const prefix = this.space + " / ";
    const m = this.machine;
    return terminals().filter((t) => {
      if (typeof t.where !== "string" || !t.where.startsWith(prefix)) return false;
      const a = String(t.address ?? "");
      return m ? a.startsWith(m + "/") : !a.includes("/");
    });
  }

  // The poll's agents with live status from terminals(); before the first poll, the live agents.
  roster() {
    const live = new Map(this.liveTerminals().map((t) => [bare(t.address), t]));
    const polled = this.store.agents;
    if (polled.length) {
      return polled.map((a) => {
        const t = live.get(a.addr);
        return { ...a, status: liveStatus(t?.status || a.status, a) };
      });
    }
    return [...live.values()]
      .filter((t) => t.agent === "claude-code")
      .map((t) => ({
        name: t.name || bare(t.address), addr: bare(t.address), status: t.status || "idle",
        parent: t.parent ? bare(t.parent) : null, running: [], blocked: null,
      }));
  }

  render(cx) {
    const t = theme();
    if (this.popup) return renderPopup(this, t);
    const banner = this.error && div().absolute().top(10).left(10).right(10).p(10).rounded(8).bg(t.popover).border(1).border_color(t.blocked)
      .text_size(12).text_color(t.foreground).flex().items_center().gap(10)
      .child(div().flex_1().min_w(0).truncate().child("Collector: " + this.error))
      .child(div().id("retry").px(10).py(3).rounded(6).border(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.retry(cx)).child("retry"));
    const onRoot = (s, cx) => {
      if (!this.rootSize || this.rootSize.width !== s.width || this.rootSize.height !== s.height) {
        const flip = (this.rootSize?.width < 900) !== (s.width < 900);
        this.rootSize = s;
        if (flip) cx.notify();
      }
    };
    const feed = v_flex().relative().flex_1().min_w(0).min_h(0).child(renderFeed(this, t))
      .when(Boolean(banner), (el) => el.child(banner));
    if (this.rootSize && this.rootSize.width < 900) {
      return v_flex().id("agent-map").size_full().bg(t.surface).on_size_change(onRoot)
        .child(renderChips(this, t, this.roster()))
        .child(feed)
        .child(renderComposer(this, t));
    }
    // Map and chat with a draggable divider; side by side or stacked (the map's ⇅ button).
    const stacked = this.layout === "stacked";
    const total = stacked ? this.rootSize?.height ?? 800 : this.rootSize?.width ?? 1200;
    const mapSize = Math.round(this.split[this.layout] ?? total * (stacked ? 0.45 : 0.52));
    const group = (stacked ? v_resizable : h_resizable)("agent-map-split-" + this.layout).size_full()
      .on_resize((sizes) => { if (sizes?.length) { this.split = { ...this.split, [this.layout]: sizes[0] }; this.saveUi(); } })
      .child(resizable_panel().size(mapSize).size_range(stacked ? 160 : 280).child(div().size_full().child(renderMap(this, t))))
      .child(resizable_panel().size_range(stacked ? 180 : 320).child(v_flex().size_full().min_w(0).child(feed).child(renderComposer(this, t))));
    return div().id("agent-map").size_full().bg(t.surface).on_size_change(onRoot).child(group);
  }
}
