# Plota — user guide

Plota makes diagrams, slide decks and data charts. It is an editor that runs in
your browser, a command-line tool, an MCP server and a set of skills for AI
agents — one engine behind all of them. The editor runs
client-side: no server, no account, no telemetry, no network call unless you
ask for one (an icon from Iconify, a model from a local Ollama daemon).

Start here if you have never opened it:

| | |
|---|---|
| [1. Getting started](01-getting-started.md) | Run it, the first five minutes, the shape of the window |
| [2. The canvas and the selection model](02-canvas-and-selection.md) | Tools, selecting, moving, resizing, rotating, snapping, the context menu |
| [3. Shapes and stencils](03-shapes-and-stencils.md) | The 68 shape kinds, BPMN / UML / ERD / network libraries, icons, images, tables |
| [4. Connectors and Smart Route](04-connectors-and-routing.md) | Ports, routing modes, waypoints, segment dragging, crossovers, arrow heads |
| [5. Text and styling](05-text-and-styling.md) | Inline editing, rich-text markup, auto-fit, label placement, themes, named styles, the format painter |
| [6. Layers and pages](06-layers-and-pages.md) | Layers, groups and containers, multi-page documents |
| [7. Data and conditional formatting](07-data-and-conditional-formatting.md) | Typed shape data, badges, rules, CSV in and out |
| [8. Import and export](08-import-and-export.md) | SVG / PNG / PDF / draw.io / Mermaid / JSON, the watermark, and reading other tools' files |
| [9. The AI copilot](09-ai-copilot.md) | Explain and improve a layout, what works without a model, providers, and the Ollama setup (including the CORS fix) |
| [10. Keyboard shortcuts](10-keyboard-shortcuts.md) | The full table, and where each key is bound |
| [11. Troubleshooting and FAQ](11-troubleshooting.md) | Symptoms, causes, fixes, and common questions |
| [12. Known limitations](12-known-limitations.md) | What this thing genuinely does not do |
| [13. Mermaid diagrams](13-mermaid.md) | The 13 supported types and what is refused, overview + detail pages for large charts, icons, notes |
| [14. The `plota` command line](14-cli.md) | Render, split and check diagrams; decks, charts and templates; gating diagrams in CI; exit codes |
| [15. Plota in Claude and other AI agents](15-mcp-server.md) | Connect to the hosted MCP server, the tools, the viewer, the agent skills |
| [16. Notes and badges](16-notes-and-badges.md) | Detailed notes on shapes, connectors and pages: kinds, badges, the notes panel, Mermaid notes |
| [17. Presentations](17-presentations.md) | Slide decks: the Decks tab, outlines, 26 layouts, 7 themes, lint, PowerPoint templates, brand kit, .pptx and HTML export, presenter view, builds, Morph, tours, rehearsed timings |
| [18. Data charts](18-charts.md) | 20 chart types from CSV: the Charts gallery, editing in the Inspector, presets, annotations, animation, charts in PowerPoint |
| [19. Agent skills](19-agent-skills.md) | `plota skill install` for Claude Code, Grok Build, Copilot, Codex, Gemini CLI, Devin and more; the skills; llms.txt |
| [20. Repository to architecture](20-repo-architecture.md) | `plota analyze`: C4, cloud, Docker, Kubernetes, CI, ERD, flow and dependency diagrams drawn from a repository |
| [21. Let your agent draw on the open canvas](21-live-canvas.md) | `plota live`: a coding agent edits the diagram open in your browser, one undo step at a time |

Two worked examples:

- [Walkthrough: an ERD in five minutes](wt-erd.md)
- [Walkthrough: migrating a draw.io diagram](wt-drawio.md)

The same material is available inside the app: press **F1** (or `?`, or the `?`
button at the right of the toolbar, or `Ctrl/⌘ K` → “Help”). The in-app
shortcut table is generated from the same source file this guide's chapter 10
is checked against, so the two cannot disagree.

For AI agents: start with [Agent skills](19-agent-skills.md); the tools the
MCP server offers are summarised in
[MCP tools at a glance](15-mcp-server.md#mcp-tools-at-a-glance).
