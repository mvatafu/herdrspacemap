import json

import pytest

import agent_map_collector as C
from agent_map_collector import parse_blocked, screen_tail
from conftest import FX, fake_hc, fake_hc_with, make_home, read


def poll(*a, **k):
    return C.poll(*a, children=lambda p: [201] if p == 200 else [], **k)


def test_question_prompt():
    b = parse_blocked(read("screen_question.txt"))
    assert b["kind"] == "question" and b["options"] == ["Red", "Green", "Blue"]
    assert b["title"] == "Map test" and "Which color" in b["body"] and b["raw"] == []

@pytest.mark.parametrize("name", ["screen_plan.txt", "screen_multiselect.txt", "screen_ten_options.txt", "screen_running.txt"])
def test_anything_else_fails_closed(name):
    b = parse_blocked(read(name))
    assert b["kind"] == "unknown" and b["options"] == [] and 1 <= len(b["raw"]) <= 15

def test_empty_and_garbage():
    assert parse_blocked("")["kind"] == "unknown"
    assert parse_blocked("1. one\n2. two\n")["kind"] == "unknown"        # numbered text without a prompt frame

def test_two_cursors_or_gap_fail_closed():
    q = read("screen_question.txt")
    assert parse_blocked(q.replace("  2. Green", "❯ 2. Green"))["kind"] == "unknown"
    assert parse_blocked(q.replace("  3. Blue", "  4. Blue"))["kind"] == "unknown"

def test_screen_tail():
    assert screen_tail(read("screen_running.txt")) == ["collected 12 items", "tests/a.py ....", "tests/b.py .."]
    assert screen_tail("") == [] and screen_tail(read("screen_question.txt")) == []

def test_screen_tail_caps_lines_and_width():
    s = "● Bash(x)\n  ⎿  " + "\n     ".join(["l%d" % i for i in range(9)] + ["y" * 300]) + "\n"
    t = screen_tail(s)
    assert len(t) == 5 and t[-1] == "y" * 200 and t[0] == "l5"

def test_poll_emits_blocked_once(tmp_path):
    home = make_home(tmp_path); hc = fake_hc_with(status={"t7c": "blocked"}, screens={"t7c": read("screen_permission_unrecorded.txt")})
    one = poll("Demo", 0, home, hc); two = poll("Demo", one["seq"], home, hc)
    bl = [e for e in one["events"] if e["type"] == "blocked"]
    assert len(bl) == 1 and bl[0]["agent"] == "bolt_helper1" and bl[0]["blocked"]["kind"] == "permission"
    assert bl[0]["ts"].endswith("Z")
    assert two["events"] == []
    assert [a for a in two["agents"] if a["addr"] == "t7c"][0]["blocked"]["kind"] == "permission"
    three = poll("Demo", two["seq"], home, fake_hc)                         # no longer blocked
    assert [e["type"] for e in three["events"]] == ["unblocked"]
    assert [a for a in three["agents"] if a["addr"] == "t7c"][0]["blocked"] is None

def test_question_change_reemits_but_redraw_does_not(tmp_path):
    home = make_home(tmp_path); q = read("screen_question.txt")
    st = {"t7c": "blocked"}
    one = poll("Demo", 0, home, fake_hc_with(st, {"t7c": q}))
    redraw = poll("Demo", one["seq"], home, fake_hc_with(st, {"t7c": q.replace("Pick red.", "Pick the red one.")}))
    assert redraw["events"] == []
    changed = poll("Demo", redraw["seq"], home, fake_hc_with(st, {"t7c": q.replace("Which color", "Which shade")}))
    assert [e["type"] for e in changed["events"]] == []        # body is not part of the key
    other = poll("Demo", changed["seq"], home, fake_hc_with(st, {"t7c": q.replace("Map test", "Other")}))
    assert [e["type"] for e in other["events"]] == ["blocked"]
    assert other["events"][0]["blocked"]["options"] == ["Red", "Green", "Blue"]

def test_tail_from_screen(tmp_path):
    home = make_home(tmp_path)
    r = poll("Demo", 0, home, fake_hc_with(screens={"t7c": read("screen_running.txt")}))
    run = [a for a in r["agents"] if a["addr"] == "t7c"][0]["running"]
    assert run and run[0]["tail"] == ["collected 12 items", "tests/a.py ....", "tests/b.py .."] and run[0]["source"] == "screen"

def test_tail_errors_never_raise(tmp_path):
    home = make_home(tmp_path)
    for s in ("", OSError("boom")):
        r = poll("Demo", 0, home, fake_hc_with(screens={"t7c": s}))
        run = [a for a in r["agents"] if a["addr"] == "t7c"][0]["running"]
        assert run and run[0]["tail"] == [] and run[0]["source"] == ""

def test_tail_from_child_terminal(tmp_path):
    home = make_home(tmp_path)
    seen = []
    base = fake_hc_with(screens={"t7c": read("screen_running.txt"), "t9": "\n".join(["a", "b", "c", "d", "e", "f", "", ""])},
                        children={"t7c": "t9"})
    def hc(args):
        seen.append(args); return base(args)
    p = home / ".claude/projects/-w-proj/S2.jsonl"
    p.write_text(p.read_text().replace("sleep 99", "hc run npm test"))
    r = poll("Demo", 0, home, hc)
    run = [a for a in r["agents"] if a["addr"] == "t7c"][0]["running"]
    assert run[0]["source"] == "terminal" and run[0]["tail"] == ["b", "c", "d", "e", "f"]
    assert ["read", "t9", "--lines", "5"] in seen

def test_background_output_path_and_file_tail(tmp_path):
    out = tmp_path / "bm.output"; out.write_text("\n".join(f"line{i}" for i in range(10)) + "\n")
    msg = f"Command running in background with ID: bm1. Output is being written to: {out}. You will be notified"
    assert C.background_output_path(msg) == str(out)
    assert C.background_output_path("nothing here") is None
    assert C.file_tail(str(out)) == [f"line{i}" for i in range(5, 10)]
    assert C.file_tail(str(tmp_path / "missing")) == []


def test_tabbed_form_question():
    b = parse_blocked(read("screen_tabbed.txt"))
    assert b["kind"] == "question" and b["options"] == ["Red (Recommended)", "Green", "Blue"]
    assert b["title"] == "Colour"                      # the first open tab
    assert b["body"].startswith("The map test needs") and "│" not in b["body"] and b["body"].count("\n") == 1

def test_new_footer_and_quoted_body_on_a_single_question():
    q = read("screen_question.txt").replace("↑/↓ to navigate", "Tab/Arrow keys to navigate")
    q = q.replace("Which color do you pick", "│ Which color do you pick")
    b = parse_blocked(q)
    assert b["kind"] == "question" and b["body"] == "Which color do you pick for the map test?"

def test_tabbed_header_variants_fail_closed():
    t = read("screen_tabbed.txt")
    assert parse_blocked(t.replace("☐ Colour  ☐ Size", "✔ Colour  ✔ Size"))["kind"] == "unknown"   # no open tab
    assert parse_blocked(t.replace("  →", ""))["kind"] == "unknown"                                # not a tab strip
    assert parse_blocked(t.replace("Tab/Arrow keys", "Some keys"))["kind"] == "unknown"            # unknown footer
    assert parse_blocked(t.replace("❯ 1. Red (Recommended)", "❯ 1. ☐ Red"))["kind"] == "unknown"  # multi-select in a form

def test_glued_description_fails_closed():
    q = read("screen_question.txt").replace("❯ 1. Red", "❯ 1. Red     Pick red.")
    b = parse_blocked(q)
    assert b["kind"] == "unknown" and b["options"] == []

def test_departed_blocked_agent_is_pruned(tmp_path):
    home = make_home(tmp_path); q = read("screen_question.txt")
    one = poll("Demo", 0, home, fake_hc_with({"t7c": "blocked"}, {"t7c": q}))
    # ls failing must not prune
    bad = poll("Demo", one["seq"], home, lambda a: "not json")
    assert bad["events"] == []
    # agent gone from the roster: unblocked names it, once
    gone = lambda a: json.dumps({"terminals": []}) if a[:2] == ["ls", "--json"] else ""
    two = poll("Demo", one["seq"], home, gone)
    assert [(e["type"], e["agent"]) for e in two["events"]] == [("unblocked", "bolt_helper1")]
    three = poll("Demo", two["seq"], home, gone)
    assert three["events"] == []
    # reused address, not blocked: no spurious unblocked
    four = poll("Demo", three["seq"], home, fake_hc)
    assert [e["type"] for e in four["events"]] == []


def test_permission_prompt_from_a_hook():
    b = parse_blocked(read("screen_permission_hook.txt"))
    assert b["kind"] == "permission" and b["title"] == "Do you want to proceed?"
    assert b["options"] == ["Yes", "No"] and b["cursor"] == 0 and b["raw"] == []
    assert "git push needs the user's go-ahead" in b["body"] and "Bash command" in b["body"]

def test_permission_prompt_unindented():
    b = parse_blocked(read("screen_permission_unrecorded.txt"))
    assert b["kind"] == "permission" and len(b["options"]) == 3 and b["options"][0] == "Yes"
    assert "touch /tmp/demo-probe" in b["body"]

def test_permission_without_cursor_or_footer_fails_closed():
    s = read("screen_permission_hook.txt")
    assert parse_blocked(s.replace("❯ 1. Yes", "  1. Yes"))["kind"] == "unknown"
    assert parse_blocked(s.replace("Esc to cancel · Tab to amend", ""))["kind"] == "unknown"
    assert parse_blocked(s.replace("   2. No", "   3. No"))["kind"] == "unknown"


def _proc(tmp_path, child, target):
    fd = tmp_path / "proc" / str(child) / "fd"
    fd.mkdir(parents=True)
    (fd / "1").symlink_to(target)
    return str(tmp_path / "proc")

def test_foreground_output_file_of_a_running_command(tmp_path):
    out = tmp_path / "claude-1" / "proj" / "sess" / "tasks" / "b1.output"
    out.parent.mkdir(parents=True)
    out.write_text("step 1\nstep 2\n\nstep 3\n")
    proc = _proc(tmp_path, 301, out)
    assert C.fg_output_file(300, lambda p: [301] if p == 300 else [], proc=proc) == str(out)
    assert C.fg_output_file(300, lambda p: [301], proc=proc, skip={str(out)}) is None
    assert C.fg_output_file(None, lambda p: [301], proc=proc) is None
    r = [{"id": "u1", "label": "python3 x.py", "tail": [], "source": ""}]
    C._running_tails(r, {"addr": "t1", "pid": 300}, {}, [], lambda a: "", children=lambda p: [301] if p == 300 else [], proc=proc)
    assert r[0]["tail"] == ["step 1", "step 2", "step 3"] and r[0]["source"] == "file"

def test_other_stdout_targets_are_ignored(tmp_path):
    other = tmp_path / "log.txt"; other.write_text("x\n")
    proc = _proc(tmp_path, 301, other)
    assert C.fg_output_file(300, lambda p: [301], proc=proc) is None
    assert C.fg_output_file(300, lambda p: [302], proc=proc) is None   # no such process


def test_finished_background_jobs_end_from_their_output_file(tmp_path):
    files = {}
    for k, body in {"a": "x\n[exited with code 0]\n", "b": "boom\n[exited with code 1]\n", "c": "[killed]\n",
                    "d": "still going\n", "e": "line [exited with code 0] inside\n"}.items():
        files[k] = tmp_path / (k + ".output"); files[k].write_text(body)
    st = {"bg": {k: str(p) for k, p in files.items()},
          "bg_open": {k: {"id": k, "kind": "shell", "label": k, "ts": "2026-11-21T10:00:00Z"} for k in files}}
    evs = C.end_finished_bg(st, "w", "t1", "2026-11-21T10:00:05Z")
    assert sorted((e["id"], e["status"]) for e in evs) == [("a", "ok"), ("b", "err"), ("c", "err")]
    assert all(e["type"] == "action_end" and e["ms"] == 5000 and e["agent"] == "w" for e in evs)
    assert sorted(st["bg_open"]) == ["d", "e"] and sorted(st["bg"]) == ["d", "e"]
    assert C.end_finished_bg({}, "w", "t1", "2026-11-21T10:00:05Z") == []


# ---- multi-question forms, recorded from Claude Code 2.1.336 (old) and 2.1.352 (new)

def form(name):
    b = parse_blocked(read("screen_" + name + ".txt"))
    return b

def test_new_format_questions():
    b = form("form_new_first")
    assert (b["kind"], b["title"], b["body"]) == ("question", "Colour", "Which colour do you want?")
    assert b["options"] == ["Red", "Green", "Blue"]
    b = form("form_new_single")
    assert (b["kind"], b["title"], b["options"]) == ("question", "Pet", ["Cat", "Dog"])

def test_form_question_revisited_drops_the_tick():
    for n in ("form_new_back", "form_old_back"):
        b = form(n)
        assert (b["kind"], b["title"], b["options"]) == ("question", "", ["Small", "Large"]), n

def test_multi_select():
    for n, checked, done in (("form_new_multi", [0, 2], ["right"]), ("form_old_multi", [0], ["right"])):
        b = form(n)
        assert (b["kind"], b["options"]) == ("multi", ["Cheese", "Olives", "Basil"]), n
        assert b["checked"] == checked and b["done"] == done and b["body"] == "Which toppings do you want?"
    a, o = form("form_new_multi_alone"), form("form_old_multi_alone")
    assert (a["title"], a["options"], a["checked"], a["done"]) == ("Fruit", ["Apple", "Pear", "Fig"], [], ["right", "enter"])
    assert (o["title"], o["options"], o["checked"], o["done"]) == ("Fruit", ["Apple", "Pear", "Fig"], [], ["right"])

def test_submit_page():
    for n in ("form_new_submit", "form_old_submit"):
        b = form(n)
        assert (b["kind"], b["options"]) == ("submit", ["Submit answers", "Cancel"]), n
        assert "Green" in b["body"] and "Small" in b["body"] and "Cheese, Basil" in b["body"]

def test_forms_fail_closed():
    for n in ("form_new_first", "form_new_multi", "form_new_submit", "form_old_multi", "form_old_submit"):
        s = read("screen_" + n + ".txt")
        assert parse_blocked(s.replace("❯ 1.", "  1."))["kind"] == "unknown", n         # no cursor
        assert parse_blocked(s.replace("  2. ", "  7. "))["kind"] == "unknown", n       # numbers do not run
        assert parse_blocked(s.rstrip() + "\n\n● more output\n")["kind"] == "unknown", n  # not the bottom of the screen
    assert parse_blocked(read("screen_form_new_first.txt").replace("esc to cancel", "x to cancel"))["kind"] == "unknown"

def test_new_permission_prompt():
    b = form("permission_new")
    assert (b["kind"], b["title"], b["cursor"], len(b["options"])) == ("permission", "Do you want to proceed?", 0, 4)
    assert "touch probe-file.txt" in b["body"]

def test_submit_page_key_follows_the_answers():
    b = form("form_new_submit")
    assert C._blocked_key(b) != C._blocked_key({**b, "body": b["body"].replace("Green", "Red")})
    m = form("form_new_multi")
    assert C._blocked_key(m) == C._blocked_key({**m, "checked": []})   # a tick is not a new prompt

def test_every_page_of_a_form_names_the_same_tabs():
    for lay in ("new", "old"):
        for n in ("multi", "submit"):
            assert form(f"form_{lay}_{n}")["tabs"] == ["Colour", "Size", "Toppings"], (lay, n)
        assert form(f"form_{lay}_back")["tabs"] == ["Toppings", "Size"]
    assert form("form_new_first")["tabs"] == ["Colour", "Size", "Toppings"]
    assert "tabs" not in form("form_new_single")
