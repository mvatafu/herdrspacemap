import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings } from "herdr";
import { hhmm } from "../logic/feedfmt.js";
import { answerHint, answerGate, formPlace, pageTitle, pageAnswer } from "../logic/compose.js";
import { displayName as D, displayText } from "../logic/displayname.js";

const mono = () => String(settings().font_family || "Menlo");

// Mix hex colour `c` into `base` by `a` (0..1); anything that is not #rrggbb is returned as is.
export function tint(c, base, a) {
  const p = (s) => (/^#[0-9a-f]{6}/i.test(s || "") ? [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)) : null);
  const x = p(c), y = p(base);
  if (!x || !y) return c;
  return "#" + x.map((v, i) => Math.round(v * a + y[i] * (1 - a)).toString(16).padStart(2, "0")).join("");
}

const sel = (b, t) => (b ? t.blocked : t.border);

export function renderBlocked(view, t, row) {
  const bg = tint(t.blocked, t.surface, 0.14);
  const multi = row.kind === "multi";
  const known = multi || row.kind === "question" || row.kind === "permission" || row.kind === "submit";
  const gate = answerGate(view.store, row, view.roster());
  const old = row.superseded || row.resolved;
  const st = view.answerState.get(row.key) || {};
  const idx = view.picked(row);
  const link = (id, label, fn) => div().id(id + row.key).cursor_pointer().text_color(t.dim).hover((s) => s.text_color(t.foreground))
    .on_click((_e, cx) => fn(cx)).child(label);
  const openTab = link("tab-", "open its tab", () => view.openTab(row));

  const place = formPlace(row);

  const card = v_flex().max_w("88%").my(12).px(15).py(11).gap(6).rounded(12).border(1).border_color(tint(t.blocked, t.surface, 0.5)).bg(bg)
    .child(div().text_size(12).text_color(t.dim)
      .child(h_flex().gap(4).flex_wrap().child(div().text_color(t.blocked).font_semibold().child(D(row.agent)))
        .child(` ${row.addr} is blocked · ${hhmm(row.ts)}${place ? " · " + place : ""}`)));
  // the form's earlier questions, one line each; the submit page lists all the answers itself
  if (row.kind !== "submit") for (const p of row.steps || []) {
    card.child(h_flex().gap(8).text_size(13).text_color(t.dim).child(div().flex_none().text_color(t.blocked).child("✔"))
      .child(div().min_w(0).flex_1().child(`${pageTitle(p) || p.body}${pageAnswer(p) ? " · " + pageAnswer(p).replace(/^you chose: /, "") : ""}`)));
  }
  if (pageTitle(row)) card.child(div().text_size(15).line_height(1.5).child(pageTitle(row)));

  if (row.kind === "unknown") {
    const lines = (row.raw || []).map((l) => div().whitespace_nowrap().child(l || " "));
    return wrap(card.child(v_flex().px(10).py(6).rounded(6).bg(t.canvas).overflow_x_scroll().font_family(mono()).text_size(12).text_color(t.dim).children(lines))
      .child(h_flex().text_size(12).child(openTab)), row);
  }

  if (row.body) {
    card.child(row.kind === "permission"
      ? div().px(8).py(3).rounded(5).bg(t.canvas).font_family(mono()).text_size(13).child(row.body)
      : div().text_size(14).line_height(1.5).text_color(t.dim).child(row.body));
  }

  if (old && !row.answered) {
    return wrap(card.opacity(0.55).child(div().text_size(12).text_color(t.dim).child("no longer waiting")), row);
  }
  if (row.answered) {
    return wrap(card.child(div().text_size(13).text_color(t.dim).child(row.answered
      + (row.tabs && row.kind !== "submit" && !old ? " · next page…" : ""))), row);
  }

  if (known) {
    const opts = v_flex().gap(5).mt(4);
    (row.options || []).forEach((o, i) => {
      const on = multi ? idx.includes(i) : i === idx;
      opts.child(div().id(`opt-${row.key}-${i}`).px(11).py(6).rounded(7).border(1).border_color(sel(on, t)).bg(on ? tint(t.blocked, t.surface, 0.28) : bg)
        .text_size(14).cursor_pointer().on_click((_e, cx) => view.choose(row, i, cx))
        .child(h_flex().gap(8).child(div().flex_none().w(14).text_color(t.blocked).child(multi ? (on ? "✔" : "·") : on ? "❯" : ""))
          .child(div().flex_none().text_color(t.dim).child(`${i + 1}.`)).child(div().min_w(0).flex_1().child(o))));
    });
    card.child(opts);
    const can = gate.ok;
    const busy = st.busy;
    const none = multi && !idx.length;
    const foot = h_flex().gap(10).items_center().mt(2).text_size(12).text_color(t.dim);
    if (can) {
      foot.child(div().id("send-" + row.key).px(14).py(5).rounded(7).bg(t.blocked).text_color(t.background).font_semibold().text_size(14)
        .when(busy || none, (el) => el.opacity(0.5)).when(!busy && !none, (el) => el.cursor_pointer().on_click((_e, cx) => view.answer(row, cx)))
        .child(busy ? "Sending…" : "Send answer"))
        .child(multi ? (none ? "pick at least one" : `${idx.length} picked`) : displayText(answerHint(idx, row.agent), [row.agent]));
    } else if (row.kind === "permission") {
      foot.child("answer it in its tab");
    }
    foot.child(openTab);
    card.child(foot);
    if (st.error) card.child(div().text_size(12).text_color(t.blocked).child(st.error));
  } else {
    card.child(h_flex().text_size(12).child(openTab));
  }
  return wrap(card, row);
}

function wrap(card, row) {
  return div().id("blk-" + row.key).w_full().flex().child(card);
}
