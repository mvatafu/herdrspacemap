"""Agent Map collector: turns Claude Code transcripts into events (stdlib only)."""
import os
import re
import shlex

VERSION = "36"

_SEPARATORS = {";", "&", "&&", "|", "||", "\n", "(", ")", "|&", ";;"}
_HEREDOC_RE = re.compile(
    r"\A\$\(\s*cat\s*<<-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1[ \t]*\n(.*?)\n?\2[ \t]*\n?\s*\)\Z",
    re.S,
)
_FILE_CMDS = {"cat", "ls", "grep", "rg", "sed", "head", "tail", "mv", "cp", "rm",
              "mkdir", "touch", "find", "tee", "wc"}
_WEB_CMDS = {"curl", "wget", "gh", "ssh", "rsync", "scp", "npm", "pip", "docker"}
_GIT_WEB = {"push", "pull", "fetch", "clone"}
_OPT_WITH_VALUE = {"--if", "--timeout"}


_SUBST = "\x00"
_HEREDOC_START = re.compile(r"<<(-?)[ \t]*(?:'([^'\n]*)'|\"([^\"\n]*)\"|([A-Za-z0-9_]+))")


def _preprocess(command):
    """Mark unquoted $( and backticks with a sentinel; strip heredoc bodies."""
    out, i, n, state, pending = [], 0, len(command), None, []
    while i < n:
        ch = command[i]
        if state == "'":
            out.append(ch)
            if ch == "'":
                state = None
        elif state == '"':
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(command[i + 1])
                i += 1
            elif ch == '"':
                state = None
        elif ch == "\\" and i + 1 < n:
            out.append(command[i:i + 2])
            i += 1
        elif ch in "'\"":
            state = ch
            out.append(ch)
        elif ch == "`" or command.startswith("$(", i):
            out.append(_SUBST)
            i += 0 if ch == "`" else 1
        elif command.startswith("<<", i) and not command.startswith("<<<", i):
            m = _HEREDOC_START.match(command, i)
            if m:
                tag = next(g for g in m.groups()[1:] if g is not None)
                pending.append((tag, bool(m.group(1))))
                out.append(m.group(0))
                i = m.end() - 1
            else:
                out.append("<<")
                i += 1
        elif ch == "\n" and pending:
            out.append(ch)
            i += 1
            while pending:
                tag, dash = pending.pop(0)
                while i < n:
                    j = command.find("\n", i)
                    j = n if j < 0 else j
                    line = command[i:j]
                    i = min(j + 1, n)
                    if (line.lstrip("\t") if dash else line) == tag:
                        break
            continue
        else:
            out.append(ch)
        i += 1
    return "".join(out)


def _simple_commands(command):
    """Split into simple commands (token lists). Raises ValueError on bad quoting."""
    command = _preprocess(command)
    lex = shlex.shlex(command, posix=True, punctuation_chars=";&|()<>\n")
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    cmds, cur = [], []
    for tok in lex:
        if tok in _SEPARATORS:
            if cur:
                cmds.append(cur)
            cur = []
        else:
            cur.append(tok)
    if cur:
        cmds.append(cur)
    return cmds


def parse_hc_sends(command):
    try:
        cmds = _simple_commands(command)
    except ValueError:
        return []
    out = []
    for c in cmds:
        if len(c) < 2 or c[0] != "hc" or c[1] != "send":
            continue
        if any(t.startswith("<<") or _SUBST in t for t in c):
            continue
        rest, target, text, i = c[2:], None, None, 0
        while i < len(rest):
            w = rest[i]
            if w in _OPT_WITH_VALUE:
                i += 2
            elif w.startswith("-"):
                i += 1
            else:
                if target is None:
                    target = w
                    i += 1
                else:
                    text = w
                    break
        if target is None or text is None:
            continue
        m = _HEREDOC_RE.match(text)
        if m:
            text = m.group(3)
        out.append((target, text))
    return out


def _one_line(s, limit=200):
    return re.sub(r"\s+", " ", s).strip()[:limit]


def _classify_bash(command):
    try:
        cmds = _simple_commands(command)
    except ValueError:
        cmds = [command.split()]
    for c in cmds:
        if len(c) >= 2 and c[0] == "hc" and c[1] in ("send", "run"):
            return "agent"
    for c in cmds:
        if not c or c[0] == "cd":
            continue
        w = c[0]
        if w in _FILE_CMDS:
            return "files"
        if w in _WEB_CMDS or (w == "git" and len(c) > 1 and c[1] in _GIT_WEB):
            return "web"
        return "shell"
    return "shell"


FULL_MAX = 4000


def full_text(tool_name, tool_input):
    """Untruncated text a label is built from (capped at FULL_MAX chars)."""
    ti = tool_input if isinstance(tool_input, dict) else {}
    if tool_name == "Bash":
        t = str(ti.get("command", ""))
    elif tool_name in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit"):
        t = f"{tool_name} {ti.get('file_path') or ti.get('notebook_path') or ''}"
    elif tool_name in ("Glob", "Grep"):
        t = f"{tool_name} {ti.get('pattern', '')}"
    elif tool_name in ("WebFetch", "WebSearch"):
        t = f"{tool_name} {ti.get('url') or ti.get('query') or ''}"
    elif tool_name in ("Agent", "Task"):
        t = f"{tool_name} {ti.get('description', '')}"
    else:
        t = classify(tool_name, ti)[1]
        if ti:
            t += "\n" + json.dumps(ti, indent=2, ensure_ascii=False, default=str)
    t = t.strip()
    return t[:FULL_MAX] + "…" if len(t) > FULL_MAX else t


def _mcp_parts(name):
    """mcp__<server>__<tool> -> (server, tool); split on double underscores only."""
    if not isinstance(name, str) or not name.startswith("mcp__"):
        return None
    server, sep, tool = name[5:].partition("__")
    return (server, tool) if sep and server and tool else None


def tool_desc(tool_name, tool_input):
    """The tool input's own `description` (Bash shows it above the command); Agent/Task use it as the label."""
    if tool_name in ("Agent", "Task") or not isinstance(tool_input, dict):
        return ""
    d = tool_input.get("description")
    return _one_line(d, 200) if isinstance(d, str) else ""


def classify(tool_name, tool_input):
    ti = tool_input if isinstance(tool_input, dict) else {}
    if tool_name == "Bash":
        cmd = str(ti.get("command", ""))
        return _classify_bash(cmd), _one_line(cmd)
    if tool_name in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit"):
        arg = ti.get("file_path") or ti.get("notebook_path") or ""
        return "files", _one_line(f"{tool_name} {arg}")
    if tool_name in ("Glob", "Grep"):
        return "files", _one_line(f"{tool_name} {ti.get('pattern', '')}")
    if tool_name in ("WebFetch", "WebSearch"):
        return "web", _one_line(f"{tool_name} {ti.get('url') or ti.get('query') or ''}")
    if tool_name in ("Agent", "Task"):
        return "agent", _one_line(f"{tool_name} {ti.get('description', '')}")
    mcp = _mcp_parts(tool_name)
    if mcp:
        return "mcp", _one_line(f"{mcp[0]} {mcp[1]}")
    return "other", _one_line(tool_name or "")


# ---------------------------------------------------------------- folding

_HC_RE = re.compile(r'\A<hc from="([^"]*)">(.*?)</hc>\s*\Z', re.S)
_PASTED_RE = re.compile(r'\A\s*<pasted_content(?: [^>]*)?>\s*(.*?)\s*</pasted_content(?: [^>]*)?>\s*\Z', re.S)
_TAG_RE = re.compile(r"\A\s*<[A-Za-z/!?]")
_IGNORED_ORIGINS = {"peer", "task-notification"}
OUT_LINES = 40
OUT_BYTES = 8192


def _origin_ok(rec):
    o = rec.get("origin")
    kind = o.get("kind") if isinstance(o, dict) else None
    return kind is None or kind == "human"


def _user_text(rec):
    """Plain string content of a user record that may be a message, else None."""
    if rec.get("type") != "user" or rec.get("isMeta") or rec.get("isSidechain"):
        return None
    if not _origin_ok(rec):
        return None
    c = (rec.get("message") or {}).get("content")
    if isinstance(c, str):
        return c
    # typed with a pasted image: a list of text and image blocks (a tool_result list is never a message)
    if isinstance(c, list) and c and all(isinstance(x, dict) and x.get("type") in ("text", "image") for x in c):
        text = "\n".join(x.get("text", "") for x in c if x.get("type") == "text").strip()
        return text or None
    return None


def _classify_user_text(text):
    """-> ("person", text) | ("hc", (sender, body)) | None"""
    p = _PASTED_RE.match(text)  # a long message arrives as a paste block, around the <hc> note when it has one
    if p:
        text = p.group(1)
    m = _HC_RE.match(text)
    if m:
        sender, body = m.group(1), m.group(2)
        if "/" in sender:
            return "person", body
        return "hc", (sender, body)
    if text.lstrip().startswith("<hc from="):
        return None
    if _TAG_RE.match(text):
        return None
    return "person", text


def is_person_message(rec):
    text = _user_text(rec)
    if text is None:
        return False
    r = _classify_user_text(text)
    return bool(r and r[0] == "person")


_LOCAL_OUT = re.compile(r"\A\s*<local-command-stdout>(.*?)</local-command-stdout>\s*\Z", re.S)
_MODEL_SET = re.compile(r"Set model to `([^`]+)`")


def _model_id(display):
    """"Opus 5.5" -> "claude-opus-5-5"; None when the display name does not look like family + version."""
    parts = display.split()
    if len(parts) < 2 or not re.fullmatch(r"[A-Za-z]+", parts[0]) or not re.fullmatch(r"\d+(\.\d+)*", parts[1]):
        return None
    return "claude-" + parts[0].lower() + "-" + parts[1].replace(".", "-")


_CLEAR_CMD = re.compile(r"\A\s*<command-name>\s*/clear\s*</command-name>")


def _is_clear(rec):
    """A /clear command record: the user `<command-name>/clear` one or the system local_command one."""
    if rec.get("isSidechain"):
        return False
    if rec.get("type") == "user":
        c = (rec.get("message") or {}).get("content")
        return isinstance(c, str) and bool(_CLEAR_CMD.match(c))
    if rec.get("type") == "system" and rec.get("subtype") == "local_command":
        run = rec.get("commandRun")
        return isinstance(run, dict) and run.get("command") == "clear"
    return False


def _local_output(rec):
    """stdout text of a slash command (user record or system local_command record), else None."""
    if rec.get("isMeta") or rec.get("isSidechain"):
        return None
    if rec.get("type") == "user":
        c = (rec.get("message") or {}).get("content")
    elif rec.get("type") == "system" and rec.get("subtype") == "local_command":
        c = rec.get("content")
    else:
        return None
    m = _LOCAL_OUT.search(c) if isinstance(c, str) else None
    return m.group(1).strip() if m else None


UUID_KEEP = 2000


def _is_person_user(rec):
    """A person's user message: not a tool_result, task-notification or meta record."""
    if rec.get("type") != "user" or rec.get("isMeta") or not _origin_ok(rec):
        return False
    c = (rec.get("message") or {}).get("content")
    if isinstance(c, str):
        return True
    return isinstance(c, list) and not any(isinstance(b, dict) and b.get("type") == "tool_result" for b in c)


def new_fold_state():
    return {"open": {}, "turn_by": None, "last_text": "", "usage": None}


def _within(t0, t1, ms):
    from datetime import datetime
    try:
        a = datetime.fromisoformat(str(t0).replace("Z", "+00:00"))
        b = datetime.fromisoformat(str(t1).replace("Z", "+00:00"))
        return abs((b - a).total_seconds()) * 1000 <= ms
    except (ValueError, TypeError):
        return False


def _ms(t0, t1):
    from datetime import datetime
    try:
        a = datetime.fromisoformat(str(t0).replace("Z", "+00:00"))
        b = datetime.fromisoformat(str(t1).replace("Z", "+00:00"))
        return int((b - a).total_seconds() * 1000)
    except (ValueError, TypeError):
        return 0


def _block_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text", "") for b in content
                         if isinstance(b, dict) and b.get("type") == "text")
    return ""


def _result_output(rec, block):
    tur = rec.get("toolUseResult")
    if isinstance(tur, dict) and ("stdout" in tur or "stderr" in tur):
        return str(tur.get("stdout") or "") + str(tur.get("stderr") or "")
    if isinstance(tur, str):
        return tur
    return _block_text(block.get("content"))


_BG_RE = re.compile(r"Output is being written to:\s*(\S+?)\.?(?:\s|$)")


def background_output_path(text):
    """Output file of a run_in_background Bash call, from its tool_result text.

    Path in the transcript: user record -> message.content[] (type tool_result)
    .content (string) "... Output is being written to: <path>. ..."
    """
    m = _BG_RE.search(text or "")
    return m.group(1) if m else None


_BG_ID_RE = re.compile(r"running in background with ID:\s*([\w.-]+?)[.,;:]?(?:\s|$)")
_AGENT_ID_RE = re.compile(r"\bagentId:\s*([\w.-]+)")
_OUT_FILE_RE = re.compile(r"\boutput_file:\s*(\S+)")
_BG_HEAD = re.compile(r"\A\s*(?:[A-Za-z][\w ]{0,40}running in background with ID:|Async agent launched)")
BG_MAX_SECONDS = 6 * 3600


def background_start(text):
    """(task_id, output_path) when a tool_result says the call went to the background, else None.

    Bash: "Command running in background with ID: <id>. Output is being written to: <path>. ..."
    Async Agent: "Async agent launched successfully.\nagentId: <id> ...\noutput_file: <path>"
    """
    text = text or ""
    if not _BG_HEAD.match(text):  # only a result that *starts* like a background launch
        return None
    out = background_output_path(text)
    m = _BG_ID_RE.search(text)
    tid = m.group(1) if m else None
    if tid is None and re.search(r"[Aa]sync agent launched", text):
        m = _AGENT_ID_RE.search(text)
        tid = m.group(1) if m else None
        f = _OUT_FILE_RE.search(text)
        out = out or (f.group(1).rstrip(".,") if f else None)
    if tid is None and out:
        tid = Path(out).stem
    return (tid, out) if (tid or out) else None


def _notification_text(rec):
    c = (rec.get("message") or {}).get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "\n".join(b.get("text", "") for b in c if isinstance(b, dict) and isinstance(b.get("text"), str))
    return ""


def _bg_capable(tool):
    return tool in ("Bash", "Agent", "Task") or (isinstance(tool, str) and tool.startswith("mcp__"))


def _close_bg(state, rec, ev):
    """A task-notification record ends the background entry whose tool-use-id or task-id it names."""
    text = _notification_text(rec)
    if "<task-notification>" not in text:
        return
    tu = re.search(r"<tool-use-id>\s*([^<\s]+)\s*</tool-use-id>", text)
    tk = re.search(r"<task-id>\s*([^<\s]+)\s*</task-id>", text)
    bo = state.get("bg_open") or {}
    st = re.search(r"<status>\s*([^<\s]+)\s*</status>", text)
    code = re.search(r"\(exit code (-?\d+)\)", text)
    bad = (st and st.group(1).lower() in ("failed", "killed", "error", "cancelled")) or (code and code.group(1) != "0")
    for key in [k for k, v in bo.items()
                if (tu and k == tu.group(1)) or (tk and v.get("task_id") == tk.group(1))]:
        e = bo.pop(key)
        (state.get("bg") or {}).pop(key, None)
        ts = rec.get("timestamp", "")
        ev(ts, "action_end", id=key, status="err" if bad else "ok", ms=_ms(e["ts"], ts))


def _tail(out):
    lines = out.splitlines()
    tail = "\n".join(lines[-OUT_LINES:])
    raw = tail.encode("utf-8", "replace")
    if len(raw) > OUT_BYTES:
        tail = raw[-OUT_BYTES:].decode("utf-8", "ignore")
    return len(lines), tail


TEXT_MAX_BYTES = 32 * 1024
_TRUNC = "…(truncated)"


def _cap_text(text):
    """Cap one event's text at 32 KB so a huge message cannot jam the poll."""
    text = text if isinstance(text, str) else str(text or "")
    raw = text.encode("utf-8", "replace")
    if len(raw) <= TEXT_MAX_BYTES:
        return text
    return raw[:TEXT_MAX_BYTES].decode("utf-8", "ignore") + _TRUNC


def _resolve_target(target, roster):
    t = target.rsplit("/", 1)[-1]
    if t in roster:
        return roster[t], True
    if t.lower() in roster:  # SendMessage names are the session's display name ("Bolt")
        return roster[t.lower()], True
    return target, False


def _socket_names(home, names):
    """SendMessage may address a session by its socket ("uds:/run/.../<pid>.sock"). Map each socket's file name
    to the roster name of the session that owns it (sessions/*.json carry both), so the target resolves."""
    for f in (Path(home) / ".claude" / "sessions").glob("*.json"):
        try:
            sess = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        if not isinstance(sess, dict):
            continue
        sock, name = sess.get("messagingSocketPath"), sess.get("name")
        if not isinstance(sock, str) or not isinstance(name, str):
            continue
        who = names.get(name) or names.get(name.lower())
        if who:
            names[sock.rsplit("/", 1)[-1]] = who


def fold(records, state, agent, addr, roster):
    events = []

    def ev(ts, type_, **kw):
        events.append({"ts": ts, "agent": agent, "addr": addr, "type": type_, **kw})

    for rec in records:
        if not isinstance(rec, dict) or rec.get("isSidechain"):
            continue
        ts = rec.get("timestamp", "")
        msg = rec.get("message") or {}
        content = msg.get("content")
        uid = rec.get("uuid")
        if isinstance(uid, str) and uid and rec.get("type") in ("user", "assistant", "system"):
            seen = state.setdefault("uuid_ts", {})
            par = rec.get("parentUuid")
            if (isinstance(par, str) and par in seen and par != state.get("last_uuid")
                    and _is_person_user(rec)):
                ev(ts, "rewind", to_ts=seen[par])
            seen[uid] = ts
            state["last_uuid"] = uid
            while len(seen) > UUID_KEEP:
                seen.pop(next(iter(seen)))
        if rec.get("type") == "user" and rec.get("isCompactSummary"):  # the summary written at compaction, not a message
            continue
        if rec.get("type") == "user" or (rec.get("type") == "assistant" and isinstance(content, list)):
            state["turn_open"] = not (rec.get("type") == "assistant" and msg.get("stop_reason") == "end_turn")
        if rec.get("type") == "user" and state.get("pending"):  # any user record closes a text-less turn
            state["pending"] = False
            state["turn_by"], state["turn_re"] = None, None
            state["last_text"] = ""
        if _is_clear(rec):
            prev = state.get("last_clear")
            if not (prev and (prev == ts or _within(prev, ts, 5000))):  # both records of one /clear
                state["last_clear"] = ts
                state["usage"], state["usage_seeded"] = None, True  # never re-seed the old ctx
                state["bg_open"], state["bg"] = {}, {}
                state["turn_by"], state["turn_re"], state["last_text"], state["pending"] = None, None, "", False
                ev(ts, "reset", reason="clear")
            if rec.get("type") == "user":
                continue
        out = _local_output(rec)
        if out is not None:
            prev = state.get("last_local")
            dup = bool(prev) and prev[0] == out and (prev[1] == ts or _within(prev[1], ts, 2000))
            if out and not dup:
                state["last_local"] = [out, ts]
                ev(ts, "reply", text=_cap_text(out))
                m = _MODEL_SET.search(out)
                mid = _model_id(m.group(1)) if m else None
                last = state.get("usage")
                if mid and last:  # no known ctx yet: leave usage to the next assistant message
                    cur = [mid, last[1]]
                    if last != cur:
                        state["usage"] = cur
                        ev(ts, "usage", model=mid, ctx=cur[1])
            continue
        if rec.get("type") == "user":
            o = rec.get("origin")
            if isinstance(o, dict) and o.get("kind") == "task-notification":
                _close_bg(state, rec, ev)
                if state.get("turn_by") is None:  # a turn of its own: still show what the agent says
                    state["turn_by"], state["turn_re"], state["last_text"] = "auto", None, ""
                continue
            if isinstance(content, list) and any(isinstance(x, dict) and x.get("type") == "tool_result" for x in content):
                for b in content:
                    if not (isinstance(b, dict) and b.get("type") == "tool_result"):
                        continue
                    op = state["open"].pop(b.get("tool_use_id"), None)
                    if op is None:
                        continue
                    start = background_start(_block_text(b.get("content"))) if _bg_capable(op.get("tool")) else None
                    if start:
                        task_id, bg = start
                        if bg:
                            state.setdefault("bg", {})[op["id"]] = bg
                        state.setdefault("bg_open", {})[op["id"]] = {
                            "id": op["id"], "kind": op["kind"], "label": op["label"], "ts": op["ts"],
                            "task_id": task_id, "out": bg}
                    lines, tail = _tail(_result_output(rec, b))
                    ev(ts, "action", id=op["id"], kind=op["kind"], label=op["label"],
                       status="err" if b.get("is_error") else "ok",
                       ms=_ms(op["ts"], ts), lines=lines, out_tail=tail,
                       **({"full": op["full"]} if op.get("full") else {}),
                       **({"desc": op["desc"]} if op.get("desc") else {}))
                continue
            o = rec.get("origin") if isinstance(rec.get("origin"), dict) else {}
            if o.get("kind") == "peer" and o.get("body"):  # another session's SendMessage
                name = str(o.get("name") or o.get("from") or "")
                sender, known = _resolve_target(name, roster)
                state["turn_by"], state["turn_re"], state["last_text"] = "note", sender, ""
                if not known:  # a mapped sender already shows it as its own a2a row
                    ev(ts, "note_in", **{"from": sender, "text": _cap_text(str(o.get("body") or ""))})
                continue
            text = _user_text(rec)
            r = _classify_user_text(text) if text is not None else None
            if not r:
                continue
            if r[0] == "person":
                state["turn_by"], state["turn_re"] = "person", None
                state["last_text"] = ""
                ev(ts, "user_msg", text=_cap_text(r[1]))
            else:
                sender, body = r[1]
                state["turn_by"] = "note"
                parts = sender.split()
                state["turn_re"] = next((roster[p] for p in parts if p in roster), sender)
                if not any(p in roster for p in parts):
                    ev(ts, "note_in", **{"from": sender, "text": _cap_text(body)})
        elif rec.get("type") == "assistant" and isinstance(content, list):
            if state.get("pending") and msg.get("id") != state.get("pending_id"):
                state["pending"] = False
                state["turn_by"], state["turn_re"] = None, None
                state["last_text"] = ""
            u = msg.get("usage")
            model = msg.get("model")
            if isinstance(u, dict) and model and model != "<synthetic>":
                try:
                    ctx = sum(int(u.get(k) or 0) for k in (
                        "input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
                except (TypeError, ValueError):
                    ctx = None
                if ctx and state.get("usage") != [model, ctx]:
                    state["usage"] = [model, ctx]
                    ev(ts, "usage", model=model, ctx=ctx)
            for b in content:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "text":
                    state["last_text"] = b.get("text", "")
                elif b.get("type") == "tool_use":
                    said = state["last_text"]
                    if said.strip() and state.get("turn_by") in ("person", "auto"):  # mid-turn text, before a tool
                        ev(ts, "say", text=_cap_text(said))
                    elif said.strip() and state.get("turn_by") == "note":
                        ev(ts, "say", text=_cap_text(said), **{"re": state.get("turn_re") or ""})
                    state["last_text"] = ""
                    name, inp = b.get("name", ""), b.get("input")
                    sends = []
                    if name == "Bash" and isinstance(inp, dict):
                        sends = parse_hc_sends(str(inp.get("command", "")))
                    elif name == "SendMessage" and isinstance(inp, dict) and inp.get("to") and inp.get("message"):
                        sends = [(str(inp["to"]), str(inp["message"]))]
                    if sends:
                        for target, text in sends:
                            to, known = _resolve_target(target, roster)
                            ev(ts, "a2a", to=to, to_known=known, text=_cap_text(text))
                        continue
                    kind, label = classify(name, inp)
                    tid = b.get("id", "")
                    state["open"][tid] = {"id": tid, "kind": kind, "label": label, "ts": ts, "tool": name}
                    full = full_text(name, inp)
                    extra = {"full": full} if full != label else {}
                    state["open"][tid]["full"] = extra.get("full")
                    desc = tool_desc(name, inp)
                    if desc:
                        extra["desc"] = state["open"][tid]["desc"] = desc
                    ev(ts, "action", id=tid, kind=kind, label=label, status="run", **extra)
            if msg.get("stop_reason") == "end_turn":
                if state["last_text"].strip():
                    if state["turn_by"] in ("person", "auto"):
                        ev(ts, "reply", text=_cap_text(state["last_text"]))
                    elif state["turn_by"] == "note":
                        ev(ts, "reply", text=_cap_text(state["last_text"]), **{"re": state.get("turn_re") or ""})
                    state["turn_by"], state["turn_re"] = None, None
                    state["last_text"] = ""
                    state["pending"] = False
                else:  # thinking/text of one message arrive as separate records
                    state["pending"] = True
                    state["pending_id"] = msg.get("id")
    return events


# ---------------------------------------------------------------- roster / poll

import time  # noqa: E402
import fcntl  # noqa: E402
import json  # noqa: E402
import subprocess  # noqa: E402
from pathlib import Path  # noqa: E402

ROTATE_BYTES = 2 * 1024 * 1024
BACKFILL_BYTES = 256 * 1024
BACKFILL_EVENTS = 200
MAX_EVENTS = 300
HC_TIMEOUT = 5
PGREP_TIMEOUT = 3


def roster_from(hc_ls, space):
    prefix = space + " / "
    out = []
    for t in (hc_ls or {}).get("terminals", []):
        labels = t.get("labels") or {}
        where = t.get("where") or labels.get("where") or ""
        if not str(where).startswith(prefix) or t.get("agent") != "claude-code":
            continue
        st = t.get("status")
        if isinstance(st, dict):
            st = st.get("state")
        fg = t.get("foreground") or {}
        addr = t.get("address")
        out.append({"name": t.get("name") or addr, "addr": addr, "status": st,
                    "pid": fg.get("pid"), "parent": t.get("parent")})
    return out


def pgrep_children(pid):
    try:
        r = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True,
                           timeout=PGREP_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        return []
    return [int(x) for x in r.stdout.split() if x.isdigit()]


def _read_session(pid, home):
    try:
        return json.loads((home / ".claude" / "sessions" / f"{pid}.json").read_text())
    except (OSError, ValueError):
        return None


def _num(v):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    try:
        return float(v)
    except (TypeError, ValueError):
        pass
    from datetime import datetime
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return 0.0


def _bg_session(job_id, home):
    """The live bg session of a parked job: highest updatedAt among sessions/*.json with that jobId
    (files sorted by name, so ties are deterministic: the first wins)."""
    best = None
    try:
        files = sorted((home / ".claude" / "sessions").glob("*.json"))
    except OSError:
        return None
    for f in files:
        try:
            s = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(s, dict) and s.get("kind") == "bg" and s.get("jobId") == job_id \
                and s.get("sessionId") and s.get("cwd"):
            key = _num(s.get("updatedAt"))
            if best is None or key > best[0]:
                best = (key, s)
    return best[1] if best else None


def _transcript_for(sess, home):
    try:
        sid, cwd = sess["sessionId"], sess["cwd"]
        for slug in (cwd.replace("/", "-"), re.sub(r"[^A-Za-z0-9]", "-", cwd)):
            p = home / ".claude" / "projects" / slug / f"{sid}.jsonl"
            if p.exists():
                return p
    except (KeyError, TypeError, AttributeError):
        pass
    return None


def _effective_session(pid, home):
    """(session, parked_unresolved). A session with a parkedJobId is stale by definition: it is
    replaced by the live bg session, and when that cannot be resolved right now (None, True)."""
    sess = _read_session(pid, home)
    if not isinstance(sess, dict):
        return None, False
    job = sess.get("parkedJobId")
    if isinstance(job, str) and job:
        bg = _bg_session(job, home)
        if bg and _transcript_for(bg, home):
            return bg, False
        return None, True
    return sess, False


def _session_transcript(pid, home, keep=None):
    sess, parked = _effective_session(pid, home)
    if parked:  # keep reading the current file if it still exists, else no transcript this poll
        return Path(keep) if keep and Path(keep).exists() else None
    return _transcript_for(sess, home) if sess else None


def resolve_transcript(pid, home, children=pgrep_children, keep=None):
    if pid is None:
        return None
    p = _session_transcript(pid, home, keep)
    if p:
        return p
    for c in children(pid):
        p = _session_transcript(c, home, keep)
        if p:
            return p
    return None


def read_new(path, offset):
    try:
        size = path.stat().st_size
        if offset > size:
            offset = 0
        with open(path, "rb") as f:
            f.seek(offset)
            data = f.read()
    except OSError:
        return [], offset, 0
    end = data.rfind(b"\n") + 1
    recs, skipped = [], 0
    for line in data[:end].splitlines():
        if not line.strip():
            continue
        try:
            recs.append(json.loads(line))
        except ValueError:
            skipped += 1
    return recs, offset + end, skipped


def _backfill_start(path):
    try:
        size = path.stat().st_size
        if size < BACKFILL_BYTES:
            return 0
        with open(path, "rb") as f:
            f.seek(size - BACKFILL_BYTES)
            chunk = f.read()
    except OSError:
        return 0
    i = chunk.find(b"\n")
    return size if i < 0 else size - BACKFILL_BYTES + i + 1


def seed_turn(path, state):
    """One-time: for fold state written before turn tracking, read whether the last turn ended from the tail."""
    if "turn_open" in state:
        return
    state["turn_open"] = None
    try:
        size = path.stat().st_size
        with open(path, "rb") as f:
            f.seek(max(0, size - BACKFILL_BYTES))
            lines = f.read().splitlines()
    except OSError:
        return
    if size > BACKFILL_BYTES and lines:
        lines = lines[1:]
    for line in reversed(lines):
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not isinstance(rec, dict) or rec.get("isSidechain") or rec.get("type") not in ("user", "assistant"):
            continue
        msg = rec.get("message") or {}
        state["turn_open"] = not (rec["type"] == "assistant" and msg.get("stop_reason") == "end_turn")
        return


def seed_usage(path, state, agent, addr):
    """One-time: emit the latest usage from the transcript tail when the fold state has none
    (idle agent, or state carried over from an older collector). Reads only; never moves offsets."""
    if state.get("usage_seeded"):
        return []
    state["usage_seeded"] = True
    if state.get("usage"):
        return []
    try:
        size = path.stat().st_size
        with open(path, "rb") as f:
            f.seek(max(0, size - BACKFILL_BYTES))
            chunk = f.read()
    except OSError:
        return []
    lines = chunk.splitlines()
    if size > BACKFILL_BYTES and lines:
        lines = lines[1:]  # first line is likely cut
    for line in reversed(lines):
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not isinstance(rec, dict) or rec.get("type") != "assistant" or rec.get("isSidechain"):
            continue
        m = {k: v for k, v in (rec.get("message") or {}).items() if k in ("model", "usage")}
        evs = [e for e in fold([{**rec, "message": {**m, "content": []}}], new_fold_state(), agent, addr, {})
               if e["type"] == "usage"]
        if evs:
            state["usage"] = [evs[0]["model"], evs[0]["ctx"]]
            return evs
    return []


def _slug(space):
    return re.sub(r"[^A-Za-z0-9_-]", "_", space)


def _replay(d, after):
    out = []
    for name in ("events.1.jsonl", "events.jsonl"):
        try:
            with open(d / name, encoding="utf-8") as f:
                for line in f:
                    try:
                        e = json.loads(line)
                    except ValueError:
                        continue
                    if e.get("seq", 0) > after:
                        out.append(e)
        except OSError:
            pass
    by_seq = {}
    for e in out:
        by_seq[e["seq"]] = e  # last copy wins
    seqs = sorted(by_seq)
    # First open (after == 0): the newest events. Catching up (after > 0): the oldest after `after`.
    seqs = seqs[-MAX_EVENTS:] if after <= 0 else seqs[:MAX_EVENTS]
    return [by_seq[k] for k in seqs]


def _load_offsets(d):
    try:
        o = json.loads((d / "offsets.json").read_text())
        if isinstance(o, dict):
            o.setdefault("seq", 0)
            o.setdefault("agents", {})
            return o
    except (OSError, ValueError):
        pass
    return {"seq": 0, "agents": {}}


def _fill_pids(roster, hc):
    for a in roster:
        if a["pid"] is not None:
            continue
        try:
            t = json.loads(hc(["get", a["addr"], "--json"]))
            a["pid"] = (t.get("foreground") or {}).get("pid") or t.get("pid")
        except (ValueError, AttributeError, OSError):
            pass


# ---------------------------------------------------------------- blocked / tails

TAIL_LINES = 5
TAIL_WIDTH = 200
_FOOTERS = ("Enter to select · ↑/↓ to navigate · Esc to cancel",
            "Enter to select · Tab/Arrow keys to navigate · Esc to cancel")
_HEADER_RE = re.compile(r"\A ☐ (\S.*?)\s*\Z")
_TABS_RE = re.compile(r"\A←  (\S.*?)  →\s*\Z")      # a multi-question form: ←  ☐ A  ☐ B  ✔ Submit  →
_TAB_RE = re.compile(r"\A([☐☒✔]) (\S(?:.*\S)?)\Z")
_QUOTE_RE = re.compile(r"\A│ ?(.*)\Z")


def _header_title(line):
    """The question's title from a header line, or None. A tab strip gives its first open (☐) tab."""
    m = _HEADER_RE.match(line)
    if m:
        return m.group(1)
    m = _TABS_RE.match(line)
    if not m:
        return None
    tabs = [_TAB_RE.match(t) for t in re.split(r"\s{2,}", m.group(1))]
    if not all(tabs) or tabs[-1].group(1) != "✔" or tabs[-1].group(2) != "Submit":
        return None
    open_ = [t.group(2) for t in tabs[:-1] if t.group(1) == "☐"]
    return open_[0] if open_ else None
_OPT_RE = re.compile(r"\A(❯ |  )(\d+)\. (\S.*?)\s*\Z")
_DESC_RE = re.compile(r"\A {5}\S")
_GLYPHS = "☐☑☒✔✓■□◻◼"
_EXTRA = ("Type something.", "Chat about this")


def _unknown(screen):
    lines = [l.rstrip() for l in (screen or "").splitlines() if l.strip()]
    return {"kind": "unknown", "title": "", "body": "", "options": [], "raw": lines[-15:]}


_PERM_OPT_RE = re.compile(r"\A ?(❯ |  )(\d+)\. (\S.*?)\s*\Z")


# A permission prompt's footer: "Esc to cancel · Tab to amend", or since 2.1.34x "tab to amend · … · esc to cancel".
def _perm_footer(line):
    t = line.strip()
    return t.startswith("Esc to cancel") or (t.startswith("tab to amend · ") and t.endswith("esc to cancel"))


def parse_permission(screen):
    """A tool permission prompt: a question line ending in "?", numbered options with one cursor, then the
    "Esc to cancel" footer. The body is what sits between the dialog's top rule and the question. -> dict | None"""
    lines = (screen or "").splitlines()
    feet = [i for i, l in enumerate(lines) if _perm_footer(l)]
    if not feet:
        return None
    f = feet[-1]
    i = f - 1
    while i >= 0 and not lines[i].strip():
        i -= 1
    opts = []
    while i >= 0 and _PERM_OPT_RE.match(lines[i]):
        opts.insert(0, _PERM_OPT_RE.match(lines[i]))
        i -= 1
    if not 2 <= len(opts) <= 5 or i < 0:
        return None
    title = lines[i].strip()
    if not title.endswith("?") or [int(m.group(2)) for m in opts] != list(range(1, len(opts) + 1)):
        return None
    cursor = [k for k, m in enumerate(opts) if m.group(1) == "❯ "]
    if len(cursor) != 1:
        return None
    top = next((j for j in range(i - 1, -1, -1) if lines[j].startswith("─") and set(lines[j].strip()) == {"─"}), None)
    if top is None or i - top > 40:
        return None
    body = []
    for l in lines[top + 1:i]:
        t = l.strip()
        if not t or set(t) <= set("╌─"):
            continue
        q = _QUOTE_RE.match(t)
        body.append((q.group(1) if q else t).rstrip())
    return {"kind": "permission", "title": title, "body": "\n".join(body[-14:]),
            "options": [m.group(3) for m in opts], "cursor": cursor[0], "raw": []}


# ---- question forms (several questions with tabs, multi-select, the submit page). Claude Code has two layouts:
# old  "←  ☒ A  ☐ B  ✔ Submit  →", options at column 0, a "Chat about this" item under a rule
# new  "  Ask  A ✔   B   Submit" or "  Ask · A", everything indented by two, "Type something else" last
_NEW_FOOT_RE = re.compile(r"\A↑/↓ to navigate · (?:←/→ to switch · )?"
                          r"(?:enter to select|space to toggle|enter to confirm) · esc to cancel\Z")
_NEW_ONE_RE = re.compile(r"\A  Ask · (\S.*?)\s*\Z")
_NEW_TABS_RE = re.compile(r"\A  Ask  (\S.*\S)   Submit\s*\Z")
_MULTI_RE = re.compile(r"\A\[([ ✔])\] (\S.*)\Z")
_MULTI_END_RE = re.compile(r"\A(?:❯ |  )   (?:Next|Submit)\Z")
_SUBMIT = ["Submit answers", "Cancel"]


def _form_head(line):
    """-> (new layout, [(tab title, answered)], has tabs) or None."""
    m = _NEW_ONE_RE.match(line)
    if m:
        return True, [(m.group(1), False)], False
    m = _NEW_TABS_RE.match(line)
    if m:
        return True, [(t[:-2], True) if t.endswith(" ✔") else (t, False) for t in m.group(1).split("   ")], True
    m = _TABS_RE.match(line)
    if not m:
        return None
    tabs = [_TAB_RE.match(t) for t in re.split(r"\s{2,}", m.group(1))]
    if len(tabs) < 2 or not all(tabs) or (tabs[-1].group(1), tabs[-1].group(2)) != ("✔", "Submit") \
            or any(t.group(1) == "✔" for t in tabs[:-1]):
        return None
    return False, [(t.group(2), t.group(1) == "☒") for t in tabs[:-1]], True


def parse_form(screen):
    """The question form at the bottom of the screen, else None (anything not recognised whole is None).

    kind "question": a digit answers it. kind "multi": digits toggle ("checked": ticked options), then the
    "done" keys leave it. kind "submit": the last page, a digit picks Submit answers or Cancel.
    "tabs": the titles of all the form's questions, the same on each of its pages."""
    lines = [l.rstrip() for l in (screen or "").splitlines()]
    while lines and not lines[-1]:
        lines.pop()
    h = next((i for i in range(len(lines) - 1, 0, -1)
              if _form_head(lines[i]) and lines[i - 1] and set(lines[i - 1]) == {"─"}), None)
    if h is None:
        return None
    new, tabs, tabbed = _form_head(lines[h])
    whole = {"tabs": [t for t, _ in tabs]} if tabbed else {}
    block = lines[h + 1:]
    # below a full-width rule of the old layout there may be one more rule, the dialog's own bottom edge
    while block and (not block[-1] or set(block[-1]) == {"─"}):
        block.pop()
    foot = bool(block) and bool(_NEW_FOOT_RE.match(block[-1].strip()) if new else block[-1].strip() in _FOOTERS)
    if foot:
        block.pop()
    elif new:
        return None
    if new:
        if any(l and not l.startswith("  ") for l in block):
            return None
        block = [l[2:] for l in block]
    k = next((i for i, l in enumerate(block) if _OPT_RE.match(l)), None)
    if k is None:
        return None
    body, rest = [l for l in block[:k] if l], block[k:]
    opts, cursors, rules, ended = [], 0, 0, False
    for l in rest:
        m = _OPT_RE.match(l)
        if m:
            if int(m.group(2)) != len(opts) + 1:
                return None
            cursors += m.group(1) == "❯ "
            opts.append((m.group(3), rules))
        elif _MULTI_END_RE.match(l) and opts and _MULTI_RE.match(opts[-1][0]) and not ended:
            ended = True
            cursors += l.startswith("❯")
        elif l and set(l) == {"─"}:
            rules += 1
        elif l and not (_DESC_RE.match(l) or re.match(r"\A {9}\S", l)):
            return None
    if not body or cursors != 1:
        return None
    labels = [l for l, _ in opts]
    if labels == _SUBMIT:
        if not tabbed or foot != new or rules:
            return None
        if body[0] == "Review your answers":
            body = body[1:]
        return {"kind": "submit", "title": "Submit your answers?", "body": "\n".join(l.strip() for l in body),
                "options": labels, "raw": [], **whole}
    if not foot or any(l.startswith(" ") for l in body):
        return None
    if not new:  # the old layout's last item, alone under its rule
        if rules != 1 or opts[-1] != (_EXTRA[1], 1) or any(r for _, r in opts[:-1]):
            return None
        labels.pop()
    elif rules:
        return None
    extra = "Type something else" if new else "Type something"
    ticks = [_MULTI_RE.match(l) for l in labels]
    multi = all(ticks)
    if multi != any(ticks) or multi != ended:
        return None
    if multi:
        labels = [t.group(2) for t in ticks]
    elif not new:
        extra += "."
    last = labels.pop() if labels else None
    if last != extra or not 1 <= len(labels) <= 9:
        return None
    if not multi:
        labels = [l[:-2] if l.endswith(" ✔") else l for l in labels]  # an answer given before
    if any("  " in l or any(c in l for c in _GLYPHS) for l in labels):
        return None
    checked = [i for i, t in enumerate(ticks[:len(labels)]) if t.group(1) == "✔"] if multi else []
    # The strip does not say which tab is shown: it is the first open one, unless this question is answered already.
    title = next((t for t, answered in tabs if not answered), "")
    if tabbed and checked:
        title = ""
    q = [_QUOTE_RE.match(l) for l in body]
    out = {"kind": "multi" if multi else "question", "title": title,
           "body": "\n".join((m.group(1) if m else l).rstrip() for m, l in zip(q, body)), "options": labels, "raw": [], **whole}
    if multi:
        # right goes to the next tab; with no tabs it only moves to the Submit row, which takes an enter
        out.update(checked=checked, done=["right"] if tabbed else ["right", "enter"])
    return out


def parse_blocked(screen):
    """Recognise the recorded single-choice question screen and tool permission prompts; all else is unknown."""
    perm = parse_permission(screen)
    if perm:
        return perm
    form = parse_form(screen)
    if form:
        return form
    bad = _unknown(screen)
    lines = (screen or "").splitlines()
    heads = [i for i, l in enumerate(lines) if _header_title(l) is not None]
    feet = [i for i, l in enumerate(lines) if l.strip() in _FOOTERS]
    if len(heads) != 1 or len(feet) != 1 or feet[0] < heads[0]:
        return bad
    h, f = heads[0], feet[0]
    title = _header_title(lines[h])
    if any(c in title for c in _GLYPHS + "→←") or "  " in title:
        return bad
    i, body = h + 1, []
    while i < f and not _OPT_RE.match(lines[i]):
        if lines[i].strip():
            if lines[i][0] == " " or lines[i].startswith("─"):
                return bad
            q = _QUOTE_RE.match(lines[i])
            body.append((q.group(1) if q else lines[i]).rstrip())
        i += 1
    opts, cursors, rules = [], 0, 0
    for l in lines[i:f]:
        m = _OPT_RE.match(l)
        if m:
            if rules > 1:
                return bad
            cursors += m.group(1) == "❯ "
            opts.append((int(m.group(2)), m.group(3), rules))
        elif l.startswith("─"):
            if set(l.strip()) != {"─"}:
                return bad
            rules += 1
        elif l.strip() and not _DESC_RE.match(l):
            return bad
    if not body or cursors != 1 or rules != 1:
        return bad
    if [n for n, _, _ in opts] != list(range(1, len(opts) + 1)):
        return bad
    labels = [(l, r) for _, l, r in opts]
    if any("  " in l for l, _ in labels):
        return bad          # description glued onto a label
    if any(c in l for l, _ in labels for c in _GLYPHS) or any("[ ]" in l or "[x]" in l for l, _ in labels):
        return bad
    if len(labels) < 3 or labels[-2] != (_EXTRA[0], 0) or labels[-1] != (_EXTRA[1], 1):
        return bad
    user = [l for l, r in labels[:-2]]
    if not 1 <= len(user) <= 9 or any(r != 0 for _, r in labels[:-1]):
        return bad
    return {"kind": "question", "title": title, "body": "\n".join(body), "options": user, "raw": []}


def _cap(lines, n=TAIL_LINES):
    return [l.rstrip()[:TAIL_WIDTH] for l in lines][-n:]


def screen_tail(screen, n=TAIL_LINES):
    """Output lines Claude Code shows under the last running tool call (after the ⎿ marker)."""
    lines = (screen or "").splitlines()
    start = next((i for i in range(len(lines) - 1, -1, -1) if lines[i].lstrip().startswith("⎿")), None)
    if start is None or start == 0 or not re.match(r"\A●\s+\w+\(", lines[start - 1]):
        return []
    out = [lines[start].lstrip()[1:].strip()]
    for l in lines[start + 1:]:
        s = l.strip()
        if not l.startswith("     ") or s.startswith("…") or re.match(r"\+\d+ lines?", s):
            break
        out.append(s)
    return _cap([x for x in out if x], n)


_RUN_MARK = re.compile(r"\A\s*⎿\s+\$ ")
_RUN_COUNT = re.compile(r"\(\s*(?:\d+h\s*)?(?:\d+m\s*)?\d+s\s*·\s*(\d+) lines?\s*\)")


def screen_count(screen):
    """Live output line count of the last running foreground command on screen, else None.

    The running block starts at the last `⎿  $ <command>` line and ends at a blank line or a rule;
    its suffix reads `(5s · 6 lines)` / `(1s · 1 line)` / `(1m 5s · 120 lines)` (`(3s)` before any output)."""
    lines = (screen or "").splitlines()
    start = next((i for i in range(len(lines) - 1, -1, -1) if _RUN_MARK.match(lines[i])), None)
    if start is None:
        return None
    block = []
    for l in lines[start:]:
        if not l.strip() or _RULE.match(l):
            break
        block.append(l)
    found = _RUN_COUNT.findall("\n".join(block))
    return int(found[-1]) if found else None


def file_tail(path, n=TAIL_LINES):
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 8192))
            data = f.read().decode("utf-8", "replace")
    except OSError:
        return []
    return _cap([l for l in data.splitlines() if l.strip()], n)


def _safe_hc(hc, args):
    try:
        out = hc(args)
    except Exception:  # noqa: BLE001 - tails must never raise
        return ""
    return out if isinstance(out, str) else ""


_SPIN_WORK = re.compile(r"\A[✻✽✶✳✢]\s+[^\s…]+…")
_SPIN_WEAK = re.compile(r"\A[·*]\s+[^\s…]+…")
_SPIN_SUFFIX = re.compile(r"\(\d+s|esc to interrupt")
_SPIN_ANY = re.compile(r"\A[✻✽✶✳✢]")
_TOOL_LINE = re.compile(r"\A[A-Z][A-Za-z0-9_]*(\(.*)?\Z")
PEEK_DEADLINE = 6.0


def _clean_spinner(t):
    m = re.search(r"\s*\(([^)]*)\)\s*\Z", t)
    if not m:
        return t
    keep = [p for p in m.group(1).split(" · ")
            if "esc to interrupt" not in p and not p.strip().startswith("ctrl+")]
    return t[:m.start()] + (" (" + " · ".join(keep) + ")" if keep else "")


def _is_working(t):
    return bool(_SPIN_WORK.match(t) or (_SPIN_WEAK.match(t) and _SPIN_SUFFIX.search(t)))
_HINT = re.compile(r"\s*\(ctrl\+[or][^)]*\)")
PEEK_LINE_MAX = 160


def parse_activity(screen):
    """Spinner line and recent tool-activity lines of a Claude Code screen (input box excluded)."""
    lines = (screen or "").splitlines()
    cut = next((i for i in range(len(lines) - 1, -1, -1) if lines[i].lstrip().startswith("❯")), None)
    if cut is None:
        cut = len(lines)
        while cut and (not lines[cut - 1].strip() or lines[cut - 1].lstrip().startswith(("─", "⏵"))):
            cut -= 1
    while cut and (not lines[cut - 1].strip() or lines[cut - 1].lstrip().startswith("─")):
        cut -= 1
    body = lines[:cut]
    spin_i, spinner = None, None
    for i in range(len(body) - 1, -1, -1):
        t = body[i].strip()
        if _is_working(t):
            spin_i = i
            spinner = _clean_spinner(t)[:PEEK_LINE_MAX]
            break
        if _SPIN_ANY.match(t):
            break  # a finished spinner line: nothing is working
    above = body[:spin_i] if spin_i is not None else body
    groups = []
    for i, l in enumerate(above):
        t = l.strip()
        if t.startswith(("⏺", "●")):
            head = _HINT.sub("", t[1:]).strip()
            if not (_TOOL_LINE.match(head) or head.endswith("…")):
                continue  # prose reply, not an activity entry
            groups.append([head[:PEEK_LINE_MAX]])
            nxt = above[i + 1].strip() if i + 1 < len(above) else ""
            if nxt.startswith("⎿"):
                groups[-1].append("  " + _HINT.sub("", nxt[1:]).strip()[:PEEK_LINE_MAX])
    return {"spinner": spinner, "lines": [x for g in groups[-3:] for x in g]}


# ---------------------------------------------------------------- slash commands

CMD_DESC_MAX = 120
CMD_MAX = 300


def _frontmatter(text):
    """({key: value}, body) for a leading ---/--- block; values may be quoted or >/| folded."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    fm, i = {}, 1
    while i < len(lines) and lines[i].strip() != "---":
        m = re.match(r"\A([A-Za-z_-]+):\s*(.*)\Z", lines[i])
        i += 1
        if not m:
            continue
        k, v = m.group(1), m.group(2).strip()
        if v in (">", "|", ">-", "|-", ">+", "|+"):
            parts = []
            while i < len(lines) and lines[i].strip() != "---" and (not lines[i].strip() or lines[i][:1] in " \t"):
                parts.append(lines[i].strip())
                i += 1
            v = " ".join(x for x in parts if x)
        fm[k] = v.strip("\"'")
    return fm, "\n".join(lines[i + 1:])


def _cmd_entry(path, name, src):
    try:
        text = Path(path).read_text(encoding="utf-8", errors="replace")[:20000]
    except OSError:
        return None
    fm, body = _frontmatter(text)
    if fm.get("user-invocable", "").lower() == "false":
        return None
    desc = fm.get("description") or next((l.strip() for l in body.splitlines() if l.strip()), "")
    return {"name": fm.get("name") or name if src == "skill" else name,
            "desc": _one_line(desc, CMD_DESC_MAX), "src": src}


def _enabled_plugins(home):
    """[(plugin name, installPath)] of enabled, installed plugins."""
    try:
        enabled = json.loads((home / ".claude" / "settings.json").read_text()).get("enabledPlugins") or {}
        inst = json.loads((home / ".claude" / "plugins" / "installed_plugins.json").read_text()).get("plugins") or {}
    except (OSError, ValueError, AttributeError):
        return []
    out = []
    for key, on in enabled.items():
        for rec in (inst.get(key) or [])[:1]:
            if on is True and isinstance(rec, dict) and rec.get("installPath"):
                out.append((key.split("@")[0], Path(rec["installPath"])))
    return out


def _scan_cmds(root, src, prefix=""):
    out = []
    if root.is_dir():
        for f in sorted(root.rglob("*.md")):
            out.append((f, prefix + f.relative_to(root).with_suffix("").as_posix().replace("/", ":"), src))
    return out


def _scan_skills(root, src, prefix=""):
    out = []
    if root.is_dir():
        for f in sorted(root.glob("*/SKILL.md")):
            out.append((f, prefix + f.parent.name, src))
    return out


def _entries(sources):
    out = []
    for path, name, src in sources:
        e = _cmd_entry(path, name, src)
        if e:
            out.append(e)
    return out


def _shared_commands(home):
    """User-level commands, user skills and enabled-plugin entries: scanned once per call."""
    plug = []
    for pname, root in _enabled_plugins(home):
        plug += _scan_cmds(root / "commands", "plugin", pname + ":") + _scan_skills(root / "skills", "plugin", pname + ":")
    return (_entries(_scan_cmds(home / ".claude" / "commands", "user")),
            _entries(_scan_skills(home / ".claude" / "skills", "skill")), _entries(plug))


def _merge_commands(project_cmds, user_cmds, project_skills, user_skills, plugins):
    seen, out = set(), []
    for e in project_cmds + user_cmds + project_skills + user_skills + plugins:
        if e["name"] not in seen:
            seen.add(e["name"])
            out.append(e)
    return out[:CMD_MAX]


CMDS_DEADLINE = 3.0
CMDS_TTL = 30.0


def collect_commands(roster, home, children, d):
    """{addr: [{"name","desc","src"}]} for roster agents. Cached per cwd for CMDS_TTL seconds in
    <state dir>/commands_cache.json; stops after CMDS_DEADLINE (remaining agents are omitted)."""
    home = Path(home)
    t0, now = time.monotonic(), time.time()
    try:
        cache = json.loads((d / "commands_cache.json").read_text())
        cache = cache if isinstance(cache, dict) else {}
    except (OSError, ValueError):
        cache = {}
    shared, out, dirty = None, {}, False
    for a in roster:
        if time.monotonic() - t0 > CMDS_DEADLINE:
            break
        try:
            cwd = _session_cwd(a["pid"], home, children) or ""
            hit = cache.get(cwd)
            if not (isinstance(hit, dict) and isinstance(hit.get("list"), list)
                    and 0 <= now - hit.get("ts", 0) < CMDS_TTL):
                if shared is None:
                    shared = _shared_commands(home)
                pc = _entries(_scan_cmds(Path(cwd) / ".claude" / "commands", "project")) if cwd else []
                ps = _entries(_scan_skills(Path(cwd) / ".claude" / "skills", "skill")) if cwd else []
                hit = {"ts": now, "list": _merge_commands(pc, shared[0], ps, shared[1], shared[2])}
                cache[cwd] = hit
                dirty = True
            out[a["addr"]] = hit["list"]
        except Exception:  # noqa: BLE001 - commands are a nicety; never fail the poll
            continue
    if dirty:
        try:
            cache = {k: v for k, v in cache.items() if isinstance(v, dict) and now - v.get("ts", 0) < 3600}
            tmp = d / "commands_cache.json.tmp"
            tmp.write_text(json.dumps(cache, ensure_ascii=False))
            os.replace(tmp, d / "commands_cache.json")
        except OSError:
            pass
    return out


def _session_cwd(pid, home, children=pgrep_children):
    if pid is None:
        return None
    for q in [pid] + list(children(pid)):
        sess, _parked = _effective_session(q, home)
        if isinstance(sess, dict) and sess.get("cwd"):
            return sess["cwd"]
    return None


_RULE = re.compile(r"\A\s*[▔─]{5,}\s*\Z")
_PICK_FOOTER = re.compile(r"esc to cancel|\benter to\b", re.I)
_NUMBERED = re.compile(r"\A\d+\.\s")
PICKER_ITEMS_MAX = 100


def _desc(header_lines):
    """Lines after the title, de-indented, with line breaks (and single blank separators) kept.
    The "│ " quote prefix is left as-is."""
    lines = [l.strip() for l in header_lines]
    while lines and not lines[0]:
        lines.pop(0)
    lines = lines[1:]  # the title
    out = []
    for l in lines:
        if l or (out and out[-1]):
            out.append(l)
    while out and not out[-1]:
        out.pop()
    return "\n".join(out)


def parse_picker(screen):
    """A Claude Code picker (/rewind, /resume, numbered menus) at the bottom of the screen, else None.

    -> {"title","desc","items":[{"text","sub","selected"}],"footer"}. A picker is the block after the
    last ▔/─ rule whose last line mentions "Esc to cancel"/"Enter to" and that has a ❯ marker."""
    lines = (screen or "").splitlines()
    rule = next((i for i in range(len(lines) - 1, -1, -1) if _RULE.match(lines[i])), None)
    if rule is None:
        return None
    block = [l.rstrip() for l in lines[rule + 1:]]
    while block and not block[-1].strip():
        block.pop()
    if not block:
        return None
    if len(block) >= 3 and _PICK_FOOTER.search(block[-1]) and not block[-1].lstrip().startswith("❯"):
        footer, body = block[-1].strip(), block[:-1]
    else:  # footer-less menu: must end in a run of numbered options with exactly one ❯
        opts = []
        for l in reversed(block):
            if not l.strip():
                break
            if not _NUMBERED.match(re.sub(r"\A\s*❯?\s*", "", l)):
                break
            opts.append(l)
        if len(opts) < 2 or sum(l.lstrip().startswith("❯") for l in opts) != 1:
            return None
        footer, body = "", block

    def indent(l): return len(l) - len(l.lstrip())
    def is_item(l): return l.strip() and (l.lstrip().startswith("❯") or indent(l) >= 4)

    first = next((i for i, l in enumerate(body) if is_item(l)), None)
    if first is None or not any(l.lstrip().startswith("❯") for l in body):
        return None
    header = [l.strip() for l in body[:first] if l.strip()]
    groups, cur = [], []
    for l in body[first:] + [""]:
        if l.strip():
            cur.append(l)
        elif cur:
            groups.append(cur)
            cur = []
    items = []
    for g in groups:
        chunks = [[l] for l in g] if all(_NUMBERED.match(re.sub(r"\A\s*❯?\s*", "", l)) for l in g) else [g]
        for ch in chunks:
            sel = ch[0].lstrip().startswith("❯")
            text = re.sub(r"\A\s*❯?\s*", "", ch[0])[:200]
            items.append({"text": text, "sub": " ".join(x.strip() for x in ch[1:])[:200], "selected": sel})
    return {"title": header[0] if header else "", "desc": _desc(body[:first]),
            "items": items[:PICKER_ITEMS_MAX], "footer": footer}


def _blocked_key(b):
    # the submit page always has the same title and options: its answers tell one from the next
    extra = [b["body"]] if b["kind"] == "submit" else []
    return json.dumps([b["kind"], b["title"], b["options"], *extra], ensure_ascii=False)


def _utc_now():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


_BG_END_RE = re.compile(r"\A\[(?:exited with code (-?\d+)|killed)\]\Z")


def end_finished_bg(state, agent, addr, now_ts):
    """Background jobs whose output file ends with Claude Code's "[exited with code N]" / "[killed]" line are
    over: drop them and return their action_end events (no need to wait for the agent's notification)."""
    bo, bg, out = state.get("bg_open") or {}, state.get("bg") or {}, []
    for k in list(bo):
        tail = file_tail(bg[k], 1) if bg.get(k) else []
        m = _BG_END_RE.match(tail[-1].strip()) if tail else None
        if not m:
            continue
        e = bo.pop(k)
        bg.pop(k, None)
        out.append({"type": "action_end", "agent": agent, "addr": addr, "ts": now_ts, "id": k,
                    "status": "ok" if m.group(1) == "0" else "err", "ms": _ms(e["ts"], now_ts)})
    return out


def waiting_bg(state):
    """Background jobs still running after the agent's turn ended (nothing else open): Herdr calls that working,
    but the agent is waiting. 0 when the turn is open, unknown, or no job runs."""
    if state.get("turn_open") is not False or state.get("open"):
        return 0
    return len(state.get("bg_open") or {})


_TASK_OUT_RE = re.compile(r"/tasks/[^/]+\.output\Z")


def fg_output_file(pid, children, proc="/proc", skip=()):
    """The output file Claude Code gives the command it is running now: a child of the agent's process whose
    stdout is a ".../tasks/<id>.output" file (Linux /proc; elsewhere None). skip: background jobs' files."""
    if not pid:
        return None
    try:
        kids = children(pid)
    except Exception:  # noqa: BLE001
        return None
    for c in kids:
        try:
            link = os.readlink(os.path.join(proc, str(c), "fd", "1"))
        except OSError:
            continue
        if _TASK_OUT_RE.search(link) and link not in skip:
            return link
    return None


def _running_tails(running, a, fold_state, terminals, hc, children=None, proc="/proc"):
    """Fill tail/source for each running entry. Never raises."""
    screen = None
    bg = (fold_state or {}).get("bg", {})
    fg = [r for r in running if not r.get("bg") and r["id"] not in bg]
    fg_file = None
    if len(fg) == 1:  # one command in the foreground: the one file its process writes to
        fg_file = fg_output_file(a.get("pid"), children or pgrep_children, proc, skip=set(bg.values()))
    for r in running:
        try:
            tail, src = [], ""
            if r.get("bg"):  # a finished-call background job: only its own output file, never the screen
                if r["id"] in bg:
                    tail = file_tail(bg[r["id"]])
                    if tail:
                        r["tail"], r["source"] = tail, "file"
                continue
            if r["id"] in bg:
                tail, src = file_tail(bg[r["id"]]), "file"
            if not tail and re.search(r"\bhc run\b", r["label"]):
                kids = [t["address"] for t in terminals
                        if t.get("parent") == a["addr"] and t.get("agent") != "claude-code" and t.get("address")]
                if kids:
                    out = _safe_hc(hc, ["read", kids[-1], "--lines", "5"])
                    tail, src = _cap([l for l in out.splitlines() if l.strip()]), "terminal"
            if not tail and fg_file and r is fg[0]:
                tail, src = file_tail(fg_file), "file"
            if not tail:
                if screen is None:
                    screen = _safe_hc(hc, ["read", a["addr"], "--lines", "40"])
                tail, src = screen_tail(screen), "screen"
            if tail:
                r["tail"], r["source"] = tail, src
            else:
                n = screen_count(screen)
                if n is not None:
                    r["out_lines"] = n
        except Exception:  # noqa: BLE001
            pass


def poll(space, after, home, hc, children=pgrep_children, now=None, peek=None, cmds=False, picker=None):
    d = Path(home) / ".local" / "state" / "agent-map" / _slug(space)
    d.mkdir(parents=True, exist_ok=True)
    try:
        ls = json.loads(hc(["ls", "--json"]))
        roster = roster_from(ls, space)
    except (ValueError, OSError):
        ls, roster = None, []
    ls_ok = isinstance(ls, dict) and isinstance(ls.get("terminals"), list)
    terminals = [t for t in ls["terminals"] if isinstance(t, dict)] if ls_ok else []
    _fill_pids(roster, hc)
    names = {}
    for a in roster:
        names[a["name"]] = a["name"]
        names[a["addr"]] = a["name"]
    _socket_names(home, names)

    lock = open(d / "lock", "a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        locked = True
    except OSError:
        locked = False
    try:
        offs = _load_offsets(d)
        new_events, skipped = [], 0
        agents = []
        claimed = set()
        for a in roster:
            ent = offs["agents"].get(a["addr"])
            path = resolve_transcript(a["pid"], Path(home), children, keep=ent.get("path") if ent else None)
            if path is not None and str(path) in claimed:
                path = None  # another agent already reads this transcript in this poll
            elif path is not None:
                claimed.add(str(path))
            if locked and path is not None:
                sp = str(path)
                first = ent is None or ent.get("path") != sp
                switched = ent is not None and first
                if first:
                    ent = {"path": sp, "offset": _backfill_start(path), "fold": new_fold_state()}
                    offs["agents"][a["addr"]] = ent
                recs, ent["offset"], sk = read_new(path, ent["offset"])
                skipped += sk
                evs = fold(recs, ent["fold"], a["name"], a["addr"], names)
                if switched and not any(e["type"] == "reset" for e in evs):
                    new_events.append({"type": "reset", "agent": a["name"], "addr": a["addr"],
                                       "ts": _utc_now(), "reason": "new_session"})
                new_events.extend(evs[-BACKFILL_EVENTS:] if first else evs)
                new_events.extend(seed_usage(path, ent["fold"], a["name"], a["addr"]))
                seed_turn(path, ent["fold"])
            running = []
            if ent and path is not None and ent.get("path") == str(path):
                running = [{"id": o["id"], "label": o["label"], "since": o["ts"],
                            "tail": [], "source": ""} for o in ent["fold"]["open"].values()]
                now_ts = _utc_now()
                if locked:
                    new_events.extend(end_finished_bg(ent["fold"], a["name"], a["addr"], now_ts))
                bo = ent["fold"].get("bg_open") or {}
                for k in [k for k, v in bo.items() if _ms(v["ts"], now_ts) > BG_MAX_SECONDS * 1000]:
                    bo.pop(k)  # safety cap
                    (ent["fold"].get("bg") or {}).pop(k, None)
                running += [{"id": o["id"], "label": o["label"], "since": o["ts"], "tail": [], "source": "",
                             "bg": True, "kind": o["kind"]} for o in bo.values() if o["id"] not in ent["fold"]["open"]]
            blocked = None
            if a["status"] == "blocked":
                blocked = parse_blocked(_safe_hc(hc, ["read", a["addr"]]))
                seen = offs.setdefault("blocked", {})
                key = _blocked_key(blocked)
                old = seen.get(a["addr"])
                old = old.get("key") if isinstance(old, dict) else old
                if locked and old != key:
                    seen[a["addr"]] = {"key": key, "name": a["name"]}
                    new_events.append({"type": "blocked", "agent": a["name"], "addr": a["addr"],
                                       "ts": _utc_now(), "blocked": blocked})
            elif locked and a["addr"] in offs.get("blocked", {}):
                del offs["blocked"][a["addr"]]
                new_events.append({"type": "unblocked", "agent": a["name"], "addr": a["addr"], "ts": _utc_now()})
            if running:
                _running_tails(running, a, ent["fold"], terminals, hc, children)
            agents.append({"name": a["name"], "addr": a["addr"], "status": a["status"],
                           "parent": a["parent"], "transcript": str(path) if path else None,
                           "running": running, "blocked": blocked,
                           "waiting_bg": waiting_bg(ent["fold"]) if ent else 0})
        if locked and ls_ok:
            live = {a["addr"] for a in roster}
            for addr in [k for k in offs.get("blocked", {}) if k not in live]:
                old = offs["blocked"].pop(addr)
                name = old.get("name") if isinstance(old, dict) else None
                new_events.append({"type": "unblocked", "agent": name or addr, "addr": addr,
                                   "ts": _utc_now()})
        if locked:
            if new_events:
                with open(d / "events.jsonl", "a+b") as bf:
                    if bf.seek(0, 2) > 0:
                        bf.seek(-1, 2)
                        if bf.read(1) != b"\n":
                            bf.write(b"\n")
                with open(d / "events.jsonl", "a", encoding="utf-8") as f:
                    for e in new_events:
                        offs["seq"] += 1
                        e["seq"] = offs["seq"]
                        f.write(json.dumps(e, ensure_ascii=False) + "\n")
                ev = d / "events.jsonl"
                if ev.stat().st_size > ROTATE_BYTES:
                    os.replace(ev, d / "events.1.jsonl")
            tmp = d / "offsets.json.tmp"
            tmp.write_text(json.dumps(offs))
            os.replace(tmp, d / "offsets.json")
        out = {"version": VERSION, "seq": offs["seq"], "events": _replay(d, after),
               "agents": agents, "skipped": skipped}
        if cmds:
            out["commands"] = collect_commands(roster, home, children, d)
        if peek is not None:
            known = {a["addr"] for a in roster}
            out["peek"] = {}
            t0 = time.monotonic()
            for addr in dict.fromkeys(peek):
                if addr not in known:
                    continue
                if time.monotonic() - t0 > PEEK_DEADLINE:
                    break
                try:
                    out["peek"][addr] = parse_activity(_safe_hc(hc, ["read", addr, "--lines", "60"]))
                except Exception:  # noqa: BLE001 - one bad screen must not fail the poll
                    continue
        if picker:
            known = {a["addr"] for a in roster}
            out["picker"] = {}
            t0 = time.monotonic()
            for addr in dict.fromkeys(picker):
                if addr not in known:
                    continue
                if time.monotonic() - t0 > PEEK_DEADLINE:
                    break
                try:
                    out["picker"][addr] = parse_picker(_safe_hc(hc, ["read", addr, "--lines", "60"]))
                except Exception:  # noqa: BLE001
                    continue
        return out
    finally:
        lock.close()


def light_picker(space, addr, hc):
    """The cheap picker check: one `hc ls --json` (roster membership only) and one `hc read`.
    No fold, no transcripts, no state writes. -> {"version", "picker": {addr: parsed|None}}"""
    parsed = None
    try:
        ls = json.loads(hc(["ls", "--json"]))
        if any(a["addr"] == addr for a in roster_from(ls, space)):
            parsed = parse_picker(_safe_hc(hc, ["read", addr, "--lines", "60"]))
    except Exception:  # noqa: BLE001 - fail closed: no picker
        parsed = None
    return {"version": VERSION, "picker": {addr: parsed}}


def _hc_bin():
    # exec's PATH is minimal (no ~/.local/bin), so look there too.
    import shutil
    found = shutil.which("hc")
    if found:
        return found
    for d in (Path.home() / ".local" / "bin", Path("/usr/local/bin")):
        if (d / "hc").exists():
            return str(d / "hc")
    return "hc"


def _hc_cli(args):
    try:
        return subprocess.run([_hc_bin(), *args], capture_output=True, text=True,
                              timeout=HC_TIMEOUT).stdout
    except subprocess.TimeoutExpired:
        return ""  # fail closed: callers treat "" as no data


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("version")
    p = sub.add_parser("poll")
    p.add_argument("--space", required=True)
    p.add_argument("--after", type=int, default=0)
    p.add_argument("--peek", default=None)
    p.add_argument("--cmds", action="store_true")
    p.add_argument("--picker", action="append", default=[])
    q = sub.add_parser("picker")
    q.add_argument("--space", required=True)
    q.add_argument("addr")
    a = ap.parse_args(argv)
    if a.cmd == "version":
        print(VERSION)
    elif a.cmd == "picker":
        print(json.dumps(light_picker(a.space, a.addr, _hc_cli), ensure_ascii=False))
    else:
        print(json.dumps(poll(a.space, a.after, Path.home(), _hc_cli,
                                cmds=a.cmds,
                                picker=[x for v in a.picker for x in v.split(",") if x],
                                peek=None if a.peek is None else [x for x in a.peek.split(",") if x]), ensure_ascii=False))


if __name__ == "__main__":
    main()
