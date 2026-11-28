import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, closeOverlay, props, settings } from "herdr";
import { tailLines, elapsedS, noOutputText } from "../logic/feedfmt.js";
import { displayName as D, displayText } from "../logic/displayname.js";

const mono = () => String(settings().font_family || "Menlo");

// Popup copy of the mod: it only reads shared state written by the Map tab.
export function renderPopup(view, t) {
  const sel = shared("agent-map.popup") || {};
  const run = shared("agent-map.running") || {};
  const live = (run.running || {})[sel.id];
  const done = (run.ended || {})[sel.id];
  const c = live || done;
  const close = () => { try { closeOverlay(props().overlay); } catch (_e) { /* already closed */ } };
  const head = h_flex().items_center().gap(8).child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(D(c?.agent || sel.agent || "")))
    .child(div().id("popup-close").px(6).cursor_pointer().text_color(t.dim).hover((s) => s.text_color(t.foreground)).on_click(() => close()).child("✕"));
  const root = v_flex().id("agent-map-popup").size_full().p(12).gap(8).bg(t.popover).text_color(t.foreground).child(head);
  if (!c) return root.child(div().text_size(12).text_color(t.dim).child("This command is no longer tracked."));
  const state = live ? `● running ${elapsedS(live.since, Date.now())}s` : done.status === "err" ? "✕ failed" : "✓ finished";
  const lines = tailLines(c.tail, 6);
  return root
    .child(div().text_size(12).text_color(live ? t.working : done.status === "err" ? t.blocked : t.ansi2).child(state))
    .child(div().font_family(mono()).text_size(12).truncate().whitespace_nowrap().child("$ " + (c.label || "")))
    .child(v_flex().p(8).rounded(6).bg(t.surface).font_family(mono()).text_size(11).text_color(t.dim).overflow_hidden()
      .children(lines.length ? lines.map((l) => div().truncate().whitespace_nowrap().child(l || " ")) : [div().child(live ? noOutputText(c.out_lines) : "(no output yet)")]))
    .when(c.source === "screen", (el) => el.child(div().text_size(10.5).text_color(t.muted).child("from screen")))
    .child(div().id("popup-reveal").text_size(12).text_color(t.accent).cursor_pointer()
      .on_click(() => { setShared("agent-map.reveal", sel.id); close(); }).child("show in chat →"));
}
