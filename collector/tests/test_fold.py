import json, pathlib
from agent_map_collector import fold, new_fold_state, is_person_message
FX = pathlib.Path(__file__).parent.parent / "fixtures"
ROSTER = {"bolt": "bolt", "t7a": "bolt", "bolt_helper1": "bolt_helper1", "t7c": "bolt_helper1"}
def load(n): return [json.loads(l) for l in (FX / n).read_text().splitlines()]
def types(evs): return [(e["type"], e.get("to") or e.get("kind") or "") for e in evs]

def test_bolt_sequence():
    evs = fold(load("bolt.jsonl"), new_fold_state(), "bolt", "t7a", ROSTER)
    assert types(evs) == [("user_msg", ""), ("say", ""), ("a2a", "bolt_helper1"), ("reply", ""),
                          ("action", "files"), ("action", "files"), ("reply", "")]
    assert evs[6]["text"] == "Noted" and evs[6]["re"] == "bolt_helper1" and "re" not in evs[3]
    assert evs[0]["text"] == "Split the task"
    assert evs[1]["text"] == "On it"
    assert evs[2]["text"] == "do A" and evs[2]["to_known"] is True
    assert evs[3]["text"] == "Plan sent."
    assert evs[4]["status"] == "run" and evs[5]["status"] == "ok" and evs[4]["id"] == evs[5]["id"] == "u2"
    assert evs[5]["ms"] == 2000
    assert not any(e["type"] in ("note_in",) for e in evs)
    assert sum(e["type"] == "reply" for e in evs) == 2   # the person's turn, then the answer to the helper's note
    assert all(e["agent"] == "bolt" and e["addr"] == "t7a" and "ts" in e for e in evs)

def test_note_from_outside_roster_is_shown():
    evs = fold(load("bolt.jsonl"), new_fold_state(), "bolt", "t7a", {"bolt": "bolt"})
    n = [e for e in evs if e["type"] == "note_in"]
    assert len(n) == 1 and n[0]["from"] == "t7c bolt_helper1" and n[0]["text"] == "A done"
    a = [e for e in evs if e["type"] == "a2a"][0]
    assert a["to"] == "bolt_helper1" and a["to_known"] is False

def test_helper_actions_and_output_caps():
    st = new_fold_state()
    evs = fold(load("helper.jsonl"), st, "bolt_helper1", "t7c", ROSTER)
    done = [e for e in evs if e["type"] == "action" and e["status"] != "run"]
    assert [e["status"] for e in done] == ["ok", "err"]
    assert done[0]["lines"] == 60 and done[0]["out_tail"].splitlines()[0] == "line 21" and len(done[0]["out_tail"].splitlines()) == 40
    assert list(st["open"]) == ["s3"]
    json.dumps(st)

def test_resumes_across_calls():
    recs, st = load("helper.jsonl"), new_fold_state()
    a = fold(recs[:3], st, "s", "t7c", ROSTER); b = fold(recs[3:], st, "s", "t7c", ROSTER)
    assert a + b == fold(recs, new_fold_state(), "s", "t7c", ROSTER)

def test_huge_output_is_capped():
    big = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "toolUseResult": {"stdout": "x" * 5_000_000, "stderr": ""},
           "message": {"content": [{"type": "tool_result", "tool_use_id": "b1", "content": "x"}]}}
    use = {"type": "assistant", "timestamp": "2026-11-21T09:59:00Z", "message": {"content": [{"type": "tool_use", "id": "b1", "name": "Bash", "input": {"command": "big"}}]}}
    evs = fold([use, big], new_fold_state(), "s", "t1", {})
    assert len(evs[-1]["out_tail"].encode()) <= 8192 and "ms" in evs[-1]

def test_person_message_rules():
    ok = {"type": "user", "origin": {"kind": "human"}, "message": {"content": "hi"}}
    assert is_person_message(ok)
    assert is_person_message({"type": "user", "message": {"content": "hi"}})
    assert is_person_message({**ok, "message": {"content": '<hc from="devbox/t7d">hi</hc>'}})
    for bad in ({**ok, "isMeta": True}, {**ok, "isSidechain": True}, {**ok, "origin": {"kind": "peer"}},
                {**ok, "message": {"content": "<hc from=\"t1 a\">x</hc>"}},
                {**ok, "message": {"content": "<task-notification>x"}},
                {**ok, "message": {"content": [{"type": "tool_result"}]}}):
        assert not is_person_message(bad)

def test_map_sent_message_is_user_msg():
    rec = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "origin": {"kind": "human"},
           "message": {"content": '<hc from="devbox/t7d">hi</hc>'}}
    stop = {"type": "assistant", "timestamp": "2026-11-21T10:00:01Z",
            "message": {"content": [{"type": "text", "text": "hello"}], "stop_reason": "end_turn"}}
    evs = fold([rec, stop], new_fold_state(), "w", "t1", {})
    assert [(e["type"], e["text"]) for e in evs] == [("user_msg", "hi"), ("reply", "hello")]

def test_target_with_machine_prefix_and_unknown():
    use = {"type": "assistant", "timestamp": "2026-11-21T10:00:00Z", "message": {"content": [
        {"type": "tool_use", "id": "x", "name": "Bash", "input": {"command": 'hc send devbox/t7c "hey"'}}]}}
    e = fold([use], new_fold_state(), "b", "t7a", ROSTER)[0]
    assert e["to"] == "bolt_helper1" and e["to_known"] is True

def test_event_text_is_capped():
    big = "x" * (40 * 1024)
    rec = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "origin": {"kind": "human"}, "message": {"content": big}}
    stop = {"type": "assistant", "timestamp": "2026-11-21T10:00:01Z",
            "message": {"content": [{"type": "text", "text": big}], "stop_reason": "end_turn"}}
    evs = fold([rec, stop], new_fold_state(), "w", "t1", {})
    assert [e["type"] for e in evs] == ["user_msg", "reply"]
    for e in evs:
        assert len(e["text"].encode()) < 33 * 1024 and e["text"].endswith("…(truncated)")


# ---- empty reply, usage, full
def _u(text, ts="2026-11-21T10:00:00Z"):
    return {"type": "user", "timestamp": ts, "origin": {"kind": "human"}, "message": {"content": text}}

def _a(blocks, stop=None, ts="2026-11-21T10:00:01Z", **msg):
    return {"type": "assistant", "timestamp": ts, "message": {"content": blocks, "stop_reason": stop, **msg}}

def _replies(evs): return [e["text"] for e in evs if e["type"] == "reply"]

def test_thinking_end_turn_then_text_end_turn_one_reply():
    recs = [_u("q"), _a([{"type": "thinking", "thinking": "hm"}], "end_turn"),
            _a([{"type": "text", "text": "Yes, two items"}], "end_turn")]
    assert _replies(fold(recs, new_fold_state(), "s", "t1", {})) == ["Yes, two items"]

def test_text_then_thinking_end_turn_one_reply():
    recs = [_u("q"), _a([{"type": "text", "text": "Answer"}]),
            _a([{"type": "thinking", "thinking": "hm"}], "end_turn")]
    assert _replies(fold(recs, new_fold_state(), "s", "t1", {})) == ["Answer"]

def test_new_person_message_after_textless_turn_is_clean():
    recs = [_u("q"), _a([{"type": "thinking", "thinking": "hm"}], "end_turn"), _u("q2"),
            _a([{"type": "text", "text": "ok"}], "end_turn")]
    evs = fold(recs, new_fold_state(), "s", "t1", {})
    assert _replies(evs) == ["ok"] and [e["type"] for e in evs] == ["user_msg", "user_msg", "reply"]

def test_usage_dedup_and_change():
    use = {"input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 30}
    recs = [_a([{"type": "text", "text": "a"}], model="claude-opus-5-5", usage=use),
            _a([{"type": "text", "text": "b"}], model="claude-opus-5-5", usage=use),
            _a([{"type": "text", "text": "c"}], model="<synthetic>", usage={"input_tokens": 1}),
            _a([{"type": "text", "text": "d"}], model="claude-opus-5-5"),
            _a([{"type": "text", "text": "e"}], model="claude-opus-5-5", usage={**use, "input_tokens": 11})]
    st = new_fold_state()
    evs = [e for e in fold(recs, st, "s", "t1", {}) if e["type"] == "usage"]
    assert [(e["model"], e["ctx"]) for e in evs] == [("claude-opus-5-5", 60), ("claude-opus-5-5", 61)]
    assert evs[0]["agent"] == "s" and evs[0]["addr"] == "t1" and "ts" in evs[0]
    json.dumps(st)

def test_full_on_actions():
    long = "echo " + "x" * 5000
    recs = [_a([{"type": "tool_use", "id": "b1", "name": "Bash", "input": {"command": "ls\nls -la"}},
                {"type": "tool_use", "id": "b2", "name": "Bash", "input": {"command": "ls"}},
                {"type": "tool_use", "id": "b3", "name": "Bash", "input": {"command": long}}])]
    evs = fold(recs, new_fold_state(), "s", "t1", {})
    assert evs[0]["full"] == "ls\nls -la" and evs[0]["label"] == "ls ls -la"
    assert "full" not in evs[1]
    assert len(evs[2]["full"]) == 4001 and evs[2]["full"].endswith("…")


# ---- fixes
def test_same_id_thinking_then_text_one_reply():
    recs = [_u("q"), _a([{"type": "thinking", "thinking": "hm"}], "end_turn", id="m1"),
            _a([{"type": "text", "text": "Yes"}], "end_turn", id="m1")]
    assert _replies(fold(recs, new_fold_state(), "s", "t1", {})) == ["Yes"]

def test_textless_turn_then_notification_then_new_message_replies_once():
    note = {"type": "user", "timestamp": "2026-11-21T10:00:02Z", "origin": {"kind": "task-notification"},
            "message": {"content": "<task-notification>done</task-notification>"}}
    recs = [_u("q"), _a([{"type": "thinking", "thinking": "hm"}], "end_turn", id="m1"), note,
            _a([{"type": "text", "text": "self started"}], "end_turn", id="m2")]
    replies = _replies(fold(recs, new_fold_state(), "s", "t1", {}))  # the text-less turn says nothing,
    assert len(replies) == 1 and "self started" in str(replies)        # the notification's own turn does

def test_textless_turn_then_different_message_id_closes_turn():
    recs = [_u("q"), _a([{"type": "thinking", "thinking": "hm"}], "end_turn", id="m1"),
            _a([{"type": "text", "text": "later"}], "end_turn", id="m2")]
    assert _replies(fold(recs, new_fold_state(), "s", "t1", {})) == []

def test_interim_text_before_tool_is_not_the_reply():
    recs = [_u("q"), _a([{"type": "text", "text": "Let me check"},
                         {"type": "tool_use", "id": "b1", "name": "Read", "input": {"file_path": "/x"}}]),
            _a([{"type": "thinking", "thinking": "hm"}], "end_turn", id="m2")]
    assert _replies(fold(recs, new_fold_state(), "s", "t1", {})) == []

def test_final_text_after_tools_is_the_reply():
    recs = [_u("q"), _a([{"type": "text", "text": "Let me check"},
                         {"type": "tool_use", "id": "b1", "name": "Read", "input": {"file_path": "/x"}}]),
            _a([{"type": "text", "text": "Done"}], "end_turn", id="m2")]
    assert _replies(fold(recs, new_fold_state(), "s", "t1", {})) == ["Done"]

def test_usage_ctx_zero_skipped():
    recs = [_a([{"type": "text", "text": "a"}], model="m", usage={"input_tokens": 0})]
    assert not [e for e in fold(recs, new_fold_state(), "s", "t1", {}) if e["type"] == "usage"]

def test_finished_action_carries_full():
    use = _a([{"type": "tool_use", "id": "b1", "name": "Bash", "input": {"command": "ls\nls -la"}}])
    res = {"type": "user", "timestamp": "2026-11-21T10:00:05Z",
           "message": {"content": [{"type": "tool_result", "tool_use_id": "b1", "content": "ok"}]}}
    evs = fold([use, res], new_fold_state(), "s", "t1", {})
    assert evs[-1]["status"] == "ok" and evs[-1]["full"] == "ls\nls -la"

def test_usage_dedup_survives_json_roundtrip():
    u = {"input_tokens": 5}
    r = _a([{"type": "text", "text": "a"}], model="m", usage=u)
    st = new_fold_state()
    assert len(fold([r], st, "s", "t1", {})) == 1
    st = json.loads(json.dumps(st))
    assert not [e for e in fold([r], st, "s", "t1", {}) if e["type"] == "usage"]
    r2 = _a([{"type": "text", "text": "a"}], model="m", usage={"input_tokens": 6})
    assert [e["ctx"] for e in fold([r2], st, "s", "t1", {}) if e["type"] == "usage"] == [6]


# ---- mcp tools
from agent_map_collector import classify, full_text

def test_mcp_classification():
    assert classify("mcp__acme__list_items", {}) == ("mcp", "acme list_items")
    assert classify("mcp__my_srv__do__thing", {}) == ("mcp", "my_srv do__thing")
    for bad in ("mcp__acme", "mcp__", "mcp____x", "mcp__acme__", "mcp_acme_x", "Foo"):
        assert classify(bad, {}) == ("other", bad)

def test_full_for_mcp_and_other_carries_pretty_json():
    inp = {"q": "héllo", "n": 2}
    assert full_text("mcp__acme__list_items", inp) == "acme list_items\n" + '{\n  "q": "héllo",\n  "n": 2\n}'
    assert full_text("Custom", inp).startswith("Custom\n{\n")
    assert full_text("mcp__acme__list_items", {}) == "acme list_items"
    assert full_text("mcp__acme__list_items", None) == "acme list_items"
    assert len(full_text("mcp__acme__x", {"a": "y" * 9000})) == 4001

def test_mcp_action_event_has_full_only_with_input():
    recs = [_a([{"type": "tool_use", "id": "m1", "name": "mcp__acme__list_items", "input": {"a": 1}},
                {"type": "tool_use", "id": "m2", "name": "mcp__acme__ping", "input": {}}])]
    evs = fold(recs, new_fold_state(), "s", "t1", {})
    assert evs[0]["kind"] == "mcp" and evs[0]["label"] == "acme list_items" and evs[0]["full"].endswith('{\n  "a": 1\n}')
    assert evs[1]["kind"] == "mcp" and "full" not in evs[1]


# ---- desc
def test_desc_on_run_and_finished_events():
    res = {"type": "user", "timestamp": "2026-11-21T10:00:05Z",
           "message": {"content": [{"type": "tool_result", "tool_use_id": "d1", "content": "ok"}]}}
    recs = [_a([{"type": "tool_use", "id": "d1", "name": "Bash",
                 "input": {"command": "ls", "description": "Listing  the\nfiles"}},
                {"type": "tool_use", "id": "d2", "name": "Bash", "input": {"command": "pwd", "description": ""}},
                {"type": "tool_use", "id": "d3", "name": "Agent", "input": {"description": "Do work"}},
                {"type": "tool_use", "id": "d4", "name": "mcp__acme__x", "input": {"description": "y" * 300}}]), res]
    evs = fold(recs, new_fold_state(), "s", "t1", {})
    run = {e["id"]: e for e in evs if e["status"] == "run"}
    assert run["d1"]["desc"] == "Listing the files"
    assert "desc" not in run["d2"] and "desc" not in run["d3"] and run["d3"]["label"] == "Agent Do work"
    assert len(run["d4"]["desc"]) == 200
    done = [e for e in evs if e["status"] == "ok"][0]
    assert done["id"] == "d1" and done["desc"] == "Listing the files"


# ---- local commands
def _local(text, ts="2026-11-21T10:00:00Z"):
    return {"type": "user", "timestamp": ts, "message": {"role": "user", "content": f"<local-command-stdout>{text}</local-command-stdout>"}}

def test_local_command_stdout_is_a_reply_and_command_record_is_not_a_message():
    cmd = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "message": {"role": "user",
           "content": "<command-name>/model</command-name>\n  <command-message>model</command-message>\n  <command-args>x</command-args>"}}
    sysrec = {"type": "system", "subtype": "local_command", "timestamp": "2026-11-21T10:00:02Z",
              "content": "<local-command-stdout>Window for `Zed` set to 250k</local-command-stdout>"}
    evs = fold([cmd, _local("   "), sysrec], new_fold_state(), "s", "t1", {})
    assert [(e["type"], e.get("text")) for e in evs] == [("reply", "Window for `Zed` set to 250k")]

def test_model_switch_emits_usage_with_last_ctx():
    st = new_fold_state()
    use = {"input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 30}
    a = _a([{"type": "text", "text": "hi"}], model="claude-fable-5-2", usage=use)
    evs = fold([a, _local("Set model to `Opus 5.5` and saved")], st, "s", "t1", {})
    assert [(e["model"], e["ctx"]) for e in evs if e["type"] == "usage"] == [("claude-fable-5-2", 60), ("claude-opus-5-5", 60)]
    assert [e["text"] for e in evs if e["type"] == "reply"] == ["Set model to `Opus 5.5` and saved"]
    assert st["usage"] == ["claude-opus-5-5", 60]
    again = fold([_local("Set model to `Opus 5.5` and saved", "2026-11-21T11:00:00Z")], json.loads(json.dumps(st)), "s", "t1", {})
    assert [e["type"] for e in again] == ["reply"]

def test_model_switch_without_known_ctx_emits_no_usage():
    evs = fold([_local("Set model to `Haiku 5.5 (fast)`")], new_fold_state(), "s", "t1", {})
    assert [e["type"] for e in evs] == ["reply"]

def test_model_id_odd_names_skip():
    st = {**new_fold_state(), "usage": ["claude-fable-5-2", 5]}
    evs = fold([_local("Set model to `Default`"), _local("Set model to `Haiku 5.5 (fast)`", "2026-11-21T11:00:00Z")], st, "s", "t1", {})
    assert [(e["model"], e["ctx"]) for e in evs if e["type"] == "usage"] == [("claude-haiku-5-5", 5)]

def test_duplicate_stdout_records_within_two_seconds_reply_once():
    sysrec = {"type": "system", "subtype": "local_command", "timestamp": "2026-11-21T10:00:01Z",
              "content": "<local-command-stdout>Set model to `Opus 5.5`</local-command-stdout>"}
    st = {**new_fold_state(), "usage": ["claude-fable-5-2", 5]}
    evs = fold([_local("Set model to `Opus 5.5`"), sysrec], st, "s", "t1", {})
    assert [e["type"] for e in evs] == ["reply", "usage"]
    json.dumps(st)
    later = {**sysrec, "timestamp": "2026-11-21T10:05:00Z"}
    assert [e["type"] for e in fold([later], st, "s", "t1", {})] == ["reply"]

def test_quoted_stdout_tag_is_not_a_local_reply():
    quoted = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "origin": {"kind": "human"},
              "message": {"content": "see <local-command-stdout>x</local-command-stdout> above"}}
    evs = fold([quoted], new_fold_state(), "s", "t1", {})
    assert [e["type"] for e in evs] == ["user_msg"]

def test_meta_stdout_ignored_and_stdout_closes_textless_turn():
    meta = {**_local("hidden"), "isMeta": True}
    assert fold([meta], new_fold_state(), "s", "t1", {}) == []
    recs = [_u("q"), _a([{"type": "thinking", "thinking": "hm"}], "end_turn", id="m1"), _local("done"),
            _a([{"type": "text", "text": "self started"}], "end_turn", id="m2")]
    assert _replies(fold(recs, new_fold_state(), "s", "t1", {})) == ["done"]


def test_unparsable_timestamps_are_not_duplicates():
    a = {**_local("same"), "timestamp": "garbage"}
    b = {**_local("same"), "timestamp": "also garbage"}
    assert [e["type"] for e in fold([a, b], new_fold_state(), "s", "t1", {})] == ["reply", "reply"]


# ---- reset
def _clear_user(ts="2026-11-21T10:00:00Z"):
    return {"type": "user", "timestamp": ts, "message": {"role": "user",
            "content": "<command-name>/clear</command-name>\n  <command-message>clear</command-message>\n  <command-args></command-args>"}}

def _clear_sys(ts="2026-11-21T10:00:00Z"):
    return {"type": "system", "subtype": "local_command", "timestamp": ts, "content": "<local-command-stdout></local-command-stdout>",
            "commandRun": {"command": "clear", "args": ""}}

def test_clear_pair_yields_one_reset_and_state_cleared():
    st = {**new_fold_state(), "usage": ["claude-opus-5-5", 9], "last_text": "old", "turn_by": "person"}
    evs = fold([_clear_user(), _clear_sys("2026-11-21T10:00:01Z")], st, "s", "t1", {})
    assert [(e["type"], e["reason"]) for e in evs] == [("reset", "clear")]
    assert st["usage"] is None and st["usage_seeded"] and st["last_text"] == "" and st["turn_by"] is None
    json.dumps(st)
    assert [e["type"] for e in fold([_clear_sys("2026-11-21T11:00:00Z")], st, "s", "t1", {})] == ["reset"]

def test_compact_does_not_reset():
    compact = {"type": "system", "subtype": "local_command", "timestamp": "2026-11-21T10:00:00Z",
               "content": "<local-command-stdout>Compacted</local-command-stdout>", "commandRun": {"command": "compact"}}
    cu = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "message": {"content": "<command-name>/compact</command-name>"}}
    evs = fold([cu, compact], new_fold_state(), "s", "t1", {})
    assert [e["type"] for e in evs] == ["reply"]


# ---- background jobs
def _res(tid, text, ts="2026-11-21T10:00:05Z"):
    return {"type": "user", "timestamp": ts, "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": text}]}}

def _note(body, ts="2026-11-21T10:00:40Z", as_blocks=False):
    c = [{"type": "text", "text": body}] if as_blocks else body
    return {"type": "user", "timestamp": ts, "origin": {"kind": "task-notification"}, "message": {"content": c}}

def _bgnote(task="bg1", tu="b1", status="completed"):
    return (f"<task-notification>\n<task-id>{task}</task-id>\n<tool-use-id>{tu}</tool-use-id>\n"
            f"<output-file>/tmp/x/{task}.output</output-file>\n<status>{status}</status>\n"
            "<summary>Background command \"sleep\" completed (exit code 0)</summary>\n</task-notification>")

BG_TEXT = ("Command running in background with ID: bg1. Output is being written to: /tmp/x/tasks/bg1.output. "
           "You will be notified")

def _bash(tid="b1"):
    return _a([{"type": "tool_use", "id": tid, "name": "Bash", "input": {"command": "sleep 30", "run_in_background": True}}])

def test_background_bash_stays_in_bg_open_until_notification_by_tool_use_id():
    st = new_fold_state()
    evs = fold([_bash(), _res("b1", BG_TEXT)], st, "s", "t1", {})
    assert [e["status"] for e in evs if e["type"] == "action"] == ["run", "ok"] and st["open"] == {}
    e = st["bg_open"]["b1"]
    assert (e["id"], e["kind"], e["label"], e["task_id"], e["out"]) == ("b1", "shell", "sleep 30", "bg1", "/tmp/x/tasks/bg1.output")
    assert e["ts"] == "2026-11-21T10:00:01Z"
    json.dumps(st)
    end = fold([_note(_bgnote())], st, "s", "t1", {})
    assert end == [{"ts": "2026-11-21T10:00:40Z", "agent": "s", "addr": "t1", "type": "action_end",
                    "id": "b1", "status": "ok", "ms": 39000}] and st["bg_open"] == {}

def test_notification_closes_by_task_id_and_blocks_form():
    st = new_fold_state()
    fold([_bash(), _res("b1", BG_TEXT)], st, "s", "t1", {})
    fold([_note(_bgnote(task="other", tu="zzz"))], st, "s", "t1", {})
    assert "b1" in st["bg_open"]
    fold([_note(_bgnote(task="bg1", tu="zzz", status="killed"), as_blocks=True)], st, "s", "t1", {})
    assert st["bg_open"] == {}

def test_async_agent_launch_and_generic_running_in_background():
    st = new_fold_state()
    agent = _a([{"type": "tool_use", "id": "a1", "name": "Agent", "input": {"description": "Dig"}},
                {"type": "tool_use", "id": "m1", "name": "mcp__acme__go", "input": {}}])
    fold([agent, _res("a1", "Async agent launched successfully.\nagentId: ag77 (internal)\noutput_file: /tmp/x/ag77.output"),
          _res("m1", "Tool running in background with ID: job9.")], st, "s", "t1", {})
    assert st["bg_open"]["a1"]["task_id"] == "ag77" and st["bg_open"]["a1"]["out"] == "/tmp/x/ag77.output"
    assert st["bg_open"]["m1"]["task_id"] == "job9" and st["bg_open"]["m1"]["out"] is None

def test_clear_resets_bg_open_and_plain_results_do_not_open():
    st = new_fold_state()
    fold([_bash(), _res("b1", BG_TEXT)], st, "s", "t1", {})
    fold([_clear_user("2026-11-21T11:00:00Z")], st, "s", "t1", {})
    assert st["bg_open"] == {}
    fold([_bash("b2"), _res("b2", "done")], st, "s", "t1", {})
    assert st["bg_open"] == {}


def test_quoted_phrase_in_read_result_or_midtext_opens_nothing():
    st = new_fold_state()
    read = _a([{"type": "tool_use", "id": "r1", "name": "Read", "input": {"file_path": "/x.py"}},
               {"type": "tool_use", "id": "b9", "name": "Bash", "input": {"command": "cat x"}}])
    fold([read, _res("r1", BG_TEXT), _res("b9", "grep hit: " + BG_TEXT)], st, "s", "t1", {})
    assert not st.get("bg_open")
    fold([_a([{"type": "tool_use", "id": "b8", "name": "Bash", "input": {"command": "x"}}]), _res("b8", "\n  " + BG_TEXT)], st, "s", "t1", {})
    assert "b8" in st["bg_open"]

def test_action_end_status_err_for_failed_or_nonzero_exit():
    for body in (_bgnote(status="failed"), _bgnote(status="killed"),
                 _bgnote().replace("exit code 0", "exit code 2")):
        st = new_fold_state()
        fold([_bash(), _res("b1", BG_TEXT)], st, "s", "t1", {})
        assert fold([_note(body)], st, "s", "t1", {})[0]["status"] == "err"
    st = new_fold_state()
    assert fold([_note(_bgnote())], st, "s", "t1", {}) == []   # nothing open: nothing emitted


# ---- replies to agent notes
def _hcnote(sender, body, ts="2026-11-21T10:00:00Z"):
    return {"type": "user", "timestamp": ts, "origin": {"kind": "human"},
            "message": {"content": f'<hc from="{sender}">{body}</hc>'}}

def test_note_turn_reply_carries_re_roster_name():
    recs = [_hcnote("t7c bolt_helper1", "A done"), _a([{"type": "text", "text": "Noted, thanks."}], "end_turn")]
    evs = fold(recs, new_fold_state(), "bolt", "t7a", ROSTER)
    r = [e for e in evs if e["type"] == "reply"]
    assert len(r) == 1 and r[0]["text"] == "Noted, thanks." and r[0]["re"] == "bolt_helper1"

def test_unknown_sender_uses_raw_string_and_last_note_wins_one_reply():
    st = new_fold_state()
    recs = [_hcnote("t7c bolt_helper1", "1"), _hcnote("zz other", "2"), _hcnote("t7c bolt_helper1", "3"),
            _a([{"type": "text", "text": "All three read."}], "end_turn")]
    r = [e for e in fold(recs, st, "bolt", "t7a", ROSTER) if e["type"] == "reply"]
    assert len(r) == 1 and r[0]["re"] == "bolt_helper1"
    r = [e for e in fold([_hcnote("zz other", "x"), _a([{"type": "text", "text": "ok"}], "end_turn")],
                         new_fold_state(), "bolt", "t7a", ROSTER) if e["type"] == "reply"]
    assert r[0]["re"] == "zz other"

def test_person_turn_has_no_re_and_note_during_person_turn_makes_it_a_note_turn():
    r = [e for e in fold([_u("q"), _a([{"type": "text", "text": "A"}], "end_turn")], new_fold_state(), "s", "t1", ROSTER)
         if e["type"] == "reply"]
    assert len(r) == 1 and "re" not in r[0]
    r = [e for e in fold([_u("q"), _hcnote("t7c bolt_helper1", "n"), _a([{"type": "text", "text": "B"}], "end_turn")],
                         new_fold_state(), "s", "t1", ROSTER) if e["type"] == "reply"]
    assert r[0]["re"] == "bolt_helper1"

def test_textless_note_turn_no_reply_and_clear_resets_turn_re():
    st = new_fold_state()
    evs = fold([_hcnote("t7c bolt_helper1", "n"), _a([{"type": "thinking", "thinking": "hm"}], "end_turn", id="m1"),
                _u("next")], st, "s", "t1", ROSTER)
    assert not [e for e in evs if e["type"] == "reply"]
    st = new_fold_state()
    fold([_hcnote("t7c bolt_helper1", "n")], st, "s", "t1", ROSTER)
    assert st["turn_re"] == "bolt_helper1"
    fold([_clear_user()], st, "s", "t1", ROSTER)
    assert st["turn_by"] is None and st["turn_re"] is None
    json.dumps(st)

def test_pasted_content_wrapped_map_message_is_user_msg():
    body = '\n\n<pasted_content id="ab12">\n<hc from="devbox/t7d">do the change\nline 2</hc>\n</pasted_content id="ab12">\n'
    rec = {"type": "user", "timestamp": "2026-11-21T10:34:36Z", "origin": {"kind": "human"},
           "message": {"content": body}}
    stop = {"type": "assistant", "timestamp": "2026-11-21T10:36:29Z",
            "message": {"content": [{"type": "text", "text": "I made the change."}], "stop_reason": "end_turn"}}
    evs = fold([rec, stop], new_fold_state(), "w", "t1", {})
    assert [(e["type"], e["text"]) for e in evs] == [("user_msg", "do the change\nline 2"), ("reply", "I made the change.")]
    assert is_person_message(rec)

def _stop(ts, text):
    return {"type": "assistant", "timestamp": ts,
            "message": {"content": [{"type": "text", "text": text}], "stop_reason": "end_turn"}}

def test_peer_message_is_note_in_and_its_answer_a_reply():
    rec = {"type": "user", "isMeta": True, "timestamp": "2026-11-21T10:42:34Z",
           "origin": {"kind": "peer", "name": "Wasp", "body": "New bug report, asap"},
           "message": {"content": "Another Claude session sent a message:\n<cross-session-message ...>"}}
    evs = fold([rec, _stop("2026-11-21T10:42:50Z", "Sent to the helper.")], new_fold_state(), "bolt", "t7a",
               {"bolt": "bolt", "wasp": "wasp", "t4x": "wasp"})
    # the wasp is on the map: its own a2a row shows the message, so no note_in here
    assert [(e["type"], e["text"], e.get("re")) for e in evs] == [("reply", "Sent to the helper.", "wasp")]

def test_peer_message_from_off_map_session_is_note_in():
    rec = {"type": "user", "isMeta": True, "timestamp": "2026-11-21T10:42:34Z",
           "origin": {"kind": "peer", "name": "admin", "body": "hello"}, "message": {"content": "x"}}
    evs = fold([rec, _stop("2026-11-21T10:42:50Z", "ok")], new_fold_state(), "bolt", "t7a", {"bolt": "bolt"})
    assert [(e["type"], e.get("from"), e["text"], e.get("re")) for e in evs] == [
        ("note_in", "admin", "hello", None), ("reply", None, "ok", "admin")]

def test_sendmessage_tool_is_a2a():
    rec = {"type": "assistant", "timestamp": "2026-11-21T10:40:00Z", "message": {"content": [
        {"type": "tool_use", "id": "s1", "name": "SendMessage", "input": {"to": "Bolt", "summary": "s", "message": "fix it"}}]}}
    res = {"type": "user", "timestamp": "2026-11-21T10:40:01Z", "message": {"content": [
        {"type": "tool_result", "tool_use_id": "s1", "content": "sent"}]}}
    evs = fold([rec, res], new_fold_state(), "wasp", "t4x", {"bolt": "bolt", "wasp": "wasp"})
    assert [(e["type"], e["to"], e["to_known"], e["text"]) for e in evs] == [("a2a", "bolt", True, "fix it")]

def test_task_notification_turn_answer_is_a_reply():
    rec = {"type": "user", "timestamp": "2026-11-21T10:42:50Z",
           "origin": {"kind": "task-notification", "producer": "session-task"},
           "message": {"content": "<task-notification>\n<task-id>b</task-id>"}}
    evs = fold([rec, _stop("2026-11-21T10:42:57Z", "I sent the fix to bolt_helper1.")], new_fold_state(), "bolt", "t7a", {})
    assert [(e["type"], e["text"]) for e in evs] == [("reply", "I sent the fix to bolt_helper1.")]


def test_socket_names_map_messaging_sockets_to_roster_names(tmp_path):
    import json as _j
    from agent_map_collector import _socket_names
    s = tmp_path / ".claude" / "sessions"
    s.mkdir(parents=True)
    (s / "11.json").write_text(_j.dumps({"name": "Wasp", "messagingSocketPath": "/run/user/1000/cc-socks/11.sock"}))
    (s / "12.json").write_text(_j.dumps({"name": "Stranger", "messagingSocketPath": "/run/x/12.sock"}))
    (s / "13.json").write_text("not json")
    names = {"wasp": "wasp", "t1": "wasp"}
    _socket_names(tmp_path, names)
    assert names["11.sock"] == "wasp"
    assert "12.sock" not in names


def test_sendmessage_to_a_socket_resolves_to_the_agent():
    recs = [{"type": "assistant", "timestamp": "2026-01-01T00:00:01Z", "message": {"content": [
        {"type": "tool_use", "id": "x", "name": "SendMessage", "input": {"to": "uds:/run/user/1000/cc-socks/11.sock", "message": "hi"}}]}}]
    evs = fold(recs, new_fold_state(), "bolt", "t2", {"bolt": "bolt", "11.sock": "wasp"})
    a = [e for e in evs if e["type"] == "a2a"]
    assert a and a[0]["to"] == "wasp" and a[0]["to_known"] is True


def test_compaction_summary_is_not_a_person_message():
    recs = [{"type": "user", "isCompactSummary": True, "isVisibleInTranscriptOnly": True, "uuid": "u1",
             "timestamp": "2026-01-01T00:00:01Z",
             "message": {"role": "user", "content": "This session is being continued from a previous conversation..."}}]
    evs = fold(recs, new_fold_state(), "s1", "t1", {})
    assert [e for e in evs if e["type"] in ("user_msg", "note_in", "reply")] == []


# ---- mid-turn text ("say")
def _says(evs): return [e for e in evs if e["type"] == "say"]

def test_text_before_a_tool_is_a_say():
    recs = [_u("q"), _a([{"type": "text", "text": "Let me check the config"}], id="m1"),
            _a([{"type": "tool_use", "id": "b1", "name": "Read", "input": {"file_path": "/x"}}], id="m1"),
            _a([{"type": "text", "text": "Done"}], "end_turn", id="m2")]
    evs = fold(recs, new_fold_state(), "s", "t1", {})
    assert [e["type"] for e in evs if e["type"] != "usage"] == ["user_msg", "say", "action", "reply"]
    assert _says(evs)[0]["text"] == "Let me check the config" and "re" not in _says(evs)[0]
    assert _replies(evs) == ["Done"]

def test_say_before_an_a2a_send_and_in_a_note_turn_carries_re():
    note = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "origin": {"kind": "peer", "name": "boss", "body": "go"},
            "message": {"content": "go"}}
    recs = [note, _a([{"type": "text", "text": "On it"},
                      {"type": "tool_use", "id": "b1", "name": "SendMessage", "input": {"to": "boss", "message": "ack"}}])]
    evs = fold(recs, new_fold_state(), "w", "t2", {"boss": "boss"})
    assert [e["type"] for e in evs] == ["say", "a2a"] and _says(evs)[0]["re"] == "boss"

def test_no_say_for_blank_text_or_outside_a_turn():
    recs = [_a([{"type": "text", "text": "stray"}, {"type": "tool_use", "id": "b0", "name": "Read", "input": {"file_path": "/y"}}]),
            _u("q"), _a([{"type": "text", "text": "  \n"}, {"type": "tool_use", "id": "b1", "name": "Read", "input": {"file_path": "/x"}}])]
    assert _says(fold(recs, new_fold_state(), "s", "t1", {})) == []

def test_person_message_with_a_pasted_image_opens_a_turn():
    # typed in the agent's own tab with an image: content is a list of text + image blocks, plus a meta record
    img = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "origin": {"kind": "human"},
           "message": {"content": [{"type": "text", "text": "[Image #3] look at this"}, {"type": "image", "source": {}}]}}
    meta = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "isMeta": True,
            "message": {"content": [{"type": "text", "text": "[Image: source: /x/y.png]"}]}}
    recs = [img, meta, _a([{"type": "thinking", "thinking": "hm"}], "end_turn"),
            _a([{"type": "text", "text": "The layout was wrong"}], "end_turn")]
    evs = fold(recs, new_fold_state(), "s", "t1", {})
    assert [e["type"] for e in evs] == ["user_msg", "reply"]
    assert evs[0]["text"] == "[Image #3] look at this" and evs[1]["text"] == "The layout was wrong"

def test_tool_results_are_still_not_messages():
    st = new_fold_state()
    recs = [_u("q"), _a([{"type": "tool_use", "id": "x", "name": "Read", "input": {"file_path": "/a"}}], "tool_use"),
            {"type": "user", "timestamp": "2026-11-21T10:00:02Z",
             "message": {"content": [{"type": "tool_result", "tool_use_id": "x", "content": "data"}, {"type": "text", "text": "note"}]}}]
    assert [e["type"] for e in fold(recs, st, "s", "t1", {})] == ["user_msg", "action", "action"]


def test_turn_over_with_only_background_jobs_left():
    from agent_map_collector import waiting_bg
    st = new_fold_state()
    st["bg_open"] = {"b1": {"id": "b1"}, "b2": {"id": "b2"}}
    assert waiting_bg(st) == 0  # nothing seen yet: unknown, not over
    def a(i, stop, blocks): return {"type": "assistant", "uuid": "a" + i, "timestamp": "2026-11-21T10:00:0" + i + "Z",
                                    "message": {"id": "m" + i, "stop_reason": stop, "content": blocks}}
    fold([{"type": "user", "uuid": "u1", "timestamp": "2026-11-21T10:00:00Z", "message": {"role": "user", "content": "go"}},
          a("1", None, [{"type": "text", "text": "starting"}])], st, "bolt", "t7a", ROSTER)
    assert waiting_bg(st) == 0  # mid-turn
    fold([a("2", "end_turn", [{"type": "text", "text": "done for now"}])], st, "bolt", "t7a", ROSTER)
    assert waiting_bg(st) == 2
    st["open"]["x"] = {"id": "x"}
    assert waiting_bg(st) == 0  # a foreground tool still open
    del st["open"]["x"]
    fold([{"type": "user", "uuid": "u3", "timestamp": "2026-11-21T10:00:03Z",
           "message": {"role": "user", "content": "<task-notification><task-id>b9</task-id></task-notification>"}}],
         st, "bolt", "t7a", ROSTER)
    assert waiting_bg(st) == 0  # a new record reopened the turn
    st["bg_open"] = {}
    fold([a("4", "end_turn", [{"type": "text", "text": "ok"}])], st, "bolt", "t7a", ROSTER)
    assert waiting_bg(st) == 0  # turn over, but no background jobs


def test_turn_state_seeded_once_from_the_transcript_tail(tmp_path):
    from agent_map_collector import seed_turn, waiting_bg
    p = tmp_path / "t.jsonl"
    recs = [{"type": "user", "message": {"content": "go"}},
            {"type": "assistant", "message": {"stop_reason": "end_turn", "content": [{"type": "text", "text": "ok"}]}},
            {"type": "system", "subtype": "turn_duration"}]
    p.write_text("\n".join(json.dumps(r) for r in recs) + "\n")
    st = new_fold_state(); st["bg_open"] = {"b": {"id": "b"}}
    seed_turn(p, st)
    assert st["turn_open"] is False and waiting_bg(st) == 1
    st["turn_open"] = True
    seed_turn(p, st)  # already known: untouched
    assert st["turn_open"] is True
    st2 = new_fold_state()
    p.write_text(json.dumps(recs[0]) + "\n")
    seed_turn(p, st2)
    assert st2["turn_open"] is True


def test_pasted_content_without_hc_note_is_user_msg_and_its_reply_shows():
    body = '\n\n<pasted_content id="ab12">\nYou are the lead. Do the change\nline 2\n</pasted_content id="ab12">\n'
    rec = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "origin": {"kind": "human"},
           "message": {"content": body}}
    stop = {"type": "assistant", "timestamp": "2026-11-21T10:00:09Z",
            "message": {"content": [{"type": "text", "text": "All done."}], "stop_reason": "end_turn"}}
    evs = fold([rec, stop], new_fold_state(), "w", "t1", {})
    assert [(e["type"], e["text"]) for e in evs if e["type"] in ("user_msg", "reply")] == [
        ("user_msg", "You are the lead. Do the change\nline 2"), ("reply", "All done.")]


def test_other_markup_only_user_records_are_still_ignored():
    for body in ("<system-reminder>x</system-reminder>", "<pasted_content id=\"a\">\n<system-reminder>x</system-reminder>\n</pasted_content id=\"a\">"):
        rec = {"type": "user", "timestamp": "2026-11-21T10:00:00Z", "origin": {"kind": "human"}, "message": {"content": body}}
        assert [e for e in fold([rec], new_fold_state(), "w", "t1", {}) if e["type"] == "user_msg"] == []
