import agent_map_collector as C
from agent_map_collector import screen_count
from conftest import fake_hc_with, make_home

RUNNING = """⏺ Capturing running-command screen text · 4s
  ⎿  $ (sleep 5; hc read t7d >
     /tmp/x/running.txt) & for i
     in 1 2 3 4 5 6 7; do echo "progress $i"; sleep 1; done (5s · 6 lines)
     (ctrl+b to run in background)

✶ Tinkering… (16s · ↓ 1.0k tokens)

──────────── Bolt ─
❯ 
────────────
"""


def test_fixture_and_variants():
    assert screen_count(RUNNING) == 6
    assert screen_count(RUNNING.replace("(5s · 6 lines)", "(3s)")) is None
    assert screen_count(RUNNING.replace("(5s · 6 lines)", "(1s · 1 line)")) == 1
    assert screen_count(RUNNING.replace("(5s · 6 lines)", "(1m 5s · 120 lines)")) == 120
    assert screen_count(RUNNING.replace("⏺", "●").replace("Capturing running-command screen text", "Running 1 shell command")) == 6


def test_no_running_block_gives_none():
    done = "⏺ Ran 2 shell commands\n  ⎿  done (5s · 6 lines)\n\n──────\n❯ \n"
    assert screen_count(done) is None and screen_count("") is None and screen_count(None) is None


def test_last_block_wins_and_prompt_box_is_excluded():
    two = RUNNING.replace("\n✶", "\n⏺ Another · 1s\n  ⎿  $ sleep 9 (9s · 2 lines)\n\n✶")
    assert screen_count(two) == 2
    boxed = "⏺ x\n  ⎿  $ cmd (2s)\n──────────────\n❯ note (4s · 9 lines)\n"
    assert screen_count(boxed) is None


def test_out_lines_set_on_running_entry_without_tail(tmp_path):
    home = make_home(tmp_path)
    r = C.poll("Demo", 0, home, fake_hc_with(screens={"t7c": RUNNING}), children=lambda p: [201] if p == 200 else [])
    run = [a for a in r["agents"] if a["addr"] == "t7c"][0]["running"]
    assert run and run[0]["tail"] == [] and run[0]["out_lines"] == 6
    r = C.poll("Demo", 0, home, fake_hc_with(screens={"t7c": RUNNING.replace("(5s · 6 lines)", "(3s)")}),
               children=lambda p: [201] if p == 200 else [])
    assert "out_lines" not in [a for a in r["agents"] if a["addr"] == "t7c"][0]["running"][0]
