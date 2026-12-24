# 19. Agent skills

An agent skill is a Markdown file (`SKILL.md`) that a coding agent reads when a
task fits it. The Plota skills teach an agent to draw diagrams, decks and
charts with Plota in as few calls as possible, and to hand you back files you
can open and edit.

You do not need a token or an account for the skills. They work with the
offline `plota` command line ([chapter 14](14-cli.md)), and with the hosted MCP
server when you connect it ([chapter 15](15-mcp-server.md)).

## Install the skill into your agents

One command finds the coding agents on your machine and installs the `plota`
skill into each one:

```bash
npx -y @plota/cli skill install --dry-run   # see what it would write, write nothing
npx -y @plota/cli skill install             # write it
```

It prints one line per agent: the agent, the file, and whether it was written,
left unchanged (the file already holds the same text) or shared (two agents read
the same file). Run it again at any time; it only rewrites files whose text has
changed, so this is also how you update the skill after a new release.

### Which agents

| Agent | `--agent` | Skill file (user-wide) | With `--project` |
|---|---|---|---|
| Claude Code | `claude-code` | `~/.claude/skills/plota/SKILL.md` | `.claude/skills/plota/SKILL.md` |
| Grok Build (formerly Cursor) | `cursor` (or `grok-build`) | `~/.cursor/skills/plota/SKILL.md` | `.cursor/skills/plota/SKILL.md` |
| GitHub Copilot (VS Code, CLI) | `copilot` | `~/.copilot/skills/plota/SKILL.md` | `.github/skills/plota/SKILL.md` |
| Codex | `codex` | `~/.agents/skills/plota/SKILL.md` | `.agents/skills/plota/SKILL.md` |
| Gemini CLI | `gemini` | `~/.gemini/skills/plota/SKILL.md` | `.gemini/skills/plota/SKILL.md` |
| Antigravity | `antigravity` | `~/.gemini/config/skills/plota/SKILL.md` | `.agents/skills/plota/SKILL.md` |
| opencode | `opencode` | `~/.config/opencode/skills/plota/SKILL.md` | `.opencode/skills/plota/SKILL.md` |
| Windsurf | `windsurf` | `~/.codeium/windsurf/skills/plota/SKILL.md` | `.windsurf/skills/plota/SKILL.md` |
| Devin Desktop / Devin CLI | `devin` (or `devin-desktop`) | `~/.config/devin/skills/plota/SKILL.md` | `.devin/skills/plota/SKILL.md` |
| Any agent that reads `AGENTS.md` | `agents-md` | — | a marked block in `AGENTS.md` |

Without `--agent`, the command installs for every agent it finds: it looks for
each agent's folder in your home folder (`~/.claude`, `~/.codex`, `~/.cursor`,
`~/.copilot`, …). If it finds none, it says so and asks you to name one.

Claude Desktop and claude.ai need nothing installed: the hosted MCP connector
serves its own skills.

### Options

| Option | What it does |
|---|---|
| `--agent a,b` | Only these agents. `all` means every agent in the table; `auto` (the default) means the ones found on this machine |
| `--project` | Write into the current repository instead of your home folder, so the skill travels with the code. It also adds the `AGENTS.md` block |
| `--mcp` | Also add the hosted Plota MCP server to each agent's own config (needs `PLOTA_TOKEN`; see [chapter 15](15-mcp-server.md#getting-started-with-agents)) |
| `--mcp --local` | Add a local MCP server (stdio) instead of the hosted one |
| `--dry-run` | Show every file it would write, and write nothing |

```bash
npx -y @plota/cli skill install --agent cursor,copilot --project
npx -y @plota/cli skill install --agent claude-code,cursor --mcp
npx -y @plota/cli skill print            # print the skill to the terminal
```

The `AGENTS.md` block sits between `<!-- plota:start -->` and
`<!-- plota:end -->`. Running the command again replaces only that block; the
rest of the file is kept.

## The skills

`skill install` writes the `plota` skill. It is the starting point: it tells
the agent when to use the MCP tools and when the CLI, to build each diagram in
one call, and which of the other skills to read for the job.

| Skill | For |
|---|---|
| `plota` | The starting point: MCP or CLI, the one-call rule, how to hand back files, which skill to read next |
| `plota-diagramming` | Any diagram: Mermaid of every supported type, flowcharts, cloud architecture, sequence, ERD, state, class, C4, mind maps, timelines |
| `plota-aws-architecture-export` | An AWS (or Azure / GCP) architecture in one call, with real service icons, notes and badges, exported in the same call |
| `plota-presentation` | Slide decks: storyline, layouts, themes, brand kits, your PowerPoint template, speaker notes, and 12 tested deck recipes. See [Presentations](17-presentations.md) |
| `plota-charts` | Data charts: 20 types, presets, annotations and animation. See [Data charts](18-charts.md) |
| `plota-repo-architecture` | A whole repository drawn as its evidence-cited diagram set. See [Repository to architecture](20-repo-architecture.md) |
| `plota-vision-import` | A photo or screenshot of a diagram turned into an editable one |

### Where to get each one

- **Over MCP** the server serves its six specialised skills as `skill://<name>`
  resources; a connected agent reads them when it needs them.
- **On the web** each skill is plain Markdown at
  `https://plota.live/skills/<name>.md`, for example
  `https://plota.live/skills/plota-charts.md`.
- **As a folder** each skill, with its reference files, is a .zip at
  `https://plota.live/skills/<name>.zip`. Unzip it into an agent's skills
  folder (for example `~/.claude/skills/`), or upload the .zip in claude.ai.
- **The index** [plota.live/skills/index.json](https://plota.live/skills/index.json)
  lists every skill and its files.

## llms.txt for agents that read the web

Two plain-text files describe Plota for any agent:

- [plota.live/llms.txt](https://plota.live/llms.txt) — what Plota is in one
  page, with links to every skill, the setup page and this guide.
- [plota.live/llms-full.txt](https://plota.live/llms-full.txt) — everything in
  one file: setup for every agent, the MCP rules and tools, the skills table,
  the full CLI reference, limits and the licence.

Both are generated from Plota's own sources each time the site is built, so the
commands and tool names in them match the release.

## A skill for your own PowerPoint template

`plota template import` can write a skill for your company's template, so an
agent builds decks on its layouts:

```bash
npx -y @plota/cli template import brand.pptx --out brand --skill
```

The `brand/` folder then holds `SKILL.md`, a `references/` folder (each
layout and what its placeholders take, the brand rules, the fidelity report)
and `example.deck.json`, which builds clean. Copy the folder into your agent's
skills folder. See
[PowerPoint templates](17-presentations.md#your-powerpoint-template).
