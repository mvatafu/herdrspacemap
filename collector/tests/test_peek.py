from agent_map_collector import parse_activity
from conftest import fake_hc_with, make_home
import agent_map_collector as C

IDLE = """  Next:

  Finish the tidy-up: make the example module pass its tests

✻ Baked for 12s · done 7:42 PM

──────────── Bolt ─
❯ finish the tidy-up
────────────
  ⏵⏵ auto mode on (shift+tab to cycle) · ← 1 agent
"""

WORKING = """⏺ Reading 1 file… (ctrl+o to expand)
  ⎿  src/a.py
⏺ Searching for 2 patterns… (ctrl+o to expand)
⏺ Finding the latest commits…
  ⎿  git log -5 (ctrl+r to see)
⏺ Updating the config
⏺ Running tests…

✻ Finagling… (12s · ↓ 1.2k tokens · esc to interrupt)

──────────── Bolt ─
❯ 
────────────
  ⏵⏵ auto mode on (shift+tab to cycle)
"""


def test_idle_sample_has_no_spinner():
    assert parse_activity(IDLE) == {"spinner": None, "lines": []}

def test_working_screen():
    r = parse_activity(WORKING)
    assert r["spinner"] == "✻ Finagling… (12s · ↓ 1.2k tokens)"
    assert r["lines"] == ["Searching for 2 patterns…", "Finding the latest commits…", "  git log -5", "Running tests…"]

def test_ignores_input_box_text_and_caps():
    s = "⏺ " + "X" * 300 + "\n✻ Pondering…\n─────\n❯ ⏺ typed ✻ Fake…\n────\n"
    r = parse_activity(s)
    assert r["spinner"] == "✻ Pondering…" and len(r["lines"][0]) == 160

def test_empty_screen():
    assert parse_activity("") == {"spinner": None, "lines": []}

def test_poll_peek_only_known_addrs(tmp_path):
    home = make_home(tmp_path)
    hc = fake_hc_with(screens={"t7a": WORKING, "zzz": WORKING})
    res = C.poll("Demo", 0, home, hc, children=lambda p: [], peek=["t7a", "zzz"])
    assert list(res["peek"]) == ["t7a"] and res["peek"]["t7a"]["spinner"].startswith("✻ Finagling")
    assert "peek" not in C.poll("Demo", 0, home, hc, children=lambda p: [])


BULLET = """● The answer is two backlog items.
● Read(src/a.py)
  ⎿  120 lines
● Write
● Reading 2 files… (ctrl+o to expand)
● Done, all green.
✻ Cooking… (3s · esc to interrupt · ctrl+t to show todos)
❯ 
"""

def test_black_circle_bullet_skips_prose():
    r = parse_activity(BULLET)
    assert r["lines"] == ["Read(src/a.py)", "  120 lines", "Write", "Reading 2 files…"]
    assert r["spinner"] == "✻ Cooking… (3s)"

def test_finished_cooked_is_null():
    assert parse_activity("● Write\n✻ Cooked for 5s\n❯ x\n")["spinner"] is None

def test_weak_glyphs_need_suffix():
    assert parse_activity("· Pondering…\n❯ \n")["spinner"] is None
    assert parse_activity("* Pondering… (4s · esc to interrupt)\n❯ \n")["spinner"] == "* Pondering… (4s)"
    assert parse_activity("✻ Thinking… (esc to interrupt)\n❯ \n")["spinner"] == "✻ Thinking…"

def test_peek_deadline_and_bad_screen(tmp_path, monkeypatch):
    home = make_home(tmp_path)
    hc = fake_hc_with(screens={"t7a": WORKING, "t7c": WORKING})
    clock = iter([0, 1, 100, 200])
    monkeypatch.setattr(C.time, "monotonic", lambda: next(clock))
    res = C.poll("Demo", 0, home, hc, children=lambda p: [], peek=["t7a", "t7c"])
    assert list(res["peek"]) == ["t7a"]
    monkeypatch.undo()
    monkeypatch.setattr(C, "parse_activity", lambda s: 1 / 0)
    assert C.poll("Demo", 0, home, hc, children=lambda p: [], peek=["t7a"])["peek"] == {}
