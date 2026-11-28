import json

import agent_map_collector as C
from conftest import fake_hc, make_home


def w(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def poll(*a, **k):
    return C.poll(*a, children=lambda p: [201] if p == 200 else [], **k)


def setup(tmp_path):
    home = make_home(tmp_path)
    proj = tmp_path / "proj"
    (home / ".claude/sessions/100.json").write_text(json.dumps({"sessionId": "S1", "cwd": str(proj)}))
    (home / ".claude/projects" / str(proj).replace("/", "-")).mkdir(parents=True)
    w(proj / ".claude/commands/review.md", "---\ndescription: Review the diff\n---\nbody")
    w(proj / ".claude/commands/team/ship.md", "First line wins\n\nmore")
    w(home / ".claude/commands/tidy.md", "---\ndescription: >\n  Tidy up\n  the repo\n---\n")
    w(home / ".claude/skills/pdf/SKILL.md", "---\nname: pdf-tools\ndescription: \"Work with PDFs\"\n---\n")
    w(home / ".claude/skills/hidden/SKILL.md", "---\nname: hidden\nuser-invocable: false\n---\n")
    w(proj / ".claude/skills/local/SKILL.md", "---\ndescription: " + "d" * 300 + "\n---\n")
    plug = tmp_path / "plug"
    w(plug / "commands/go.md", "Go go")
    w(plug / "skills/brain/SKILL.md", "---\ndescription: Think\n---\n")
    w(tmp_path / "off/commands/nope.md", "x")
    w(home / ".claude/settings.json", json.dumps({"enabledPlugins": {"good@mk": True, "off@mk": False}}))
    w(home / ".claude/plugins/installed_plugins.json", json.dumps({"plugins": {
        "good@mk": [{"installPath": str(plug)}], "off@mk": [{"installPath": str(tmp_path / "off")}]}}))
    return home, proj


def by_name(lst): return {c["name"]: c for c in lst}


def test_commands_collected_with_sources(tmp_path):
    home, proj = setup(tmp_path)
    res = poll("Demo", 0, home, fake_hc, cmds=True)
    c = by_name(res["commands"]["t7a"])
    assert c["review"] == {"name": "review", "desc": "Review the diff", "src": "project"}
    assert c["team:ship"]["desc"] == "First line wins" and c["team:ship"]["src"] == "project"
    assert c["tidy"] == {"name": "tidy", "desc": "Tidy up the repo", "src": "user"}
    assert c["pdf-tools"] == {"name": "pdf-tools", "desc": "Work with PDFs", "src": "skill"}
    assert "hidden" not in c and "nope" not in c and "off:nope" not in c
    assert c["local"]["src"] == "skill" and len(c["local"]["desc"]) == 120
    assert c["good:go"] == {"name": "good:go", "desc": "Go go", "src": "plugin"}
    assert c["good:brain"]["src"] == "plugin"
    assert "t7c" in res["commands"]


def test_no_cmds_flag_touches_no_command_source(tmp_path, monkeypatch):
    home, _ = setup(tmp_path)
    for n in ("collect_commands", "_session_cwd", "_shared_commands", "_scan_cmds"):
        monkeypatch.setattr(C, n, lambda *a, **k: 1 / 0)
    res = poll("Demo", 0, home, fake_hc)
    assert "commands" not in res and res["agents"]


def test_cache_reused_within_ttl_then_refreshed(tmp_path, monkeypatch):
    home, proj = setup(tmp_path)
    one = poll("Demo", 0, home, fake_hc, cmds=True)
    w(proj / ".claude/commands/new.md", "Brand new")
    two = poll("Demo", one["seq"], home, fake_hc, cmds=True)
    assert "new" not in by_name(two["commands"]["t7a"])          # served from the 30 s cache
    real = C.time.time
    monkeypatch.setattr(C.time, "time", lambda: real() + 31)
    three = poll("Demo", two["seq"], home, fake_hc, cmds=True)
    assert "new" in by_name(three["commands"]["t7a"])


def test_cmds_deadline_omits_remaining_agents(tmp_path, monkeypatch):
    home, _ = setup(tmp_path)
    real = C.collect_commands
    ticks = iter(range(100))

    def wrapped(*a, **k):
        monkeypatch.setattr(C.time, "monotonic", lambda: next(ticks))
        return real(*a, **k)
    monkeypatch.setattr(C, "collect_commands", wrapped)
    monkeypatch.setattr(C, "CMDS_DEADLINE", 1.5)
    res = poll("Demo", 0, home, fake_hc, cmds=True)
    assert list(res["commands"]) == ["t7a"]


def test_commands_never_fail_poll(tmp_path, monkeypatch):
    home, _ = setup(tmp_path)
    monkeypatch.setattr(C, "_shared_commands", lambda *a: 1 / 0)
    res = poll("Demo", 0, home, fake_hc, cmds=True)
    assert res["commands"] == {} and res["agents"]
