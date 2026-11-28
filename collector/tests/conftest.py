import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import json
import shutil
from pathlib import Path

FX = Path(__file__).resolve().parent.parent / "fixtures"
PIDS = {"t7a": 100, "t7c": 200}


def make_home(tmp_path):
    sess = tmp_path / ".claude" / "sessions"
    proj = tmp_path / ".claude" / "projects" / "-w-proj"
    sess.mkdir(parents=True)
    proj.mkdir(parents=True)
    (sess / "100.json").write_text(json.dumps({"sessionId": "S1", "cwd": "/w/proj"}))
    (sess / "201.json").write_text(json.dumps({"sessionId": "S2", "cwd": "/w/proj"}))
    shutil.copy(FX / "bolt.jsonl", proj / "S1.jsonl")
    shutil.copy(FX / "helper.jsonl", proj / "S2.jsonl")
    return tmp_path


def fake_hc(args):
    """Stands in for `hc`: real `hc ls --json` has no pid, so pids come from `hc get`."""
    if args[:2] == ["ls", "--json"]:
        return (FX / "hc_ls.json").read_text()
    if args[0] == "get":
        return json.dumps({"address": args[1], "foreground": {"pid": PIDS.get(args[1])}})
    return ""


def read(name):
    return (FX / name).read_text()


def fake_hc_with(status=None, screens=None, children=None):
    """fake_hc plus per-terminal `status` overrides in `ls` and `read` answers.

    children: {parent_addr: child_addr} adds a live non-agent terminal to `ls`.
    A screen value that is an Exception is raised from `hc read`.
    """
    status, screens, children = status or {}, screens or {}, children or {}

    def hc(args):
        if args[:2] == ["ls", "--json"]:
            ls = json.loads(fake_hc(args))
            for t in ls["terminals"]:
                if t.get("address") in status:
                    t["status"] = status[t["address"]]
            for p, c in children.items():
                ls["terminals"].append({"address": c, "agent": None, "parent": p,
                                        "status": "working", "where": "other"})
            return json.dumps(ls)
        if args[0] == "read":
            s = screens.get(args[1], "")
            if isinstance(s, Exception):
                raise s
            return s
        return fake_hc(args)
    hc.calls = []
    return hc
