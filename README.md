<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/hero/hero-dark.svg">
    <img alt="Herdr Space Map. All your Claude Code agents in one tab." src="docs/hero/hero-light.svg">
  </picture>
</h1>

**See every Claude Code agent in a Herdr space on one map, and talk to them from there.**<br>
No hooks. No agent restarts. Nothing runs while the tab is hidden.

[![GitHub stars](https://img.shields.io/github/stars/mvatafu/herdrspacemap?style=flat-square&color=e8743b)](https://github.com/mvatafu/herdrspacemap/stargazers)
[![License](https://img.shields.io/badge/license-Apache--2.0-555555?style=flat-square)](LICENSE)
[![Herdr mod](https://img.shields.io/badge/Herdr-mod-555555?style=flat-square)](#install)
[![Claude Code](https://img.shields.io/badge/agents-Claude%20Code-555555?style=flat-square)](#install)

[What it does](#what-it-does) · [Install](#install) · [Open the map](#open-the-map) · [How it works](#how-it-works) · [Privacy](#privacy) · [Develop](#develop)

<code>git clone https://github.com/mvatafu/herdrspacemap.git && cd herdrspacemap && ./scripts/install.sh</code>

<br><br>

<img src="docs/hero/demo.gif" width="900" alt="A coordinator asks a question that is answered from the map tab, hands work to three helpers, and reports back; then another agent is asked a question from the same tab.">

</div>

<br>

If you run several Claude Code agents at once in Herdr (one that plans, a few helpers, one for the UI…), you normally
jump between their tabs to see what each one is doing. Herdr Space Map puts them all in a single tab:

- a **map** with one circle per agent, so you see at a glance who is working, who is waiting, and who needs you
- a **chat** that shows what every agent said and did, in order, in one place
- a **message box** where you write to any agent, or answer its prompts, without leaving the tab

---

## What it does

<table>
<tr>
<td align="center" width="50%"><a href="docs/screenshots/map.png"><img src="docs/screenshots/map.png" alt="The map"></a><br><b>The map</b><br><sub>One circle per agent, helpers grouped under their lead, a dot travelling when one messages another.</sub></td>
<td align="center" width="50%"><a href="docs/screenshots/chat.png"><img src="docs/screenshots/chat.png" alt="The chat feed"></a><br><b>The chat</b><br><sub>Your conversation, agent-to-agent messages and tool steps in one ordered feed.</sub></td>
</tr>
<tr>
<td align="center" width="50%"><a href="docs/screenshots/answer.png"><img src="docs/screenshots/answer.png" alt="Answering a blocked agent"></a><br><b>Answer from the tab</b><br><sub>A question or permission prompt shows its options. Pick one, press Send answer.</sub></td>
<td align="center" width="50%"><a href="docs/screenshots/output.png"><img src="docs/screenshots/output.png" alt="Live command output"></a><br><b>Live command output</b><br><sub>Click the <code>&gt;_</code> badge to watch the command an agent is running.</sub></td>
</tr>
</table>

### On the map

- Every agent in the space gets a circle. Its colour shows its state: working, done, waiting for you, idle.
- Helpers are grouped in a box under the agent that leads them.
- A spinning ring goes around agents that are working right now.
- Small badges pop up next to an agent while it works: a plug for an MCP tool call, a page for reading or editing
  files, `>_` for a shell command. A number shows how many happened in the last few seconds. A red ✕ means a command
  failed.
- An hourglass shows an agent that is waiting on other agents or on background jobs, and says which.
- When one agent sends a message to another, a dot travels along the line between them.
- Click the `>_` badge to see the live output of the command that agent is running.
- Drag the background to move, Cmd/Ctrl + scroll or pinch to zoom, double-click to reset. Drag an agent to place it
  yourself. Buttons in the corner switch between map-beside-chat and map-above-chat, and hide the legend.

### In the chat

- Your messages and the agents' replies, rendered as formatted text.
- Messages between agents, as their own coloured cards (click to read the full message).
- What each agent did (ran a command, read a file, called a tool), grouped into a short "N steps" line you can open.
- An agent's notes to itself between steps, shown muted so they don't drown the conversation.
- Shell output: click a command to see its last lines, or the whole output.
- Filters at the top: everything, only your chat, or only one agent.
- Each agent's model and how full its context is.
- When an agent asks a question or needs permission, the options show up in the chat. Pick one, then press
  **Send answer**.
- Clear or compact one agent's conversation, or clear all of them, each behind a two-click confirm.

### The message box

- Type `@name` to choose an agent, or `@all` to write to all of them. Tab cycles through agents.
- `/command` sends a Claude Code slash command, with autocomplete. `!command` runs a shell command in that agent's
  folder.
- Enter sends. Option+Enter or Shift+Enter starts a new line.
- Nothing is ever typed into an agent unless you press Enter or **Send answer** yourself.

## Install

```bash
git clone https://github.com/mvatafu/herdrspacemap.git
cd herdrspacemap
./scripts/install.sh
```

This links the mod into `~/.config/herdr-app/mods/agent-map`.

<details>
<summary><b>Requirements</b></summary>

- The **Herdr desktop app** (`herdr-app`), with mods enabled.
- Your agents are **Claude Code** sessions inside a Herdr space.
- On the machine where the agents run (your Mac or a remote machine connected to Herdr): `python3` and Herdr's `hc`
  command.
- On your Mac: `node` (used once to build the mod).

</details>

<details>
<summary><b>Updating</b></summary>

```bash
git pull
./scripts/install.sh
```

Then close the map tab and open it again. An open tab keeps the code it was opened with.

</details>

## Open the map

```bash
herdr-app do tab.new '{"name":"map","mod":"agent-map","props":{"space":"My Space"}}'
```

- `space` is the name of the Herdr space whose agents you want to see.
- If the agents run on a remote machine, add its Herdr machine name:
  `"props":{"space":"My Space","machine":"my-server"}`.
- Keep one map tab per space.

You can also bind it to a key in `~/.config/herdr-app/keys.json` through your own tabs mod.

## How it works

```
   Your Mac (Herdr app)                         The machine where your agents run
 ┌────────────────────────┐                    ┌──────────────────────────────────┐
 │  Map tab (this mod)    │ ── every ~2 s ──▶  │  collector (one small Python     │
 │  draws the map + chat  │ ◀── what's new ──  │  script) reads the agents' chat  │
 └────────────────────────┘                    │  logs and reports what changed   │
                                               └──────────────────────────────────┘
```

1. Claude Code already writes a log of every conversation to disk. The map reads those logs. You don't change your
   agents, install hooks, or restart anything.
2. The map tab asks a small Python script (the *collector*) "what's new?" about every two seconds. The script reads
   only the new part of each log and answers with a short list of events: "agent A replied", "agent B ran `npm test`",
   "agent A sent a message to agent B".
3. The map turns those events into the circles, lines, and chat you see.
4. When you send a message, the map uses Herdr's own `hc send` / `hc keys`, exactly as if you had typed it in that
   agent's tab.

The collector copies itself onto the agents' machine the first time, and updates itself when you update the mod. It
does not run in the background: it only runs while the map tab is open and asking. When the tab is hidden, nothing
runs.

## Privacy

Everything stays between your Mac and your own machines. The map sends nothing to any outside service. The collector
keeps its small state (read positions and recent events) in `~/.local/state/agent-map/<space>/` on the agents'
machine.

## Limits

- Claude Code agents only (it reads Claude Code's log format).
- Events show up about 2 seconds after they happen.
- Only recent history is shown when you first open the tab.

## Develop

```bash
npm test                                         # mod logic tests (node --test)
python3 -m pytest collector/tests -q             # collector tests
node scripts/embed.mjs                           # rebuild mod/collector_text.js after editing the collector
herdr-app check ~/.config/herdr-app/mods/agent-map
```

See [CLAUDE.md](CLAUDE.md) for how the code is organised.

## License

Apache 2.0, see [LICENSE](LICENSE). The file, terminal, plug and hourglass icons in `mod/icons/` follow the style of
[Lucide](https://lucide.dev) (ISC license).
