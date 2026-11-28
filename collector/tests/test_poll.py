import json

import agent_map_collector as C
from agent_map_collector import read_new, resolve_transcript, roster_from
from conftest import FX, fake_hc, make_home


def poll(*a, **k):
    return C.poll(*a, children=lambda p: [201] if p == 200 else [], **k)


def test_roster_filters_by_space_prefix_and_agent():
    r = roster_from(json.loads((FX / "hc_ls.json").read_text()), "Demo")
    assert [(a["name"], a["addr"]) for a in r] == [("bolt", "t7a"), ("bolt_helper1", "t7c")]


def test_roster_reads_labels_where_and_foreground_pid():
    ls = {"terminals": [{"address": "t1", "agent": "claude-code", "labels": {"where": "Demo / A"},
                         "foreground": {"pid": 7}, "status": {"state": "busy"}}]}
    assert roster_from(ls, "Demo") == [{"name": "t1", "addr": "t1", "status": "busy", "pid": 7, "parent": None}]


def test_resolve_by_pid_then_children(tmp_path):
    home = make_home(tmp_path)
    assert resolve_transcript(100, home, children=lambda p: []).name == "S1.jsonl"
    assert resolve_transcript(200, home, children=lambda p: [201]).name == "S2.jsonl"   # claude is a child
    assert resolve_transcript(999, home, children=lambda p: []) is None
    assert resolve_transcript(None, home) is None

def test_partial_last_line_is_left_for_next_time(tmp_path):
    p = tmp_path / "t.jsonl"; p.write_bytes(b'{"a":1}\n{"b":')
    recs, off, skipped = read_new(p, 0)
    assert recs == [{"a": 1}] and off == 8 and skipped == 0
    p.write_bytes(b'{"a":1}\n{"b":2}\nnot json\n')
    recs, off, skipped = read_new(p, off)
    assert recs == [{"b": 2}] and skipped == 1 and off == p.stat().st_size

def test_poll_is_incremental_and_numbers_events(tmp_path):
    home = make_home(tmp_path)
    one = poll("Demo", 0, home, fake_hc)
    assert one["version"] == "34" and [e["seq"] for e in one["events"]] == list(range(1, len(one["events"]) + 1))
    assert {a["name"] for a in one["agents"]} == {"bolt", "bolt_helper1"}
    assert [r["id"] for a in one["agents"] if a["name"] == "bolt_helper1" for r in a["running"]] == ["s3"]
    two = poll("Demo", one["seq"], home, fake_hc)
    assert two["events"] == [] and two["seq"] == one["seq"]
    assert poll("Demo", 2, home, fake_hc)["events"][0]["seq"] == 3      # replay from the log

def test_new_session_does_not_replay_old(tmp_path):
    home = make_home(tmp_path); first = poll("Demo", 0, home, fake_hc)
    (home / ".claude/sessions/100.json").write_text(json.dumps({"sessionId": "S9", "cwd": "/w/proj"}))
    (home / ".claude/projects/-w-proj/S9.jsonl").write_text(json.dumps(
        {"type": "user", "timestamp": "2026-11-21T12:00:00Z", "origin": {"kind": "human"}, "message": {"content": "fresh"}}) + "\n")
    nxt = poll("Demo", first["seq"], home, fake_hc)
    assert [e["text"] for e in nxt["events"] if e["type"] == "user_msg"] == ["fresh"]

def test_unresolvable_agent_still_listed(tmp_path):
    home = make_home(tmp_path); (home / ".claude/sessions/100.json").unlink()
    b = [a for a in poll("Demo", 0, home, fake_hc)["agents"] if a["name"] == "bolt"][0]
    assert b["transcript"] is None and b["status"] is not None

def test_caps_and_odd_space_names(tmp_path):
    home = make_home(tmp_path)
    assert len(poll("Demo", 0, home, fake_hc)["events"]) <= 300
    poll("A/B ..", 0, home, fake_hc)                                   # must not escape the state dir
    assert {p.name for p in (home / ".local/state/agent-map").iterdir()} == {"Demo", "A_B___"}

def test_rotation_keeps_recent_replay(tmp_path, monkeypatch):
    monkeypatch.setattr(C, "ROTATE_BYTES", 500)
    home = make_home(tmp_path); one = poll("Demo", 0, home, fake_hc)
    d = home / ".local/state/agent-map/Demo"
    assert (d / "events.1.jsonl").exists()
    tail = poll("Demo", one["seq"] - 3, home, fake_hc)["events"]
    assert [e["seq"] for e in tail] == [one["seq"] - 2, one["seq"] - 1, one["seq"]]


def test_kill_between_append_and_offsets_write_no_duplicate_seqs(tmp_path):
    home = make_home(tmp_path)
    off = home / ".local/state/agent-map/Demo/offsets.json"
    poll("Demo", 0, home, fake_hc)          # creates the state dir
    off.write_text(json.dumps({"seq": 0, "agents": {}}))   # snapshot before a poll
    poll("Demo", 0, home, fake_hc)          # appends events 1..k again
    off.write_text(json.dumps({"seq": 0, "agents": {}}))   # killed before offsets write
    again = poll("Demo", 0, home, fake_hc)
    seqs = [e["seq"] for e in again["events"]]
    assert seqs and seqs == list(range(1, len(seqs) + 1))


def test_partial_last_log_line_does_not_swallow_next_event(tmp_path):
    home = make_home(tmp_path)
    d = home / ".local/state/agent-map/Demo"
    d.mkdir(parents=True)
    (d / "events.jsonl").write_text('{"seq": 1, "ts": "x", "ty')
    r = poll("Demo", 0, home, fake_hc)
    assert r["events"] and r["events"][0]["seq"] == 1 and "type" in r["events"][0]


def test_hc_bin_falls_back_to_local_bin(tmp_path, monkeypatch):
    (tmp_path / ".local" / "bin").mkdir(parents=True)
    (tmp_path / ".local" / "bin" / "hc").write_text("#!/bin/sh\n")
    monkeypatch.setattr("shutil.which", lambda name: None)
    monkeypatch.setattr(C.Path, "home", classmethod(lambda cls: tmp_path))
    assert C._hc_bin() == str(tmp_path / ".local" / "bin" / "hc")
    monkeypatch.setattr("shutil.which", lambda name: "/usr/bin/hc")
    assert C._hc_bin() == "/usr/bin/hc"


def test_after_zero_returns_newest_max_events(tmp_path, monkeypatch):
    d = tmp_path / ".local" / "state" / "agent-map" / "Demo"
    d.mkdir(parents=True)
    (d / "events.jsonl").write_text("".join(json.dumps({"seq": i, "type": "x"}) + "\n" for i in range(1, 11)))
    monkeypatch.setattr(C, "MAX_EVENTS", 4)
    assert [e["seq"] for e in C._replay(d, 0)] == [7, 8, 9, 10]
    assert [e["seq"] for e in C._replay(d, 2)] == [3, 4, 5, 6]   # catching up: oldest first


def test_subprocess_calls_have_timeouts_and_fail_closed(monkeypatch):
    seen = []

    def boom(*a, **kw):
        seen.append(kw.get("timeout"))
        raise C.subprocess.TimeoutExpired(a[0], kw.get("timeout"))

    monkeypatch.setattr(C.subprocess, "run", boom)
    assert C.pgrep_children(1) == []
    assert C._hc_cli(["ls", "--json"]) == ""
    assert len(seen) == 2 and all(isinstance(t, (int, float)) and t > 0 for t in seen)


def test_replay_loads_old_events_without_usage(tmp_path):
    from agent_map_collector import _replay
    (tmp_path / "events.jsonl").write_text(
        '{"seq":1,"type":"reply","text":"a"}\n{"seq":2,"type":"usage","model":"m","ctx":5}\n')
    assert [e["seq"] for e in _replay(tmp_path, 0)] == [1, 2]


def _usage_home(tmp_path):
    home = make_home(tmp_path)
    t = home / ".claude/projects/-w-proj/S1.jsonl"
    recs = [
        {"type": "assistant", "timestamp": "2026-11-21T10:00:00Z", "message": {
            "model": "claude-opus-5-5", "content": [{"type": "text", "text": "old"}],
            "usage": {"input_tokens": 1, "cache_creation_input_tokens": 2, "cache_read_input_tokens": 3}}},
        {"type": "assistant", "timestamp": "2026-11-21T10:01:00Z", "message": {
            "model": "claude-sonnet-5-5", "content": [{"type": "text", "text": "new"}],
            "usage": {"input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 30}}},
        {"type": "assistant", "timestamp": "2026-11-21T10:02:00Z", "message": {
            "model": "<synthetic>", "content": [{"type": "text", "text": "x"}], "usage": {"input_tokens": 9}}},
        {"type": "assistant", "timestamp": "2026-11-21T10:03:00Z", "message": {"content": [{"type": "text", "text": "nousage"}]}},
    ]
    t.write_text("\n".join(json.dumps(r) for r in recs) + "\n")
    return home


def _usage(res, agent="bolt"):
    return [(e["model"], e["ctx"]) for e in res["events"] if e["type"] == "usage" and e["agent"] == agent]


def test_idle_agent_without_usage_state_gets_one_usage_event(tmp_path):
    home = _usage_home(tmp_path)
    one = poll("Demo", 0, home, fake_hc)
    assert _usage(one)[-1] == ("claude-sonnet-5-5", 60)
    # simulate state carried over from an older collector: no usage keys, offsets at end of transcript
    d = next(p for p in home.rglob("offsets.json")).parent
    offs = json.loads((d / "offsets.json").read_text())
    size_before = {k: v["offset"] for k, v in offs["agents"].items()}
    for v in offs["agents"].values():
        v["fold"].pop("usage", None); v["fold"].pop("usage_seeded", None)
    (d / "offsets.json").write_text(json.dumps(offs))
    two = poll("Demo", one["seq"], home, fake_hc)
    assert [e["type"] for e in two["events"] if e["agent"] == "bolt"] == ["usage"]
    assert _usage(two) == [("claude-sonnet-5-5", 60)]
    after = json.loads((d / "offsets.json").read_text())
    assert {k: v["offset"] for k, v in after["agents"].items()} == size_before
    three = poll("Demo", two["seq"], home, fake_hc)
    assert _usage(three) == []


def _types(res, agent="bolt"):
    return [e for e in res["events"] if e["agent"] == agent and e["type"] == "reset"]


def test_new_session_path_change_emits_reset_but_first_sight_does_not(tmp_path):
    home = _usage_home(tmp_path)
    one = poll("Demo", 0, home, fake_hc)
    assert _types(one) == []                      # first-ever sighting
    (home / ".claude/sessions/100.json").write_text(json.dumps({"sessionId": "S9", "cwd": "/w/proj"}))
    (home / ".claude/projects/-w-proj/S9.jsonl").write_text(json.dumps(
        {"type": "user", "timestamp": "2026-11-21T12:00:00Z", "origin": {"kind": "human"}, "message": {"content": "fresh"}}) + "\n")
    two = poll("Demo", one["seq"], home, fake_hc)
    r = _types(two)
    assert len(r) == 1 and r[0]["reason"] == "new_session" and r[0]["addr"] == "t7a" and "ts" in r[0]
    assert not [e for e in two["events"] if e["type"] == "usage" and e["agent"] == "bolt"]


def test_new_file_starting_with_clear_gives_single_clear_reset_and_no_old_usage(tmp_path):
    home = _usage_home(tmp_path)
    one = poll("Demo", 0, home, fake_hc)
    (home / ".claude/sessions/100.json").write_text(json.dumps({"sessionId": "S9", "cwd": "/w/proj"}))
    recs = [{"type": "user", "timestamp": "2026-11-21T12:00:00Z", "message": {"content": "<command-name>/clear</command-name>"}},
            {"type": "system", "subtype": "local_command", "timestamp": "2026-11-21T12:00:00Z",
             "content": "<local-command-stdout></local-command-stdout>", "commandRun": {"command": "clear"}}]
    (home / ".claude/projects/-w-proj/S9.jsonl").write_text("\n".join(json.dumps(r) for r in recs) + "\n")
    two = poll("Demo", one["seq"], home, fake_hc)
    assert [r["reason"] for r in _types(two)] == ["clear"]
    assert not [e for e in two["events"] if e["type"] == "usage" and e["agent"] == "bolt"]


def _park(home, bg_files):
    sess = home / ".claude/sessions"
    (sess / "100.json").write_text(json.dumps({"sessionId": "S1", "cwd": "/w/proj", "parkedJobId": "job1"}))
    for name, data in bg_files.items():
        (sess / name).write_text(data if isinstance(data, str) else json.dumps(data))


def _tx(home, sid):
    (home / f".claude/projects/-w-proj/{sid}.jsonl").write_text(json.dumps(
        {"type": "user", "timestamp": "2026-11-21T12:00:00Z", "origin": {"kind": "human"}, "message": {"content": "in " + sid}}) + "\n")


def test_parked_session_follows_bg_job_newest_updated(tmp_path):
    home = make_home(tmp_path)
    for sid in ("B1", "B2"):
        _tx(home, sid)
    _park(home, {
        "300.json": {"kind": "bg", "jobId": "job1", "sessionId": "B1", "cwd": "/w/proj", "updatedAt": 5},
        "301.json": {"kind": "bg", "jobId": "job1", "sessionId": "B2", "cwd": "/w/proj", "updatedAt": 9},
        "302.json": {"kind": "bg", "jobId": "other", "sessionId": "S1", "cwd": "/w/proj", "updatedAt": 99},
        "303.json": "{not json"})
    assert C._session_transcript(100, home).name == "B2.jsonl"
    assert C._session_cwd(100, home, children=lambda p: []) == "/w/proj"


def test_parked_without_resolvable_bg_keeps_current_path_only(tmp_path):
    home = make_home(tmp_path)
    cur = home / ".claude/projects/-w-proj/S1.jsonl"
    _park(home, {"300.json": {"kind": "bg", "jobId": "job1", "sessionId": "NOPE", "cwd": "/w/proj", "updatedAt": 1}})
    assert C._session_transcript(100, home) is None                    # stale original is never used
    assert C._session_transcript(100, home, keep=str(cur)) == cur       # unless it is the current path


def test_parking_emits_new_session_reset(tmp_path):
    home = make_home(tmp_path)
    one = poll("Demo", 0, home, fake_hc)
    _tx(home, "B1")
    _park(home, {"300.json": {"kind": "bg", "jobId": "job1", "sessionId": "B1", "cwd": "/w/proj", "updatedAt": 1}})
    two = poll("Demo", one["seq"], home, fake_hc)
    assert [e["reason"] for e in _types(two)] == ["new_session"]
    assert [e["text"] for e in two["events"] if e["type"] == "user_msg" and e["agent"] == "bolt"] == ["in B1"]


def test_parked_with_bg_missing_one_poll_does_not_flap(tmp_path):
    home = make_home(tmp_path)
    one = poll("Demo", 0, home, fake_hc)
    _tx(home, "B1")
    bg = {"300.json": {"kind": "bg", "jobId": "job1", "sessionId": "B1", "cwd": "/w/proj", "updatedAt": 1}}
    _park(home, bg)
    two = poll("Demo", one["seq"], home, fake_hc)
    assert [e["reason"] for e in _types(two)] == ["new_session"]
    (home / ".claude/sessions/300.json").write_text("{half")           # mid-rewrite
    three = poll("Demo", two["seq"], home, fake_hc)
    assert _types(three) == [] and [e for e in three["events"] if e["agent"] == "bolt"] == []
    assert [a for a in three["agents"] if a["name"] == "bolt"][0]["transcript"].endswith("B1.jsonl")
    (home / ".claude/sessions/300.json").write_text(json.dumps(bg["300.json"]))
    four = poll("Demo", three["seq"], home, fake_hc)
    assert _types(four) == [] and [e for e in four["events"] if e["agent"] == "bolt"] == []


def test_parked_unresolved_without_current_file_gives_no_transcript(tmp_path):
    home = make_home(tmp_path)
    _park(home, {})
    assert C._session_transcript(100, home) is None
    assert C._session_cwd(100, home, children=lambda p: []) is None
    (home / ".claude/sessions/100.json").write_text(json.dumps({"sessionId": "S1", "cwd": "/w/proj"}))
    assert C._session_transcript(100, home).name == "S1.jsonl"          # unparked: original


def test_bg_tie_is_deterministic_and_updated_at_is_numeric(tmp_path):
    home = make_home(tmp_path)
    for sid in ("B1", "B2", "B3"):
        _tx(home, sid)
    _park(home, {
        "300.json": {"kind": "bg", "jobId": "job1", "sessionId": "B1", "cwd": "/w/proj", "updatedAt": "9"},
        "301.json": {"kind": "bg", "jobId": "job1", "sessionId": "B2", "cwd": "/w/proj", "updatedAt": 9},
        "302.json": {"kind": "bg", "jobId": "job1", "sessionId": "B3", "cwd": "/w/proj", "updatedAt": "10"}})
    assert C._session_transcript(100, home).name == "B3.jsonl"
    (home / ".claude/sessions/302.json").unlink()
    assert C._session_transcript(100, home).name == "B1.jsonl"           # tie -> first by file name


def test_two_agents_sharing_a_transcript_only_first_reads_it(tmp_path):
    home = make_home(tmp_path)
    (home / ".claude/sessions/201.json").write_text(json.dumps({"sessionId": "S1", "cwd": "/w/proj"}))
    res = poll("Demo", 0, home, fake_hc)
    paths = {a["name"]: a["transcript"] for a in res["agents"]}
    assert paths["bolt"].endswith("S1.jsonl") and paths["bolt_helper1"] is None
    assert not [e for e in res["events"] if e["agent"] == "bolt_helper1"]


def _bg_home(tmp_path, with_note=False, started="2026-11-21T10:00:00Z"):
    home = make_home(tmp_path)
    out = tmp_path / "bg1.output"
    out.write_text("tick 1\ntick 2\n")
    recs = [
        {"type": "assistant", "timestamp": started, "message": {"content": [
            {"type": "tool_use", "id": "b1", "name": "Bash", "input": {"command": "sleep 30", "run_in_background": True}}]}},
        {"type": "user", "timestamp": started, "message": {"content": [{"type": "tool_result", "tool_use_id": "b1",
            "content": f"Command running in background with ID: bg1. Output is being written to: {out}. Go"}]}}]
    if with_note:
        recs.append({"type": "user", "timestamp": "2026-11-21T10:00:30Z", "origin": {"kind": "task-notification"},
                     "message": {"content": "<task-notification>\n<task-id>bg1</task-id>\n<tool-use-id>b1</tool-use-id>\n</task-notification>"}})
    (home / ".claude/projects/-w-proj/S1.jsonl").write_text("\n".join(json.dumps(r) for r in recs) + "\n")
    return home


def _running(res, name="bolt"):
    return [r for a in res["agents"] if a["name"] == name for r in a["running"]]


def test_background_job_stays_running_with_file_tail_until_notification(tmp_path):
    home = _bg_home(tmp_path, started=C._utc_now())
    one = poll("Demo", 0, home, fake_hc)
    r = _running(one)
    assert [(x["id"], x.get("bg"), x["tail"], x["source"]) for x in r] == [("b1", True, ["tick 1", "tick 2"], "file")]
    assert r[0]["kind"] == "shell"
    assert r[0]["since"] == r[0]["since"] and r[0]["label"] == "sleep 30"
    with open(home / ".claude/projects/-w-proj/S1.jsonl", "a") as f:
        f.write(json.dumps({"type": "user", "timestamp": "2026-11-21T10:00:30Z", "origin": {"kind": "task-notification"},
                            "message": {"content": [{"type": "text", "text": "<task-notification>\n<task-id>bg1</task-id>\n</task-notification>"}]}}) + "\n")
    assert _running(poll("Demo", one["seq"], home, fake_hc)) == []


def test_background_job_expires_after_six_hours(tmp_path):
    home = _bg_home(tmp_path, started="2020-01-01T00:00:00Z")
    assert _running(poll("Demo", 0, home, fake_hc)) == []
