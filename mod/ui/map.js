import { div, svg, PathBuilder } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { fonts } from "herdr";
import { place, applyMoves } from "../logic/placement.js";
import { P, statusColor, kindColor } from "./palette.js";
import { activityBadges } from "../logic/activity.js";
import { waitingText, waitTargets, waitPairs, isWaitLink } from "../logic/working.js";
import { teamColor } from "../logic/teamcolor.js";
import { usageLine } from "../logic/usagefmt.js";
import { displayName as D, displayText } from "../logic/displayname.js";
import { VP0, zoomAt, panBy, toScreen } from "../logic/viewport.js";

const W = 150; // bubble width
const RING = 44;
const LEGEND_H = 30;

let fontName;
const font = () => (fontName ??= fonts().includes("Anthropic Sans") ? "Anthropic Sans" : null);

function callCounts(store) {
  const n = {};
  for (const r of store.rows) if (r.type === "action") n[r.agent] = (n[r.agent] || 0) + 1;
  return n;
}

function unreadBadge(t, n, lowered, z) {
  return div().absolute().top((lowered ? 14 : -6) * z).right((lowered ? -12 : -8) * z).min_w(18 * z).h(18 * z).px(4 * z).rounded(9 * z).bg(P.main).text_color(P.bg)
    .text_size(11 * z).font_semibold().flex().items_center().justify_center().child(String(n));
}

const ICON = { mcp: "plug", files: "file", shell: "terminal" };
const KIND_NAME = { mcp: "MCP call", files: "files", shell: "shell" };
const icon = (kind, px) => svg(`mods/agent-map/icons/${ICON[kind]}.svg`).size(px).flex_none();
const SPOT = { mcp: (el, z) => el.top(-8 * z).left(-8 * z), files: (el, z) => el.top(-8 * z).right(-8 * z), shell: (el, z) => el.bottom(-8 * z).right(-8 * z) };

// Recent MCP / file / shell work: an icon badge per kind at a fixed spot on the ring. Pulses while running,
// stays 5 s after the last call, then fades. The shell badge opens the command popup.
function activityEls(view, name, z) {
  const store = view.store;
  return activityBadges(store.activity, name, Date.now()).map((b) => {
    const col = b.failed ? P.blocked : kindColor(b.kind);
    const el = SPOT[b.kind](div().id(`act-${name}-${b.kind}`).absolute().size(18 * z).rounded(9 * z).bg(col).text_color(P.bg)
      .flex().items_center().justify_center().child(icon(b.kind, 11 * z)), z)
      .opacity(b.fading ? 0 : 1).transition("opacity", { duration: 700, easing: "ease-out" });
    if (b.running) el.loop("opacity", { from: 0.45, to: 1, period: 1000 });
    const chip = b.failed ? "✕" : b.count > 1 ? String(b.count) : null;
    if (chip) el.child(div().absolute().top(-5 * z).right(-6 * z).min_w(12 * z).h(12 * z).px(2 * z).rounded(6 * z).bg(P.text).text_color(P.bg)
      .text_size(8 * z).font_semibold().flex().items_center().justify_center().child(chip));
    if (b.kind === "shell") {
      const run = store.calls[name] || [];
      const id = run.length ? run[run.length - 1].id : b.lastId;
      if (id != null) el.cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); view.openPopup(name, id); });
    }
    return { kind: b.kind, el };
  });
}

// A working agent gets a thin amber arc spinning just outside its ring (like Herdr's own tab spinner).
const ARC = 12;
function halo(name, z) {
  return [svg("mods/agent-map/icons/arc.svg").id("arc-" + name).absolute().top((-ARC / 2) * z).left((-ARC / 2) * z).size((RING + ARC) * z).text_color(P.working).spin(1400)];
}

function bubble(view, t, node, a, counts, team, vp) {
  const z = vp.z, R = RING * z, w = W * z, at = toScreen(vp, node.x, node.y);
  const store = view.store;
  const status = a?.status || "idle";
  const wait = waitingText(a, D);
  const col = waitTargets(a).length ? P.waiting : statusColor(status);
  const role = team;
  const uline = usageLine(store.usage?.[node.name]);
  const unread = store.unread[node.name] || 0;
  const acts = activityEls(view, node.name, z);
  const sel = view.selected === node.name;
  const noTranscript = a && a.transcript === null;
  const doing = noTranscript ? "no transcript" : wait || store.doing[node.name] || "";
  const ring = div().id("ring-" + node.name).size(R).rounded(R / 2).border(3 * z).border_color(role).bg(P.panel).flex().items_center().justify_center()
    .child(div().size(10 * z).rounded(5 * z).bg(col));
  if (waitTargets(a).length) ring.loop("opacity", { from: 0.6, to: 1, period: 2600 });
  if (status === "working") ring.loop("opacity", { from: 0.55, to: 1, period: 1400 });
  return v_flex().id("node-" + node.name).absolute().left(at.x - w / 2).top(at.y - R / 2).w(w).items_center().cursor_pointer()
    .when(Boolean(view.mapEdit), (el) => el.cursor_move())
    .on_mouse_down("left", (e, cx) => {
      if (!view.mapEdit) return;
      cx.stop_propagation();
      view.mapDragged = false;
      view.nodeDrag = { name: node.name, x: e.position.x, y: e.position.y, wx: node.x, wy: node.y };
    })
    .on_click((_e, cx) => { if (!view.mapDragged && !view.mapEdit) view.select(node.name, cx); })
    .child(div().relative().size(R).flex_none()
      .when(status === "working", (el) => el.children(halo(node.name, z)))
      .child(ring)
      .child(div().id("flash-" + node.name).absolute().top(0).left(0).size(R).rounded(R / 2).border(3 * z).border_color(P.done).opacity(view.flash?.has(node.name) ? 1 : 0).transition("opacity", { duration: 700, easing: "ease-out" }))
      .when(sel, (el) => el.child(div().absolute().top(-8 * z).left(-8 * z).size(R + 16 * z).rounded((R + 16 * z) / 2).border(1).border_dashed().border_color(role)))
      .when(waitTargets(a).length > 0, (el) => el.child(div().absolute().bottom(-8 * z).left(-8 * z).size(18 * z).rounded(9 * z).bg(P.waiting).text_color(P.bg)
        .flex().items_center().justify_center().child(svg("mods/agent-map/icons/hourglass.svg").size(11 * z).flex_none())))
      .when(unread > 0, (el) => el.child(unreadBadge(t, unread, acts.some((x) => x.kind === "files"), z)))
      .children(acts.map((x) => x.el)))
    .child(div().mt(4 * z).text_size(12 * z).font_semibold().text_color(role).max_w(w).truncate().child(D(node.name)))
    .when(uline, (el) => el.child(div().text_size(10.5 * z).text_color(P.text).max_w(w).truncate().child(uline)))
    .child(div().text_size(10 * z).text_color(P.dim).max_w(w).truncate().child(`${node.addr} · ${counts[node.name] || 0} calls`))
    .child(div().h(14 * z).text_size(10.5 * z).text_color(P.dim).max_w(w).truncate().whitespace_nowrap().child(doing));
}

function links(t, layout, vp, waits) {
  const els = [];
  layout.links.forEach((l, i) => {
    const wait = isWaitLink(waits, l);
    const b = PathBuilder.stroke(wait ? 2.5 : 1.5);
    l.points.forEach(([x, y], k) => {
      const p = toScreen(vp, x, k ? y : y + 62); // start below the lead's text
      return k ? b.line_to(p.x, p.y) : b.move_to(p.x, p.y);
    });
    const el = window.paint_path(b.build(), wait ? P.waiting : P.line).absolute().top(0).left(0).size_full();
    els.push(wait ? div().id(`wlink-${l.from}-${l.to}`).absolute().top(0).left(0).size_full().child(el).loop("opacity", { from: 0.35, to: 1, period: 1600 }) : el);
  });
  return els;
}

const DOT = 10;
const gone = (view, key) => view.pulseGo?.has(key);

// A dot travels from sender to receiver in a straight line (left/top transition); peers also get
// a temporary dashed line. The receiver's ring flashes on arrival (view.flash).
function pulses(view, t, layout, byName, vp) {
  const els = [];
  const at = new Map(layout.nodes.map((n) => [n.name, toScreen(vp, n.x, n.y)]));
  for (const p of view.store.pulses) {
    const a = at.get(p.from), b = at.get(p.to);
    if (!a || !b) continue;
    const pa = byName.get(p.from), pb = byName.get(p.to);
    const related = pa?.parent === pb?.addr || pb?.parent === pa?.addr;
    if (!related) {
      const pb2 = PathBuilder.stroke(1.5).dash_array([5, 4]).move_to(a.x, a.y).line_to(b.x, b.y);
      els.push(window.paint_path(pb2.build(), P.main).absolute().top(0).left(0).size_full());
    }
    const go = gone(view, p.key);
    const pt = go ? b : a;
    els.push(div().id("pulse-" + p.key).absolute().left(pt.x - DOT / 2).top(pt.y - DOT / 2).size(DOT).rounded(DOT / 2).bg(P.main)
      .transition("left", { duration: 900, easing: "ease-in-out" }).transition("top", { duration: 900, easing: "ease-in-out" }));
  }
  return els;
}

function legend(t, view) {
  const item = (c, label) => h_flex().items_center().gap(4)
    .child(div().size(8).rounded(4).bg(c)).child(label);
  return h_flex().absolute().left(12).bottom(8).gap(14).text_size(11).text_color(P.dim)
    .child(div().id("legend-hide").cursor_pointer().text_color(P.faint).hover((s) => s.text_color(P.text))
      .on_click((_e, cx) => view.toggleLegend(cx)).child("✕"))
    .child(div().child("centre dot:"))
    .child(item(P.working, "working")).child(item(P.idle, "idle")).child(item(P.waiting, "waiting on other agents"))
    .child(item(P.blocked, "blocked · needs you")).child(item(P.done, "done"))
    .child(div().child("·  around:"))
    .children(["mcp", "files", "shell"].map((k) => h_flex().items_center().gap(4)
      .child(div().size(14).rounded(7).bg(kindColor(k)).text_color(P.bg).flex().items_center().justify_center().child(icon(k, 9)))
      .child(KIND_NAME[k])));
}

// Collapsed layout: one non-wrapping row of chips, scrolling sideways.
export function renderChips(view, t, roster) {
  return h_flex().id("chips").flex_none().w_full().gap(8).p(12).items_center().overflow_x_scrollbar().children(roster.map((a) => {
    const unread = view.store.unread[a.name] || 0;
    const sel = view.selected === a.name;
    return h_flex().id("chip-" + a.name).flex_none().items_center().gap(6).px(10).h(26).rounded(13).border(1).border_color(sel ? P.main : P.line)
      .text_size(12).text_color(P.text).cursor_pointer().on_click((_e, cx) => view.select(a.name, cx))
      .child(div().size(8).rounded(4).bg(statusColor(a.status || "idle")))
      .child(D(a.name))
      .when(unread > 0, (el) => el.child(div().px(5).rounded(8).bg(P.main).text_color(P.bg).text_size(10).child(String(unread))));
  }));
}

// Top-right buttons: side-by-side / stacked layout, zoom out / reset / in, legend.
function controls(view, t) {
  const btn = (id, label, fn, title) => div().id(id).px(8).h(24).flex().items_center().rounded(6).border(1).border_color(P.line).bg(P.panel)
    .text_size(11).text_color(P.dim).cursor_pointer().hover((s) => s.text_color(P.text).border_color(P.dim))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }).child(label);
  const z = (view.vp ?? VP0).z;
  return h_flex().absolute().top(10).right(10).gap(6)
    .child(btn("ctl-layout", view.layout === "stacked" ? "⇆ side by side" : "⇅ stacked", (cx) => view.toggleLayout(cx)))
    .child(btn("ctl-zout", "−", (cx) => view.zoomMap(1 / 1.2, cx)))
    .child(btn("ctl-zreset", Math.round(z * 100) + "%", (cx) => view.resetMap(cx)))
    .child(btn("ctl-zin", "+", (cx) => view.zoomMap(1.2, cx)))
    .child(btn("ctl-edit", view.mapEdit ? "✓ done" : "✎ edit", (cx) => view.toggleEdit(cx)))
    .when(Boolean(view.mapEdit) || Object.keys(view.moves ?? {}).length > 0, (el) => el.child(btn("ctl-arrange", "auto-arrange", (cx) => view.autoArrange(cx))))
    .when(view.legendHidden, (el) => el.child(btn("ctl-legend", "legend", (cx) => view.toggleLegend(cx))));
}

export function renderMap(view, t) {
  const roster = view.roster();
  const size = view.size ?? { width: 600, height: 440 };
  const vp = view.vp ?? VP0;
  const root = div().id("map").relative().size_full().overflow_hidden().bg(P.bg)
    .on_size_change((s, cx) => {
      if (!view.size || view.size.width !== s.width || view.size.height !== s.height) {
        view.size = s;
        cx.notify();
      }
    })
    // Drag the background to move; Cmd/Ctrl+scroll or pinch to zoom; scroll to move; double-click resets.
    .on_mouse_down("left", (e, cx) => {
      view.mapDragged = false;
      if (e.click_count === 2) { view.resetMap(cx); return; }
      view.mapDrag = { x: e.position.x, y: e.position.y, moved: 0 };
    })
    .on_window_mouse_move((e, cx) => {
      const nd = view.nodeDrag;
      if (nd) {
        if (e.pressed_button !== "left") { view.nodeDrag = null; return; }
        const z = (view.vp ?? VP0).z;
        view.mapDragged = true;
        (view.moves ||= {})[nd.name] = { x: nd.wx + (e.position.x - nd.x) / z, y: nd.wy + (e.position.y - nd.y) / z };
        cx.notify();
        return;
      }
      const d = view.mapDrag;
      if (!d) return;
      if (e.pressed_button !== "left") { view.mapDrag = null; return; }
      const dx = e.position.x - d.x, dy = e.position.y - d.y;
      d.x = e.position.x; d.y = e.position.y; d.moved += Math.abs(dx) + Math.abs(dy);
      if (d.moved > 4) { view.mapDragged = true; view.vp = panBy(view.vp ?? VP0, dx, dy); cx.notify(); }
    })
    .on_window_mouse_up("left", () => {
      const moved = view.nodeDrag && view.mapDragged;
      view.mapDrag = null; view.nodeDrag = null;
      if (moved) view.saveUi();
    })
    .on_scroll_wheel((e, cx) => {
      const p = e.local_position ?? { x: size.width / 2, y: size.height / 2 };
      if (e.modifiers?.platform || e.modifiers?.control) view.vp = zoomAt(view.vp ?? VP0, Math.exp(e.delta.y * 0.01), p.x, p.y);
      else view.vp = panBy(view.vp ?? VP0, e.delta.x, e.delta.y);
      cx.notify();
    })
    .on_pinch((e, cx) => {
      const p = e.local_position ?? { x: size.width / 2, y: size.height / 2 };
      view.vp = zoomAt(view.vp ?? VP0, 1 + e.delta, p.x, p.y);
      cx.notify();
    });
  const f = font();
  if (f) root.font_family(f);
  const layout0 = place(roster, { width: size.width, height: Math.max(200, size.height - (view.legendHidden ? 0 : LEGEND_H)) });
  const layout = applyMoves(layout0, view.moves);
  const byName = new Map(roster.map((a) => [a.name, a]));
  const counts = callCounts(view.store);
  const z = vp.z;
  return root
    .children(layout.boxes.map((b) => {
      const p = toScreen(vp, b.x - 12, b.y - 8);
      return div().absolute().left(p.x).top(p.y).w((b.w + 24) * z).h((b.h + 56) * z).rounded(10 * z).border(1).border_dashed().border_color(P.line)
        .child(div().absolute().top(6 * z).left(12 * z).text_size(10 * z).text_color(P.dim).child(`${b.lead}'s team`));
    }))
    .children(links(t, layout, vp, waitPairs(roster)))
    .children(layout.nodes.map((n) => bubble(view, t, n, byName.get(n.name), counts, teamColor(n.name, roster), vp)))
    .children(pulses(view, t, layout, byName, vp))
    .when(!view.legendHidden, (el) => el.child(legend(t, view)))
    .child(controls(view, t));
}
