# @plota/cli

Diagrams, decks and charts as code, offline. Render Mermaid, Plota DSL or Plota
JSON to a self-contained interactive HTML page, SVG or PNG; build slide decks on
your own PowerPoint template and export them as editable .pptx; draw
presentation-grade charts (20 types, design presets, annotations, animation);
turn a repository into its architecture diagrams; audit layout quality in CI;
run the full Plota editor on your machine; and teach your coding agents to do
all of it. Nothing is uploaded.

The package is `@plota/cli`; the command it installs is `plota`. Node.js 20+.

## Give your AI agent Plota skills

One command teaches the coding agents on your machine to use Plota. Each one
then builds diagrams, decks and charts with it and hands you the files:

```bash
npx -y @plota/cli skill install --dry-run   # which agents it found, and every file it would write
npx -y @plota/cli skill install             # Claude Code, Grok Build (Cursor), Copilot, Codex, Gemini CLI, Antigravity, opencode, Windsurf, Devin
npx -y @plota/cli skill install --project   # this repository instead (its skills folders, AGENTS.md)
```

Add `--mcp` to also put the hosted Plota MCP server (`https://mcp.plota.live/mcp`,
token in `$PLOTA_TOKEN`) into each agent's own config file, keeping the servers
already there. `plota mcp` does just that part:

```bash
npx -y @plota/cli mcp --agent cursor             # print the config to paste
npx -y @plota/cli mcp --agent cursor --install   # write it
npx -y @plota/cli mcp --agent codex --local --server /path/to/mcp-diagram-server/dist/index.js --install
```

### Draw on the diagram you have open

`plota live` lets the agent work in your own editor tab while you watch. Set it
up once, restart the agent, and ask it for a diagram:

```bash
npx -y @plota/cli mcp --agent antigravity --live --install   # or cursor, codex, gemini, copilot …
```

The agent answers with a link. Open it and press Allow: each change it makes
lands on the canvas as one undo step, and the badge in the status bar lists its
calls and has Disconnect. It listens on 127.0.0.1 only, the link's key is new on
every run, and files are read and saved only in the folder the agent runs in
(`--dir` to choose another). No token is needed or stored.

| Agent | Skill (`skill install`, user-wide or `--project`) | MCP config (`mcp --install`, user-wide or `--project`) |
|---|---|---|
| Claude Code | `~/.claude/skills/plota/` or `.claude/skills/plota/` | prints `claude mcp add --scope user …`, or `.mcp.json` |
| Cursor | `~/.cursor/skills/plota/` or `.cursor/skills/plota/` | `~/.cursor/mcp.json` or `.cursor/mcp.json` |
| GitHub Copilot (VS Code, CLI) | `~/.copilot/skills/plota/` or `.github/skills/plota/` | `~/.copilot/mcp-config.json` or `.github/mcp.json` (Copilot CLI) |
| Codex | `~/.agents/skills/plota/` or `.agents/skills/plota/` | `~/.codex/config.toml` or `.codex/config.toml` (trusted projects) |
| Gemini CLI | `~/.gemini/skills/plota/` or `.gemini/skills/plota/` | `~/.gemini/settings.json` or `.gemini/settings.json` |
| Antigravity | `~/.gemini/config/skills/plota/` or `.agents/skills/plota/` | `~/.gemini/config/mcp_config.json`, which holds the token (Antigravity cannot read `$PLOTA_TOKEN`); `.agents/mcp_config.json` for `--local` only |
| opencode | `~/.config/opencode/skills/plota/` or `.opencode/skills/plota/` | `~/.config/opencode/opencode.json(c)` or `opencode.json(c)` |
| Windsurf | `~/.codeium/windsurf/skills/plota/` or `.windsurf/skills/plota/` | `~/.codeium/windsurf/mcp_config.json` |
| Devin Desktop / Devin CLI | `~/.config/devin/skills/plota/` or `.devin/skills/plota/` | `~/.config/devin/mcp_config.json` or `.devin/mcp_config.json` |
| Anything that reads `AGENTS.md` | a marked block in `AGENTS.md` (`--project`) | — |

`--install` changes only Plota's entry: other servers, comments and formatting
stay, the old file is copied to `<file>.plota-backup-<time>` first, and running
it again changes nothing. The configs refer to `$PLOTA_TOKEN` rather than copy
it (Antigravity is the exception above). Claude Desktop and claude.ai: Customize
→ Connectors → + Add → Add custom connector, URL `https://mcp.plota.live/mcp`,
sign-in method API key sent as `Authorization: Bearer`. Every skill is
also plain Markdown at `https://plota.live/skills/<name>.md` and a ready-to-unzip
folder at `https://plota.live/skills/<name>.zip` (`plota`, `plota-diagramming`,
`plota-aws-architecture-export`, `plota-presentation`, `plota-charts`,
`plota-repo-architecture`, `plota-vision-import`). Everything an agent needs, in one file:
https://plota.live/llms-full.txt.

## Commands

```bash
npx -y @plota/cli render flow.mmd -o flow.html        # one offline page: animated flow, zoom, SVG/PNG/JSON download
npx -y @plota/cli render flow.mmd -o flow.svg         # crisp SVG, fonts embedded
npx -y @plota/cli render docs/diagrams --out-dir build --format png
npx -y @plota/cli editor flow.mmd                     # full editor on http://127.0.0.1, diagram preloaded
npx -y @plota/cli editor -o plota.html                # the whole editor as one file — open it from disk
npx -y @plota/cli critique flow.mmd --max-score 1 --fail-on D7,crossings   # CI gate
npx -y @plota/cli import-image whiteboard.png -o whiteboard.plota.json     # local vision import
npx -y @plota/cli analyze . -o docs/architecture    # a repository → C4, cloud (AWS/Azure/GCP), Compose, k8s, CI, ERD, flows
npx -y @plota/cli deck outline.json -o talk.html      # a presentation: 26 layouts, 7 themes, lint
npx -y @plota/cli deck talk.json -o talk.pptx         # editable PowerPoint: native text, shapes, tables, charts
npx -y @plota/cli template import brand.pptx --out brand --skill   # your PowerPoint template (masters, layouts, fonts)
npx -y @plota/cli template save brand.pptx --name Brand  # keep it in your template library; deck --template Brand
npx -y @plota/cli chart sales.csv --preset bold --highlight Q4 -o chart.svg  # a data chart (20 types) from CSV or JSON
npx -y @plota/cli chart sales.csv --story series -o story.html             # the same chart, animated step by step
```

`plota --help` lists every command; `plota <command> --help` shows one
command's options with examples. Or install it: `npm i -g @plota/cli`.

## Offline by design

- `render`, `critique`, `deck`, `chart`, `template` and `analyze` run
  entirely in Node.
- `-f html` writes one file with the SVG, the editable `.plota.json` and the
  viewer inline. It makes no network requests. The only outbound link is
  "Open in editor", and it is followed only when clicked.
- `editor` serves (or, with `-o`, writes) the single-file editor bundled in
  this package. It runs from `file://` or `127.0.0.1` with no network.
- `import-image` downloads its detector model once to `~/.cache/plota/vision`
  and runs locally from then on.

## Optional dependencies

PNG output uses `sharp`, and `import-image` uses `onnxruntime-node` and
`tesseract.js`. They install automatically where your platform supports them.
SVG, HTML, JSON and Mermaid output need none of them.

## What the HTML page does

`plota render x.mmd -o x.html` writes a page you can email or commit. It has:

- **Flow:** a pulse travels each connector in request order and lights each
  service as it arrives. Press Space to play or pause. It stays still for
  anyone who has reduced motion turned on.
- **Tour:** press T to walk the flow one step at a time, with a caption for
  each step. The arrow keys step through it.
- **Focus:** click a shape to zoom to it and its neighbours. The rest of the
  diagram dims.
- Smooth zoom, pinch, a minimap, light and dark backdrops, and downloads as
  SVG, PNG or `.plota.json`.

## License

Open source under the [AGPL-3.0](LICENSE.md): use it at work, in commercial
projects and in CI. Diagrams and anything else you make with it are yours.
