# CLAUDE.md

Guide for coding agents working on Herdr Space Map: a Herdr desktop-app mod that draws one Herdr space's Claude Code
agents as a map plus a chat feed, and lets the person message and answer them.

## Layout

- `collector/agent_map_collector.py`: Python 3, **standard library only**. Runs on the machine where the agents run.
  It is not a daemon. The mod runs it once per poll (`poll --space S --after SEQ`), and it prints JSON and exits.
  - It finds the space's agents with `hc ls --json`. A terminal belongs to space S when its `where` label starts with
    `S / ` and `agent == "claude-code"`.
  - It maps each terminal to its transcript: `foreground.pid` → `~/.claude/sessions/<pid>.json` → `~/.claude/projects/<slug>/<sessionId>.jsonl`.
  - It tails only the new bytes of each transcript and folds records into events (`fold()`), such as `user_msg`, `reply`,
    `a2a`, `note_in`, `action`, `reset` and `rewind`.
  - State lives in `~/.local/state/agent-map/<space>/` (`offsets.json`, `events.jsonl` rotated at 2 MB, a lock).
  - Other subcommands: `version`, `picker` (parses a blocked agent's question screen).
- `mod/`: the Herdr mod (`mod.json`, entry `main.js`).
  - `mod/logic/*.js`: **pure** modules with no host imports, each with a `*.test.js`. Store, steps grouping, filters,
    send planning, picker, activity badges, etc. Put new logic here and test it.
  - `mod/ui/*.js`: gpui-kit rendering (map, feed, composer, popup, blocked, palette). Not unit-tested.
  - `mod/icons/*.svg`: one-colour icons, loaded as `svg("mods/agent-map/icons/<name>.svg")` (paths resolve against the
    app root) and tinted with `.text_color()`.
  - `mod/collector_text.js`: **generated and gitignored**. `scripts/embed.mjs` base64-embeds the collector with its
    `VERSION`. On startup the mod compares versions and rewrites the collector on the target machine when they differ.
- `scripts/install.sh`: embeds, then symlinks `mod/` to `~/.config/herdr-app/mods/agent-map`.

## Commands

```bash
npm test                                   # node --test mod/logic/*.test.js
python3 -m pytest collector/tests -q       # collector tests (fixtures in collector/fixtures, invented content)
node scripts/embed.mjs                     # after any collector change
herdr-app check ~/.config/herdr-app/mods/agent-map   # must pass after every mod change
```

## Rules

- **Bump `VERSION`** in the collector (and the assertion in `collector/tests/test_poll.py`) on every collector change,
  then re-embed. Otherwise the remote copy is never updated.
- The map must **never type into an agent on its own**. Input reaches an agent only from the person's Enter or
  Send answer (`hc send` / `hc keys`).
- No hooks or settings installed into the agents' Claude Code. Agents must not need a restart.
- Nothing may run while the tab is hidden: no polling, no redraw timers, no process left on the server.
- The collector must not use third-party packages.
- Write tests first for logic changes (TDD). Keep host-dependent code thin.
- Fixtures and tests use invented content only. Never commit real transcripts, hostnames, usernames, paths, or tokens.
- gpui-kit has no `setTimeout`, no HTML/CSS. Animate with `.loop`, `.spin`, `.transition`. The mod API types are in
  `~/.config/herdr-app/` (`gpui-kit.d.ts`, `herdr.d.ts`, `AGENTS.md`), which are not in this repo.
- `ScrollHandle` only has `scroll_to_item(index)`. The feed follows the bottom with a 0-height `feed-end` row.

## Trying a change live

After editing, close the existing map tab and open a new one (open tabs keep the old code):

```bash
herdr-app do tab.new '{"name":"map","mod":"agent-map","props":{"space":"<space>","machine":"<machine or omit>"}}'
```

`herdr-app shot out.png` takes a screenshot for checking the result.
