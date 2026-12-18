import { div } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { fonts, settings } from "herdr";
import { renderBlocked } from "./blocked.js";
import { teamColor } from "../logic/teamcolor.js";
import { feedRows } from "../logic/steps.js";
import { descLines } from "../logic/picker.js";
import { sessionTarget } from "../logic/target.js";
import { activeDraft } from "../logic/draftwait.js";
import { armed } from "../logic/confirm.js";
import { filterChips, resolveFilter, filterAgent } from "../logic/filters.js";
import { splitBlocks, literalMarkdown, literalChunks } from "../logic/blocks.js";
import { workingText, spinnerText } from "../logic/working.js";
import { displayName as D, displayText, replyTail } from "../logic/displayname.js";
import { P, kindColor } from "./palette.js";
import { isMonologue, previewText } from "../logic/monologue.js";
import { hhmm, boxHeader, pendingText, elapsedS, shouldScrollToEnd, wheelStep, actionDetail, prettyJson, noOutputText } from "../logic/feedfmt.js";

let fontName;
const font = () => (fontName ??= fonts().includes("Anthropic Sans") ? "Anthropic Sans" : "");
const mono = () => String(settings().font_family || "Menlo");

function filterBar(view, t) {
  const chip = (id, label) => {
    const on = view.filter === id;
    return div().id("f-" + id).px(8).py(1).rounded(10).border(1).border_color(on ? t.accent : t.border).text_color(on ? t.accent : t.dim)
      .cursor_pointer().on_click((_e, cx) => view.setFilter(id, cx)).child(filterAgent(id) !== null ? D(label) : label);
  };
  // chips wrap inside their own flex_1 container; the icons stay on the right of the same row
  const chips = h_flex().flex_1().min_w(0).flex_wrap().items_center().gap(8).child("show");
  for (const c of filterChips(view.roster())) chips.child(chip(c.id, c.label));
  const who = sessionTarget(view.selected, view.roster());
  const now = Date.now();
  const icon = (id, glyph, tip, color, on, fn) => div().id(id).flex_none().px(6).py(1).rounded(8).border(1).border_color(on ? color : t.border).text_color(on ? color : t.dim)
    .when(fn !== null, (el) => el.cursor_pointer().hover((s) => s.opacity(0.75)).on_click((_e, cx) => fn(cx)))
    .when(fn === null, (el) => el.opacity(0.4)).tooltip(tip).child(glyph);
  const acts = h_flex().flex_none().items_center().gap(6);
  // "everything" always offers clear-all, whichever agent the composer targets
  if (view.filter === "all") {
    const all = armed(view.confirm, "clear:*", now);
    acts.child(icon("f-clear-all", "⌫", all ? "confirm: clear every agent's session and the map" : "clear every agent's session and the map", all ? P.blocked : t.dim, all, (cx) => view.clearEverything(cx)))
      .when(all, (el) => el.child(div().text_size(11).text_color(P.blocked).child(`clear all ${view.clearN ?? view.roster().length} agents? confirm`)));
  } else if (who !== null) {
    const col = roleColor(view, who);
    const ca = armed(view.confirm, "compact:" + who, now);
    const cl = armed(view.confirm, "clear:" + who, now);
    acts.child(icon("f-compact", "⊟", ca ? `confirm: compact ${D(who)}` : `compact ${D(who)}`, ca ? P.blocked : col, ca, (cx) => view.compactSession(who, cx)))
      .when(ca, (el) => el.child(div().text_size(11).text_color(P.blocked).child("confirm?")))
      .child(icon("f-clear", "⌫", cl ? `confirm: clear ${D(who)}'s session` : `clear ${D(who)}'s session`, cl ? P.blocked : col, cl, (cx) => view.clearSession(who, cx)))
      .when(cl, (el) => el.child(div().text_size(11).text_color(P.blocked).child("confirm?")));
  } else {
    acts.child(icon("f-compact", "⊟", "pick an agent", t.dim, false, null)).child(icon("f-clear", "⌫", "pick an agent", t.dim, false, null));
  }
  return h_flex().flex_none().items_start().gap(8).px(12).py(8).border_b(1).border_color(t.border).text_size(12).text_color(t.dim).child(chips).child(acts);
}

function header(t, who, text, color) {
  return div().text_size(12).text_color(P.dim).mb(7).child(h_flex().gap(4).flex_wrap()
    .child(div().text_color(color).font_semibold().child(who)).child(text));
}

// Agent name colour = its team colour (top lead's; helpers share it).
const roleColor = (view, name) => teamColor(name, view.store.agents);

function bubble(view, t, r, me, body, head) {
  return div().id("b-" + r.key).w_full().flex().when(me, (el) => el.justify_end()).child(
    v_flex().max_w("88%").my(12).px(15).py(11).rounded(12).border(1).border_color(me ? P.meLine : P.agentLine).bg(me ? P.meBg : P.agentBg)
      .cursor_pointer().on_click((_e, cx) => view.select(r.agent, cx))
      .child(head).child(body));
}

// Text exactly as written, line breaks and indentation kept, selectable.
// A long text is several views: one very long TextView makes the feed jump (see literalChunks).
const literal = (id, text) => v_flex().children(literalChunks(text).map((c, i) =>
  TextView.markdown(i ? `${id}-c${i}` : id, literalMarkdown(c)).raw_html(false).selectable(true)));

function userMsg(view, t, r) {
  return bubble(view, t, r, true, div().text_size(15).line_height(1.65).child(literal("um-" + r.key, r.text)), header(t, "you", ` → ${D(r.agent)} · ${hhmm(r.ts)}`, P.you));
}

function pending(view, t, r) {
  const st = pendingText(r, Date.now() - Date.parse(r.ts));
  const head = header(t, "you", ` → ${D(r.agent)} · ${hhmm(r.ts)}`, P.you)
    .child(div().text_color(r.state === "failed" ? P.blocked : P.dim).child(st));
  return bubble(view, t, r, true, div().text_size(15).line_height(1.65).child(literal("pm-" + r.key, r.text)), head);
}

// A fenced code block of a reply: rounded like the bubble, with copy and send (to the agent that wrote it).
function codeBlock(view, r, seg, i) {
  const id = `${r.key}-${i}`;
  const sent = view.sentBlocks.has(id);
  const shell = /^\s*!/.test(seg.text);
  const act = (name, label, fn) => div().id(name + id).cursor_pointer().hover((s) => s.text_color(P.text)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }).child(label);
  return v_flex().my(6).rounded(12).border(1).border_color(P.line).bg(P.panel).overflow_hidden()
    .child(h_flex().gap(10).px(12).py(3).border_b(1).border_color(P.line).text_size(11).text_color(P.faint)
      .child(div().flex_1().child(seg.lang || "code"))
      .when(shell, (el) => el.child(div().child(`runs in ${D(r.agent)}'s folder on its machine`)))
      .child(act("cbcopy-", view.copied === id ? "copied" : "copy", (cx) => view.copyText(id, seg.text, cx)))
      .child(act("cbsend-", sent ? (shell ? "run started" : "sent") : shell ? "run" : "send", (cx) => view.sendBlock(r, seg.text, id, cx))))
    .child(div().px(12).py(8).font_family(mono()).text_size(12).line_height(1.5).text_color(P.text)
      .child(literal("cb-" + id, seg.text)));
}

function working(view, t, r) {
  const head = header(t, D(r.agent), ` ${r.addr} · ${hhmm(r.ts)}`, roleColor(view, r.agent));
  const now = Date.now();
  const lines = (r.lines || []).slice(0, 3);
  const body = r.spinner
    ? v_flex().gap(2).text_size(14).text_color(P.dim)
      .child(div().text_color(P.working).child(spinnerText(r.spinner, now)))
      .when(lines.length > 0, (el) => el.child(v_flex().text_size(12).text_color(P.faint).children(lines.map((l) => div().truncate().child(l)))))
    : v_flex().gap(2).text_size(14).text_color(P.dim)
      .child(div().text_color(P.working).child(workingText(now)))
      .when(Boolean(r.action), (el) => el.child(div().text_size(12).truncate().child(r.action)));
  const steps = (r.steps || []).slice(-3); // the latest few; the rest fold into "N steps" once it replies
  const earlier = (r.steps || []).length - steps.length;
  if (earlier > 0) body.child(div().mt(6).text_size(11).text_color(P.faint).child(`+${earlier} earlier step${earlier === 1 ? "" : "s"}`));
  if (steps.length) body.child(v_flex().mt(earlier > 0 ? 2 : 6).min_w(0).children(steps.map((a) => div().min_w(0).child(action(view, t, a, true)))));
  return bubble(view, t, r, false, body, head);
}

// The agent's turn is over, but it waits on background jobs (usually `hc wait <helper>`): not really idle.
function waiting(view, t, r) {
  const on = r.on.map(D).join(", ");
  return h_flex().id("l-" + r.key).my(4).ml(10).gap(8).items_center().text_size(12).text_color(P.dim)
    .child(div().id("wdot-" + r.key).flex_none().size(8).rounded(4).bg(P.waiting).loop("opacity", { from: 0.3, to: 1, period: 2600 }))
    .child(div().flex_none().text_color(roleColor(view, r.agent)).child(D(r.agent)))
    .child(h_flex().min_w(0).flex_1().gap(4).child(div().flex_none().child("waiting on"))
      .child(div().min_w(0).flex_1().truncate().whitespace_nowrap().text_color(P.waiting).child(on)));
}

// "▸ N steps": the actions an agent took for a reply, collapsed by default, just above that reply.
function stepsRow(view, t, r) {
  const open = view.open.has(r.key);
  const n = r.steps.length;
  const line = h_flex().id("l-" + r.key).gap(8).px(10).text_size(12).text_color(P.dim).cursor_pointer()
    .on_click((_e, cx) => view.toggleRow(r.key, cx))
    .child(div().flex_none().w(12).child(open ? "▾" : "▸"))
    .child(div().child(`${n} step${n === 1 ? "" : "s"}`))
    .child(div().flex_none().text_color(roleColor(view, r.agent)).child(D(r.agent)))
    .when(!open, (el) => {
      const z = r.steps[r.steps.length - 1];
      const zr = z.status === "run";
      return el.child(div().id("sdot-" + r.key).flex_none().size(6).rounded(3).bg(zr ? P.working : kindColor(z.kind)).when(zr, (d) => d.loop("opacity", { from: 0.25, to: 1, period: 1000 }))).child(div().min_w(0).flex_1().truncate().whitespace_nowrap().text_color(P.faint).child(z.label || ""));
    });
  return div().my(2).child(line).when(open, (el) => el.child(v_flex().ml(14).children(r.steps.map((a) => div().min_w(0).child(action(view, t, a, true))))));
}

function reply(view, t, r) {
  const segs = splitBlocks(r.text || "");
  const body = v_flex().text_size(15).line_height(1.65)
    .children(segs.map((g, i) => (g.type === "code" ? codeBlock(view, r, g, i) : div().child(TextView.markdown(`md-${r.key}-${i}`, g.text).selectable(true)))));
  return bubble(view, t, r, false, body, header(t, D(r.agent), replyTail(r.re), roleColor(view, r.agent)));
}

// Preview lines as plain rows (markdown marks dropped), so line breaks survive.
const previewRows = (text) => v_flex().gap(2).children(text.split("\n").map((l) => div().child(l.replace(/`/g, "").replace(/^#+\s*/, "").replace(/\*\*/g, ""))));

// One agent writing to another: a card of its own, the first lines shown, click for all of it.
function a2a(view, t, r) {
  const open = view.open.has(r.key);
  const to = r.type === "note_in" ? r.agent : r.to;
  const from = r.type === "note_in" ? r.from : r.agent;
  const pv = previewText(r.text, 3, 170); // about 3 wrapped rows; click for all of it
  const head = h_flex().gap(4).flex_wrap().text_size(12).text_color(P.dim).mb(6)
    .child(div().text_color(roleColor(view, from)).font_semibold().child(D(from)))
    .child("→")
    .child(div().text_color(roleColor(view, to)).font_semibold().when(r.to_known === false, (el) => el.opacity(0.5)).child(D(to ?? "")))
    .child(div().text_color(P.faint).child(`· ${hhmm(r.ts)}`));
  const body = open
    ? div().text_size(14).line_height(1.6).text_color(P.text).child(TextView.markdown("am-" + r.key, r.text || "").selectable(true))
    : div().text_size(14).line_height(1.6).text_color(P.text).child(previewRows(pv.text));
  return div().id("b-" + r.key).w_full().pt(8).pb(16).child(
    v_flex().px(14).py(10).rounded(10).border(1).border_l(4).border_color(P.a2aLine).bg(P.a2aBg).cursor_pointer()
      .on_click((_e, cx) => view.toggleRow(r.key, cx))
      .child(head).child(body)
      .when(pv.cut, (el) => el.child(div().mt(4).text_size(11).text_color(P.faint).child(open ? "▴ less" : "▾ more"))));
}

// A helper's own end-of-turn text (see isMonologue): muted, first 3 lines, click for all of it.
function monologue(view, t, r) {
  const open = view.open.has(r.key);
  const pv = previewText(r.text, 3, 360);
  const head = h_flex().gap(4).flex_wrap().text_size(11).text_color(P.faint).mb(4)
    .child(div().text_color(roleColor(view, r.agent)).opacity(0.7).child(D(r.agent)))
    .child(`· to itself · re ${D(r.re)} · ${hhmm(r.ts)}`);
  const body = open
    ? div().text_size(13).line_height(1.55).text_color(P.dim).child(TextView.markdown("mm-" + r.key, r.text || "").selectable(true))
    : div().text_size(13).line_height(1.55).text_color(P.dim).child(previewRows(pv.text));
  return div().id("b-" + r.key).w_full().child(
    v_flex().max_w("88%").my(6).px(12).py(8).rounded(10).border(1).border_dashed().border_color(P.monoLine).bg(P.monoBg).cursor_pointer()
      .on_click((_e, cx) => view.toggleRow(r.key, cx))
      .child(head).child(body)
      .when(pv.cut, (el) => el.child(div().mt(2).text_size(11).text_color(P.faint).child(open ? "▴ less" : "▾ more"))));
}

// A markdown code fence longer than any backtick run inside.
const fence = (x) => {
  const f = "`".repeat(Math.max(3, ...(String(x).match(/`+/g) || []).map((m) => m.length + 1)));
  return f + "\n" + x + "\n" + f;
};

// Expanded action: the whole command (wrapped), every output line kept, both selectable, plus copy.
function detail(view, t, r, running, call) {
  const d = actionDetail(r, call);
  const act = (id, label, fn) => div().id(id + r.key).cursor_pointer().hover((s) => s.text_color(P.text)).on_click((_e, cx) => fn(cx)).child(label);
  const head = running
    ? `running · ${d.lines.length} lines so far` + (call?.source ? " · from " + call.source : "")
    : boxHeader({ running: false, lines: r.lines, full: true });
  return v_flex().ml(22).mt(3).mb(8).rounded(6).border(1).border_color(P.line).border_l(2).border_color(running ? P.working : P.faint).bg(P.panel).overflow_hidden()
    .child(h_flex().gap(10).px(10).py(3).border_b(1).border_color(P.line).text_size(11).text_color(P.faint)
      .child(div().child(head))
      .child(act("copy-", view.copied === r.key ? "copied" : "copy", (cx) => view.copyText(r.key, d.copy, cx)))
      .child(act("min-", "minimize", (cx) => view.toggleRow(r.key, cx))))
    .child(div().px(10).py(6).font_family(mono()).text_size(12).line_height(1.5).text_color(P.text)
      .child(literal("cmd-" + r.key, d.command)))
    .when(d.lines.length > 0 || running, (el) => el.child(div().px(10).pb(6).font_family(mono()).text_size(12).line_height(1.5).text_color(P.dim)
      .child(d.lines.length ? TextView.markdown("out-" + r.key, fence(d.lines.join("\n"))).selectable(true) : noOutputText(call?.out_lines))));
}

function action(view, t, r, compact = false) {
  const running = r.status === "run";
  const call = running ? (view.store.calls[r.agent] || []).find((c) => c.id === r.id) : null;
  const open = view.open.has(r.key);
  const kc = kindColor(r.kind);
  const line = h_flex().id("l-" + r.key).min_w(0).gap(8).px(10).text_size(12).text_color(P.dim).cursor_pointer()
    .on_click((_e, cx) => view.toggleRow(r.key, cx))
    .when(!compact, (el) => el.child(div().flex_none().text_size(11).text_color(P.dim).child(hhmm(r.ts)))
      .child(div().flex_none().text_color(roleColor(view, r.agent)).child(D(r.agent))))
    .child(h_flex().flex_none().gap(4).text_color(kc)
      .child(div().id("dot-" + r.key).text_color(running ? P.working : kc).when(running, (el) => el.loop("opacity", { from: 0.25, to: 1, period: 1000 })).child("●"))
      .child(r.kind === "mcp" ? "MCP" : r.kind || "other"))
    .child(r.desc
      ? h_flex().min_w(0).flex_1().gap(8)
        .child(div().min_w(0).flex_none().max_w("60%").truncate().whitespace_nowrap().text_color(P.text).child(r.desc))
        .child(div().min_w(0).flex_1().truncate().whitespace_nowrap().text_color(P.faint).child((r.kind === "shell" ? "$ " : "") + (r.label || "")))
      : div().min_w(0).flex_1().truncate().whitespace_nowrap().text_color(P.dim).child(r.label || ""))
    .when(r.bg, (el) => el.child(div().flex_none().px(5).rounded(6).border(1).border_color(P.line).text_size(10).text_color(P.faint).child("background")))
    .when(!running && r.status === "err", (el) => el.child(div().flex_none().text_color(P.blocked).child("failed")));
  return div().child(line).when(open, (el) => el.child(detail(view, t, r, running, call)));
}

function note(view, t, r) {
  const text = `${hhmm(r.ts)}  ${displayText(r.text, view.roster().map((a) => a.name))}`;
  if (r.draftAddr) {
    const d = activeDraft(view.draftWait, r.draftAddr, Date.now());
    const on = d && d.noteKey === r.key;
    const b = (id, label, fn) => div().id(id + r.key).cursor_pointer().px(6).rounded(8).border(1).border_color(P.line).text_color(P.text).hover((s) => s.opacity(0.75)).on_click((_e, cx) => fn(cx)).child(label);
    return h_flex().px(10).my(2).gap(8).flex_wrap().items_center().text_size(12).text_color(P.dim).child(div().child(text))
      .when(on, (el) => el.child(b("sa-", "send anyway", (cx) => view.sendAnyway(r.draftAddr, cx))).child(b("ca-", "cancel", (cx) => view.cancelDraft(r.draftAddr, cx))));
  }
  if (!r.out) return div().px(10).my(2).text_size(12).text_color(P.dim).child(text);
  const open = view.open.has(r.key);
  const shownOut = prettyJson(r.out);
  const act = (id, label, fn) => div().id(id + r.key).cursor_pointer().hover((s) => s.text_color(P.text)).on_click((_e, cx) => fn(cx)).child(label);
  const line = h_flex().id("l-" + r.key).min_w(0).gap(8).px(10).my(2).text_size(12).text_color(P.dim).cursor_pointer()
    .on_click((_e, cx) => view.toggleRow(r.key, cx))
    .child(div().flex_none().w(12).child(open ? "▾" : "▸"))
    .child(div().min_w(0).flex_1().child(text));
  return div().child(line).when(open, (el) => el.child(v_flex().ml(22).mb(8).rounded(6).border(1).border_color(P.line).bg(P.panel).overflow_hidden()
    .child(h_flex().gap(10).px(10).py(3).border_b(1).border_color(P.line).text_size(11).text_color(P.faint)
      .child(div().child("output"))
      .child(act("copy-", view.copied === r.key ? "copied" : "copy", (cx) => view.copyText(r.key, `${r.cmd ?? ""}\n${shownOut}`, cx)))
      .child(act("min-", "minimize", (cx) => view.toggleRow(r.key, cx))))
    .child(div().px(10).py(6).font_family(mono()).text_size(12).line_height(1.5).text_color(P.dim)
      .child(TextView.markdown("sh-" + r.key, fence(shownOut)).selectable(true)))));
}

function renderRow(view, t, r) {
  switch (r.type) {
    case "user_msg": return userMsg(view, t, r);
    case "pending": return pending(view, t, r);
    case "working": return working(view, t, r);
    case "waiting": return waiting(view, t, r);
    case "steps": return stepsRow(view, t, r);
    case "reply": case "say": return isMonologue(r, view.store.agents) ? monologue(view, t, r) : reply(view, t, r);
    case "a2a": case "note_in": return a2a(view, t, r);
    case "action": return action(view, t, r);
    case "blocked": return renderBlocked(view, t, r);
    case "note": return note(view, t, r);
    default: return null;
  }
}

// The agent's own picker (/rewind …) over the chat: its title, description, items (text + dim sub-line), footer.
function pickerPanel(view, t) {
  const p = view.picker;
  if (!p) return null;
  const items = p.items.map((it, i) => h_flex().id("pk-" + i).gap(8).px(10).py(3).rounded(6).cursor_pointer()
    .bg(it.selected ? P.panel : P.bg).border(1).border_color(it.selected ? t.accent : P.bg)
    .on_click((_e, cx) => view.pickerClick(i, cx))
    .child(div().flex_none().w(12).text_color(t.accent).child(it.selected ? "❯" : ""))
    .child(v_flex().min_w(0).flex_1().child(div().text_color(P.text).child(it.text)).when(Boolean(it.sub), (el) => el.child(div().text_size(11).text_color(P.faint).child(it.sub)))));
  return div().id("picker").track_focus(view.pickFocus).on_key_down((e, cx) => { view.pickerKey(e.keystroke, cx); }).on_mouse_down("left", (_e, cx) => view.focusPicker(cx)).absolute().top(8).left(12).right(12).bottom(8).flex().justify_center().child(
    v_flex().id("picker-box").max_w(640).w_full().h_full().rounded(12).border(1).border_color(P.agentLine).bg(P.panel).overflow_hidden()
      .child(v_flex().flex_none().px(14).pt(10).pb(6).gap(2).child(div().font_semibold().child(p.title || "")).when(Boolean(p.desc), (el) => el.child(v_flex().text_size(12).text_color(P.dim)
        .children(descLines(p.desc).map((l) => (l.quote
          ? div().ml(2).pl(8).border_l(2).border_color(P.faint).text_color(P.text).child(l.text)
          : div().when(!l.text, (el) => el.h(6)).child(l.text)))))))
      .child(v_flex().id("picker-items").flex_1().min_h(0).px(8).gap(2).overflow_y_scrollbar().children(items))
      .child(h_flex().flex_none().gap(10).px(14).py(6).border_t(1).border_color(P.line).text_size(11).text_color(P.faint)
        .child(div().flex_1().text_color(view.pickerError ? P.blocked : P.faint).child(view.pickerError || ((p.footer ? p.footer + " · " : "") + "↑↓ Enter Esc or click")))
        .child(div().id("picker-x").cursor_pointer().text_color(P.dim).on_click((_e, cx) => view.pickerCancel(cx)).child("cancel"))));
}

export function renderFeed(view, t) {
  const f0 = resolveFilter(view.filter, view.roster());
  if (f0 !== view.filter) view.filter = f0; // the chip's agent is gone
  const rows = feedRows(view.store, view.filter, view.selected);
  const els = [];
  const keys = []; // row key of each rendered element (rows that render null are skipped)
  for (const r of rows) {
    const el = renderRow(view, t, r);
    if (el) { els.push(div().min_w(0).child(el)); keys.push(r.key); }
  }
  const last = rows[rows.length - 1];
  const cur = { key: last ? last.key : "", count: rows.length, seq: view.store.seq, live: JSON.stringify(view.store.peek ?? null) };
  // A zero-height end marker: revealing it brings the bottom of a tall last row into view
  // (scroll_to_item leaves an item alone once any part of it is visible).
  if (els.length) els.push(div().id("feed-end").h(0));
  if (shouldScrollToEnd(view.feedSeen, cur, view.atBottom)) view.feedScroll.scroll_to_item(els.length - 1);
  view.feedSeen = cur;
  if (view.revealKey) {
    const i = keys.indexOf(view.revealKey);
    view.revealKey = null;
    if (i >= 0) view.feedScroll.scroll_to_item(i);
  }
  const list = v_flex().id("feed-rows").size_full().px(12).py(8).overflow_y_scrollbar().track_scroll(view.feedScroll)
    .on_scroll_wheel((e, cx) => {
      const s = wheelStep({ fromBottom: view.fromBottom, follow: view.atBottom }, e.delta?.y ?? 0, view.feedH || 400);
      const flipped = s.follow !== view.atBottom;
      view.fromBottom = s.fromBottom;
      view.atBottom = s.follow;
      if (flipped) cx.notify();
    })
    .children(els);
  if (!els.length) list.child(div().pt(24).text_size(13).text_color(t.dim).child(view.store.seq ? "Nothing here for this filter." : "Waiting for the first poll…"));
  const pill = !view.atBottom && els.length && div().id("feed-latest").absolute().bottom(12).left("50%").ml(-40).px(12).py(4).rounded(12).border(1).border_color(t.accent)
    .bg(t.popover).text_size(12).text_color(t.accent).cursor_pointer().on_click((_e, cx) => view.followLatest(cx)).child("↓ latest");
  const area = div().relative().flex_1().min_h(0).min_w(0).on_size_change((s) => { view.feedH = s.height; }).child(list).when(Boolean(pill), (el) => el.child(pill)).when(Boolean(view.picker), (el) => el.child(pickerPanel(view, t)));
  const root = v_flex().min_w(0).min_h(0).size_full().bg(P.bg).text_size(13).text_color(P.text).child(filterBar(view, t)).child(area);
  const f = font();
  if (f) root.font_family(f);
  return root;
}
