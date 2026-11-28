import json

import agent_map_collector as C
from agent_map_collector import fold, new_fold_state, parse_picker
from conftest import fake_hc_with, make_home

RULE = "▔" * 30

REWIND = f"""some earlier output
{RULE}
  Rewind

  Restore the code and/or conversation to the point before…

    /resume 0000aaaa-1111-2222-3333-444455556666 (previous session)


    /clear
    No code changes

    please add a footer to the page and keep the old colours, also check…
    No code changes

    <hc from="t9 helper">Footer done, tests green.</hc>
    2 files changed +14 -3

  ❯ (current)



  Enter to continue · Esc to cancel
"""

NUMBERED = f"""{RULE}
  Restore options

  Choose what to restore

  ❯ 1. Restore code and conversation
    2. Restore conversation
    3. Never mind

  Enter to confirm · Esc to cancel
"""

NORMAL = """● Done.

──────────── Bolt ─
❯ finish the tidy-up
────────────
  ⏵⏵ auto mode on (shift+tab to cycle)
"""


def test_rewind_picker_shape():
    p = parse_picker(REWIND)
    assert p["title"] == "Rewind" and p["desc"].startswith("Restore the code")
    assert p["footer"] == "Enter to continue · Esc to cancel"
    assert [(i["text"], i["sub"], i["selected"]) for i in p["items"]] == [
        ("/resume 0000aaaa-1111-2222-3333-444455556666 (previous session)", "", False),
        ("/clear", "No code changes", False),
        ("please add a footer to the page and keep the old colours, also check…", "No code changes", False),
        ('<hc from="t9 helper">Footer done, tests green.</hc>', "2 files changed +14 -3", False),
        ("(current)", "", True)]


def test_numbered_menu_and_normal_screens():
    p = parse_picker(NUMBERED)
    assert p["title"] == "Restore options" and p["desc"] == "Choose what to restore"
    assert [(i["text"], i["selected"]) for i in p["items"]] == [
        ("1. Restore code and conversation", True), ("2. Restore conversation", False), ("3. Never mind", False)]
    assert parse_picker(NORMAL) is None and parse_picker("") is None
    assert parse_picker(f"{RULE}\n  Title\n    item\n  Esc to cancel\n") is None      # no ❯ marker
    assert parse_picker(f"{RULE}\n  Title\n  ❯ item\n  other footer\n") is None       # no cancel footer


def test_poll_picker_flag(tmp_path):
    home = make_home(tmp_path)
    hc = fake_hc_with(screens={"t7a": REWIND, "t7c": NORMAL})
    res = C.poll("Demo", 0, home, hc, children=lambda p: [], picker=["t7a", "t7c", "zzz"])
    assert res["picker"]["t7a"]["title"] == "Rewind" and res["picker"]["t7c"] is None and "zzz" not in res["picker"]
    assert "picker" not in C.poll("Demo", 0, home, hc, children=lambda p: [])


def rec(uid, parent, kind="assistant", ts="2026-11-21T10:00:00Z", content=None, **kw):
    c = content if content is not None else ([{"type": "text", "text": "x"}] if kind == "assistant" else "hi")
    return {"type": kind, "uuid": uid, "parentUuid": parent, "timestamp": ts, "message": {"content": c}, **kw}


def test_rewind_emitted_once_with_parent_ts():
    st = new_fold_state()
    recs = [rec("u1", None, "user", "2026-11-21T10:00:01Z"), rec("a1", "u1", ts="2026-11-21T10:00:02Z"),
            rec("u2", "a1", "user", "2026-11-21T10:00:03Z"), rec("a2", "u2", ts="2026-11-21T10:00:04Z"),
            rec("u3", "a1", "user", "2026-11-21T10:05:00Z"),      # rewound to after a1
            rec("a3", "u3", ts="2026-11-21T10:05:01Z")]
    evs = [e for e in fold(recs, st, "s", "t1", {}) if e["type"] == "rewind"]
    assert evs == [{"ts": "2026-11-21T10:05:00Z", "agent": "s", "addr": "t1", "type": "rewind",
                    "to_ts": "2026-11-21T10:00:02Z"}]
    json.dumps(st)


def test_no_rewind_in_normal_flow_or_unknown_parent_or_tool_results():
    st = new_fold_state()
    tool = rec("a2", "u1", content=[{"type": "tool_use", "id": "t", "name": "Read", "input": {}}])
    result = rec("u2", "a2", "user", content=[{"type": "tool_result", "tool_use_id": "t", "content": "ok"}])
    recs = [rec("u1", None, "user"), tool, result, rec("a3", "u2"),
            rec("u9", "unknown-parent", "user"),
            rec("r0", "u1", "user", content=[{"type": "tool_result", "tool_use_id": "q", "content": "late"}])]
    assert not [e for e in fold(recs, st, "s", "t1", {}) if e["type"] == "rewind"]


def test_uuid_map_is_bounded():
    st = new_fold_state()
    fold([rec(f"u{i}", f"u{i-1}" if i else None, "user") for i in range(2100)], st, "s", "t1", {})
    assert len(st["uuid_ts"]) == C.UUID_KEEP


SECOND = f"""{RULE}
  Rewind

  Restore to the point before you sent this message:

  │ please add a footer to the landing page
  │ (7m ago)

  The conversation goes back to before this message.
  The code will be unchanged.

  ❯ 1. Restore conversation
    2. Summarize from here
    3. Summarize up to here
    4. Never mind
"""


def test_footerless_second_menu():
    p = parse_picker(SECOND)
    assert p["title"] == "Rewind" and p["footer"] == ""
    assert p["desc"] == ("Restore to the point before you sent this message:\n\n"
                         "│ please add a footer to the landing page\n│ (7m ago)\n\n"
                         "The conversation goes back to before this message.\nThe code will be unchanged.")
    assert [(i["text"], i["selected"]) for i in p["items"]] == [
        ("1. Restore conversation", True), ("2. Summarize from here", False),
        ("3. Summarize up to here", False), ("4. Never mind", False)]


def test_footerless_needs_numbered_run_with_one_marker():
    assert parse_picker(f"{RULE}\n  T\n\n  ❯ item\n    other\n") is None
    assert parse_picker(SECOND.replace("  ❯ 1.", "    1.")) is None
    assert parse_picker(SECOND.replace("    2.", "  ❯ 2.")) is None


def test_late_progress_record_and_parallel_results_do_not_rewind():
    use = rec("a1", "u1", content=[{"type": "tool_use", "id": "t1", "name": "Read", "input": {}},
                                   {"type": "tool_use", "id": "t2", "name": "Read", "input": {}}])
    r1 = rec("r1", "a1", "user", content=[{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}])
    r2 = rec("r2", "a1", "user", content=[{"type": "tool_result", "tool_use_id": "t2", "content": "ok"}])  # parallel: parent a1
    progress = {"type": "progress", "uuid": "p1", "parentUuid": "a1", "timestamp": "2026-11-21T10:00:03Z"}
    recs = [rec("u1", None, "user"), use, r1, progress, r2, rec("a2", "r2"), rec("a3", "r1"),
            rec("u2", "a3", "user")]
    assert not [e for e in fold(recs, new_fold_state(), "s", "t1", {}) if e["type"] == "rewind"]
    st = new_fold_state()
    fold(recs[:5], st, "s", "t1", {})
    assert st["last_uuid"] == "r2" and "p1" not in st["uuid_ts"]


def test_real_rewind_still_fires_and_assistant_or_meta_never_trigger():
    base = [rec("u1", None, "user", "2026-11-21T10:00:01Z"), rec("a1", "u1", ts="2026-11-21T10:00:02Z"),
            rec("u2", "a1", "user"), rec("a2", "u2")]
    st = new_fold_state()
    fold(base, st, "s", "t1", {})
    assert not [e for e in fold([rec("a9", "u1")], st, "s", "t1", {}) if e["type"] == "rewind"]   # assistant
    meta = rec("m1", "u1", "user", isMeta=True)
    assert not [e for e in fold([meta], st, "s", "t1", {}) if e["type"] == "rewind"]
    st = new_fold_state()
    fold(base, st, "s", "t1", {})
    e = [e for e in fold([rec("u3", "a1", "user", "2026-11-21T10:09:00Z")], st, "s", "t1", {}) if e["type"] == "rewind"]
    assert [x["to_ts"] for x in e] == ["2026-11-21T10:00:02Z"]


def test_light_picker_reads_once_and_touches_no_state(tmp_path, capsys):
    calls = []
    inner = fake_hc_with(screens={"t7a": SECOND, "t7c": NORMAL})

    def hc(args):
        calls.append(args)
        return inner(args)
    res = C.light_picker("Demo", "t7a", hc)
    assert res["version"] == C.VERSION and res["picker"]["t7a"]["title"] == "Rewind"
    assert calls == [["ls", "--json"], ["read", "t7a", "--lines", "60"]]
    assert C.light_picker("Demo", "t7c", hc)["picker"] == {"t7c": None}


def test_light_picker_unknown_addr_never_reads_and_failures_are_null():
    calls = []
    inner = fake_hc_with(screens={"zzz": SECOND})

    def hc(args):
        calls.append(args)
        return inner(args)
    assert C.light_picker("Demo", "zzz", hc)["picker"] == {"zzz": None}
    assert all(c[0] != "read" for c in calls)
    assert C.light_picker("Demo", "t7a", lambda a: 1 / 0)["picker"] == {"t7a": None}


def test_picker_subcommand_argv(monkeypatch, capsys):
    monkeypatch.setattr(C, "_hc_cli", fake_hc_with(screens={"t7a": SECOND}))
    C.main(["picker", "--space", "Demo", "t7a"])
    out = json.loads(capsys.readouterr().out)
    assert set(out) == {"version", "picker"} and out["picker"]["t7a"]["footer"] == ""
