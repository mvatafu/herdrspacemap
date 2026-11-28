from agent_map_collector import parse_hc_sends, classify

def test_plain_double_quoted():
    assert parse_hc_sends('hc send bolt "done, not committed"') == [("bolt", "done, not committed")]

def test_after_cd_and_semicolon():
    assert parse_hc_sends('cd /repo; hc send bolt "ok"') == [("bolt", "ok")]

def test_single_quotes_and_escaped_quote():
    assert parse_hc_sends("hc send wasp 'it''s fine'") == [("wasp", "its fine")]
    assert parse_hc_sends('hc send wasp "say \\"hi\\""') == [("wasp", 'say "hi"')]

def test_two_sends_and_options():
    cmd = 'hc send --if idle helper1 "a" && hc send t7c "b" --wait'
    assert parse_hc_sends(cmd) == [("helper1", "a"), ("t7c", "b")]

def test_multiline_text_kept():
    assert parse_hc_sends('hc send bolt "line1\nline2"') == [("bolt", "line1\nline2")]

def test_heredoc_in_substitution_gives_its_body():
    cmd = "hc send bolt \"$(cat <<'EOF'\nline1\nline2\nEOF\n)\""
    assert parse_hc_sends(cmd) == [("bolt", "line1\nline2")]

def test_unparseable_is_dropped_or_literal_never_guessed():
    assert parse_hc_sends('hc send bolt "$(cat report.md)"') == [("bolt", "$(cat report.md)")]
    assert parse_hc_sends("hc send bolt <<'EOF'\nbody\nEOF") == []
    assert parse_hc_sends('echo "hc send bolt x"') == []
    assert parse_hc_sends('hc send') == []

def test_classify():
    assert classify("Read", {"file_path": "/r/a.py"}) == ("files", "Read /r/a.py")
    assert classify("Edit", {"file_path": "/r/a.py"})[0] == "files"
    assert classify("Bash", {"command": "pytest tests -q"}) == ("shell", "pytest tests -q")
    assert classify("Bash", {"command": "cd /r && cat a.py"})[0] == "files"
    assert classify("Bash", {"command": "curl https://x"})[0] == "web"
    assert classify("Bash", {"command": 'hc send bolt "x"'})[0] == "agent"
    assert classify("WebFetch", {"url": "https://x"})[0] == "web"
    assert classify("Agent", {"description": "review"})[0] == "agent"
    assert classify("Mystery", {})[0] == "other"
    assert len(classify("Bash", {"command": "x" * 5000})[1]) <= 200
    assert "\n" not in classify("Bash", {"command": "a\nb"})[1]

def test_unquoted_substitution_dropped():
    assert parse_hc_sends('hc send b $(cat f)') == []
    assert parse_hc_sends('hc send b `cat f`') == []
    assert parse_hc_sends('hc send b "$(cat f)"') == [("b", "$(cat f)")]
    assert parse_hc_sends('hc send a "x"; echo $(date)') == [("a", "x")]

def test_heredoc_body_not_parsed():
    assert parse_hc_sends('cat <<EOF\nhc send b "x"\nEOF') == []
    assert parse_hc_sends('cat <<EOF > f\nbody\nEOF\nhc send b "after"') == [("b", "after")]
    assert parse_hc_sends("cat <<-'EOF'\n\thc send b \"x\"\n\tEOF\nhc send c \"y\"") == [("c", "y")]
