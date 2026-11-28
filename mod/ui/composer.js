import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea } from "gpui-base";
import { composerKey } from "../logic/viewport.js";
import { teamColor, tint } from "../logic/teamcolor.js";
import { P } from "./palette.js";
import { displayName as D, displayText } from "../logic/displayname.js";

// The input row under the feed (both layouts): recipient chip, input, hint.
export function renderComposer(view, t) {
  const to = view.selected ? "@" + view.selected : "no agent";
  const tc = view.selected ? teamColor(view.selected, view.roster()) : null;
  const tinted = tc && tc !== P.dim;
  const list = view.slashList();
  const idx = Math.min(view.slashIdx, Math.max(0, list.length - 1));
  const menu = list.length ? v_flex().id("slash-list").flex_none().px(12).py(4).border_t(1).border_color(t.border).bg(t.popover).text_size(12)
    .children(list.map((it, i) => h_flex().id("sl-" + i).gap(10).px(8).py(2).rounded(4).cursor_pointer().bg(i === idx ? P.panel : t.popover)
      .on_click((_e, cx) => view.slashComplete(it, cx))
      .child(div().flex_none().text_color(i === idx ? t.accent : P.text).child(it.text.split(" ").length > 2 ? it.name : "/" + it.name))
      .child(div().min_w(0).flex_1().truncate().text_color(P.dim).child(it.desc))
      .when(Boolean(it.src), (el) => el.child(div().flex_none().text_color(P.faint).child(it.src))))) : null;
  const row = h_flex().id("composer").flex_none().items_end().gap(8).px(12).py(9).border_t(1).border_color(t.border).bg(t.popover).text_size(13)
    .on_key_down((e, cx) => {
      if (view.slashKey(e.keystroke, cx)) return;
      // Enter sends; Option+Enter (or Shift+Enter) starts a new line. Handled here, before the textarea sees it.
      const k = composerKey(e.keystroke);
      if (k === "send") { cx.stop_propagation(); view.send(view.input.value(), cx); return; }
      if (k === "newline") { cx.stop_propagation(); view.input.replace("\n"); return; }
      if (e.keystroke === "tab" || e.keystroke === "shift-tab") view.cycle(cx);
    })
    .child(div().id("to").flex_none().px(7).py(1).rounded(4).border(1).border_color(!view.selected ? P.faint : tinted ? tc : t.accent).bg(!view.selected ? P.bg : tinted ? tint(tc, P.bg, 0.25) : t.accent).text_color(!view.selected ? P.dim : tinted ? tc : t.accent_foreground).font_semibold().whitespace_nowrap()
      .cursor_pointer().on_click((_e, cx) => view.cycle(cx)).child(to))
    .child(view.picker && !view.pickFocusFailed
      ? div().flex_1().min_w(0).text_color(t.dim).child("↑ ↓ choose · Enter confirm · Esc cancel (the pop-up has the keyboard)")
      : div().flex_1().min_w(0).child(Textarea.new(view.input)))
    .when(Boolean(view.hint), (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).whitespace_nowrap().child(displayText(view.hint, view.roster().map((a) => a.name)))))
    .child(div().flex_none().text_color(t.dim).whitespace_nowrap().child("⏎ send · ⌥⏎ line"));
  return menu ? v_flex().flex_none().child(menu).child(row) : row;
}
