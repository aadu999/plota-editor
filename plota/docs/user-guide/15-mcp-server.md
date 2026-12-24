# 15. Plota in Claude and other AI agents (MCP)

The Plota MCP server gives an AI agent — Claude Desktop, Claude Code, or any
client that speaks the Model Context Protocol — the same engine as the editor.
Ask for a diagram in plain words or paste Mermaid; the agent builds it, checks
its readability and hands you an SVG plus an editable Plota JSON file you can
open in the editor.

## Getting started with agents

Three steps, the same for every agent; [plota.live](https://plota.live/#agents)
has a picker with the exact snippet for each one.

1. **Teach your agent Plota** (works offline, no token):

   ```bash
   npx -y @plota/cli skill install --dry-run   # see which agents it found and what it would write
   npx -y @plota/cli skill install             # Claude Code, Cursor, Copilot, Codex, Gemini CLI, Antigravity, opencode, Windsurf, Devin
   ```

   The agent can now draw with the `plota` CLI on your machine.
   [Agent skills](19-agent-skills.md) lists every agent, folder and option.
2. **Connect the hosted MCP server** (optional; needs a token). Add `--mcp`
   to write it into each agent's own config file at the same time:

   ```bash
   export PLOTA_TOKEN=<your token>
   npx -y @plota/cli skill install --agent cursor --mcp
   npx -y @plota/cli mcp --agent codex            # or print one agent's config to paste
   ```

3. **Ask for a diagram**, a deck or a chart. The agent builds it in one call
   and hands back a file: an interactive HTML page, SVG or PNG, and an
   editable Plota JSON you can open in the editor.

Agents that read files from the web can also start from
[plota.live/llms.txt](https://plota.live/llms.txt) or the complete
[plota.live/llms-full.txt](https://plota.live/llms-full.txt).

## Connect to the hosted server

| | |
|---|---|
| Endpoint | `https://mcp.plota.live/mcp` (streamable HTTP) |
| Authentication | A Plota token, sent as `Authorization: Bearer <token>` |

The hosted server needs a token; ask the Plota team for one. With your token
you can sign in to the token portal at
[mcp.plota.live/tokens](https://mcp.plota.live/tokens) to see its usage, rotate
it, and get the agent skills. Treat the token like a password: keep it out of
files you commit and out of shared screenshots. The configs below read it from
the `PLOTA_TOKEN` environment variable.

`npx -y @plota/cli mcp --agent <agent>` prints the config for one agent, and
`--install` writes it into the agent's own file, keeping any other servers
there (and their comments; the old file is backed up first): `claude-code`,
`claude-desktop`, `cursor`, `copilot`, `codex`, `gemini`, `antigravity`,
`opencode`, `windsurf`, `devin` or `other`.

### Claude Code

```bash
claude mcp add --scope user --transport http plota https://mcp.plota.live/mcp \
  --header 'Authorization: Bearer ${PLOTA_TOKEN}'
```

The single quotes keep `${PLOTA_TOKEN}` as written, so the token stays out of
`~/.claude.json`; Claude Code reads the variable each time it connects. For one
repository, `npx -y @plota/cli mcp --agent claude-code --install --project`
writes the same entry into `.mcp.json`.

### Claude Desktop (and claude.ai)

Customize → Connectors → **+ Add** → **Add custom connector** (Team and
Enterprise: an Owner, under Organization settings → Connectors), with the URL
`https://mcp.plota.live/mcp`. Choose the sign-in method **API key**, send it as
**Authorization: Bearer**, and paste your token.

Where the form has no API key option, put the token in the URL instead —
`https://mcp.plota.live/mcp?token=<your token>` — the server accepts it there
for exactly this case. Anyone who sees that URL can use your token; rotate it in
the portal if it leaks.

### Cursor, Copilot, Codex, Gemini CLI, Antigravity, opencode, Windsurf, Devin

Each reads its own file — `~/.cursor/mcp.json`, `~/.copilot/mcp-config.json`,
`~/.codex/config.toml`, `~/.gemini/settings.json`,
`~/.gemini/config/mcp_config.json`, `~/.config/opencode/opencode.json`,
`~/.codeium/windsurf/mcp_config.json`, `~/.config/devin/mcp_config.json` — and
spells the URL, the header and the environment variable a little differently
(`${env:PLOTA_TOKEN}`, `${PLOTA_TOKEN}`, `{env:PLOTA_TOKEN}`,
`bearer_token_env_var`). Antigravity cannot read an environment variable, so
its file holds the token itself (owner-readable only; never in a repository).
`npx -y @plota/cli mcp --agent <agent> --install` writes the right shape;
[plota.live](https://plota.live/#agents) shows each one.

### Other clients

Most clients take a `mcpServers` entry with a URL and headers:

```json
{
  "mcpServers": {
    "plota": {
      "url": "https://mcp.plota.live/mcp",
      "headers": { "Authorization": "Bearer <your token>" }
    }
  }
}
```

## MCP tools at a glance

To keep each conversation cheap, the server **lists a compact set of tools**
and keeps the rest one step away:

| Group | Tools |
|---|---|
| Build in one call | `render_diagram` (Mermaid → drawing), `create_architecture_spec` (cloud architecture), `create_from_spec`, `diagram_from_text`, `import_mermaid`, `import_mermaid_views` (overview + detail pages), `import_diagram`, `build_cloud_architecture`, `build_erd` |
| Decks and charts | `create_presentation` (an outline or deck spec → checked slides, optionally on a template; see [Presentations](17-presentations.md)), `create_chart` (data → one of 20 chart types; see [Data charts](18-charts.md)) |
| Edit | `add_node`, `update_node`, `connect`, `add_notes`, `apply_batch` (many edits as one step), `undo`, `auto_layout` |
| Check | `describe_diagram`, `review_diagram` (the readability score and what to fix), `apply_critique_fix` |
| Deliver | `export_diagram` — `svg`, `png`, `pdf`, `json`, `drawio` or `mermaid` |
| Find | `search_icons` |
| Everything else | `search_tools` (find a tool by what you want to do), `describe_tool` (its full arguments), `call_tool` (call any tool by name) |

Every other tool — styling, ERD and table editing, layers, find-and-replace and
more — is reached through `search_tools` → `call_tool`; `describe_tool` shows
any tool's arguments. Some worth knowing:

| Tool | What it does |
|---|---|
| `create_repo_diagrams` | A repository's architecture diagrams, from files the agent sends or a repository model; see [Repository to architecture](20-repo-architecture.md) |
| `analyze_repository` | The same, reading a folder on your machine — **local server only** |
| `import_presentation_template` | A PowerPoint template (.pptx / .potx) → its layouts as pages, a brand kit and an example deck |
| `save_presentation_template`, `list_presentation_templates`, `get_presentation_template`, `delete_presentation_template` | The template library. A local server shares it with `plota template save`; on the hosted server a saved template lasts for the session |
| `list_presentation_layouts` | The layouts a deck can use, and what each takes |
| `get_brand`, `set_brand` | Read and change the brand kit |

**`run_script` is local only.** When the server runs on your own machine an
agent can also run a short script that makes many tool calls in one step. The
hosted server at `mcp.plota.live` does not offer it; agents there use
`apply_batch` for multi-step edits instead, which the bundled skills already do.

Replies are kept small on purpose: a render returns the readability verdict and
the file's size, not the SVG markup, unless the agent asks for it.

### Icons, service tiles and notes

The builders apply icons by default: a node naming a cloud service becomes that
service's tile, and a node naming another product gets its icon beside the
label (`icons: false` turns this off). A `note` (or a list of `notes`) on a node is shown as a
numbered marker with its full text in the notes panel — see
[Icons and service tiles](13-mermaid.md#icons-and-service-tiles) and
[Notes and badges](16-notes-and-badges.md).

## The viewer

In hosts that support MCP Apps (Claude, for one), the visual tools —
`render_diagram`, `import_mermaid`, `import_mermaid_views` and
`export_diagram` — open the **Plota viewer** right in the conversation:

![The Plota viewer in a conversation: a cloud diagram with service tiles, numbered note badges, and the SVG and Plota JSON download buttons](../../docs-site/shots/mcp-viewer-tiles.webp)

- **Pages** — a multi-page document opens with a page sidebar (search by name,
  the shape count per page, the overview page first). `‹ ›` or the arrow keys
  move between pages.
- **Zoom** — `−` / `+`, the mouse wheel, pinch, drag to pan; **Fit** shows the
  whole page.
- **Light / dark** and **fullscreen** (where the host allows it).
- **Notes n** opens the list of the page's numbered notes.
- **SVG ↓** downloads the page you are looking at; **Plota JSON ↓** downloads
  the whole editable document (up to 4 MB — past that the viewer says so and
  the agent can export it with `export_diagram`). Open the JSON in the editor
  with **Import Diagram**.

Neither download costs a tool call or any model tokens.

![The viewer on a large chart split into an overview and eight section pages, with the page sidebar open](../../docs-site/shots/mcp-viewer-pages.webp)

Without a viewer, ask the agent to export: over the hosted server each
exported file comes back as a download link that opens without a token and is
valid for 24 hours.

## Exports and the watermark

SVG, PNG and PDF exports carry a small "Made with Plota" mark in the corner;
`export_diagram` takes `plotaWatermark: false` to leave it out. PNG and PDF are
made with a browser on the server — if one is not available, the tool says so
and offers SVG.

## Agent skills

[Agent Skills](https://docs.claude.com/en/docs/agents-and-tools/agent-skills)
teach an agent to use Plota in as few calls and tokens as possible:

| Skill | For |
|---|---|
| `plota` | The starting point: when to use the MCP tools or the CLI, the one-call rule, how to hand back files, and which skill below to read |
| `plota-diagramming` | Any diagram: Mermaid of every supported type, flowcharts, cloud architecture, sequence, ERD, state, class, C4, mind maps, timelines — built, checked once and delivered |
| `plota-aws-architecture-export` | An AWS (or Azure / GCP) architecture in one call, with real service icons and the files exported together |
| `plota-presentation` | Slide decks from an outline, in a built-in theme or your PowerPoint template |
| `plota-charts` | Data charts, 20 types |
| `plota-vision-import` | A picture of a diagram turned into an editable one |
| `plota-repo-architecture` | Architecture diagrams drawn from a code repository |

Over MCP the server serves the six specialised skills itself as
`skill://<name>` resources (the `plota` skill is the one `skill install`
writes). Each is
also published at `https://plota.live/skills/<name>.md`, and as a skill folder
to unzip into an agent's skills folder or upload to claude.ai at
`https://plota.live/skills/<name>.zip` (index:
[plota.live/skills/index.json](https://plota.live/skills/index.json)), and
`npx -y @plota/cli skill install` installs `plota` into every coding agent it
finds. See [Agent skills](19-agent-skills.md) for the agents it supports and
its options.

## Checking the result

`review_diagram` returns the same readability score the editor's
[Explain this layout](09-ai-copilot.md#explain-this-layout-and-improve-it) shows
— lower is better — with the main problems and what would fix them. The skills
run it once after building and apply at most one fix, so a diagram is not
rebuilt over and over.

## On the diagram you have open

The tools above build files. To let an agent work on the diagram open in your
editor instead, see [Let your agent draw on the open canvas](21-live-canvas.md):
the same tools, one undo step per call, through `plota live` or a browser with
WebMCP. There the agent can also see and set your selection (`get_selection`,
`select`).

The local server (stdio) also offers **`import_diagram_from_image`**, which
turns a picture of a diagram on your machine into an editable document. It is
not available on the hosted server.
