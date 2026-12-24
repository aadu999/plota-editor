# 14. The `plota` command line

`plota` renders, splits and checks diagrams without a browser: the same reader,
layout and exporter as the editor, so a file rendered in CI looks like the one
you export by hand. It reads Mermaid (every type in
[chapter 13](13-mermaid.md)), Plota JSON and the diagram language. It also
builds slide decks ([Presentations](17-presentations.md)), draws data charts
([Data charts](18-charts.md)), draws a repository's architecture
([Repository to architecture](20-repo-architecture.md)) and installs the Plota
skills into your coding agents ([Agent skills](19-agent-skills.md)).

This chapter describes version 0.6.0 (`plota --version`).

## Getting it

The CLI is the npm package `@plota/cli`; the command it installs is `plota`.
Run it without installing anything:

```bash
npx -y @plota/cli --help
npx -y @plota/cli render flow.mmd -o flow.html
```

- It runs on Node.js 20 or newer, offline: nothing is uploaded.
- PNG output needs the `sharp` image library to be installable on the machine;
  SVG, HTML, JSON and Mermaid output need nothing extra.

`plota --version` prints the version; `plota --help` is the full reference and
`plota <command> --help` shows one command's options with examples. The
examples below write `plota`; with `npx`, write `npx -y @plota/cli` instead.

## Commands

```bash
plota render flow.mmd -o flow.svg              # format from -o's extension, or -f
plota render flow.mmd -o flow.png
cat flow.mmd | plota render - -f svg > flow.svg  # "-" reads stdin
plota render docs/diagrams --out-dir out -f png  # batch: a directory …
plota render 'docs/**/*.mmd' --out-dir out       # … or a glob
plota render flow.mmd --watch                    # live preview in the browser
plota views big.mmd --out-dir pages -f png       # overview + one page per section
plota render big.mmd --views auto --out-dir pages
plota critique flow.mmd                          # readability score and problems
plota bootstrap . -o arch.mmd                    # draft an architecture diagram for a folder
plota analyze . -o docs/architecture             # a repository's full set of architecture diagrams
plota import-image whiteboard.png -o wb.diagram.json  # a picture of a diagram, made editable
plota render flow.mmd -o flow.html               # one offline, interactive page
plota editor flow.mmd                            # the whole editor on 127.0.0.1, diagram loaded
plota deck outline.json -o talk.html             # a presentation (also in your PowerPoint template)
plota deck talk.json -o talk.pptx                # … as editable PowerPoint
plota template import brand.pptx --out brand     # reproduce a PowerPoint template
plota chart sales.csv --type bar -o sales.svg    # a data chart from CSV
plota skill install                              # teach your coding agents to use Plota
plota mcp --agent cursor --install               # add the Plota MCP server to an agent
```

| Command | What it does |
|---|---|
| `render <input…>` | Draws the input as `svg`, `png`, `html` (one offline interactive page), `json` (editable in the editor), `mermaid` or `pptx` |
| `views <input>` | Splits a sectioned flowchart into an overview page and one page per section, written as `01-<page>.svg`, `02-…` |
| `critique <input…>` | Reports the readability score and the problems found; can fail a build (below) |
| `bootstrap [dir]` | Drafts an architecture Mermaid diagram from a project folder |
| `analyze [dir]` | Draws a repository's architecture diagrams, each element citing its file and line; see [Repository to architecture](20-repo-architecture.md) |
| `import-image <image>` (or `vision`) | Turns a picture of a diagram or whiteboard into an editable diagram; downloads its detector model once |
| `editor [input]` | Serves the full editor on 127.0.0.1 (or writes it as one `.html` with `-o`), the input preloaded |
| `deck <spec.json>` | Builds a presentation (`.html`, `.pptx` or `.diagram.json`) from an outline or a deck spec, optionally on an imported PowerPoint template, and checks every slide; see [Presentations](17-presentations.md) |
| `chart <data.csv>` | Draws a data chart (20 types) from CSV/TSV or a JSON chart spec; see [Data charts](18-charts.md) |
| `template import <deck.pptx>` | Reproduces a PowerPoint template's layouts for `deck --template`; `--skill` also writes an agent skill |
| `template save` / `list` / `rm` | Keeps templates in a library (`~/.plota/templates`), so `deck --template "<name>"` can use them |
| `skill install` / `skill print` | Teaches your coding agents to use Plota; see [Agent skills](19-agent-skills.md) |
| `mcp` | Prints, or with `--install` writes, the Plota MCP server's config for an agent |

An input is a file, `-` for stdin, a directory (every `.mmd`, `.mermaid`,
`.json`, `.plota` and `.dsl` file in it) or a glob. Several inputs, a directory
or a glob make a **batch**: one `ok  in -> out` line per file.

### Options

| Option | Meaning |
|---|---|
| `-o, --output <file>` | Output file (default: stdout) |
| `--out-dir <dir>` | Output directory for a batch, `views`, or a multi-page render |
| `-f, --format <fmt>` | `svg`, `png`, `html`, `json` or `mermaid` (default: from `-o`, else `svg`) |
| `-d, --direction <dir>` | `TD`, `LR`, `RL` or `BT` |
| `--views <mode>` | `single`, `overview-detail` or `auto` (render only) |
| `--compact-legend[=auto]` | Move long node text into a legend table |
| `--embed-fonts` | Embed the fonts in an SVG (a PNG always has them) |
| `--no-watermark` | Leave out the "Made with Plota" mark |
| `--watch`, `--port <n>` | Live-reload preview; a syntax error keeps the last good drawing on screen |
| `--json` | Machine-readable output for `critique`, `views` and `analyze` |
| `--max-score <n>`, `--fail-on <list>` | Gates for `critique` (below) |

Unknown options and bad values are rejected with a "did you mean" hint, never
ignored.

`deck`, `chart`, `template`, `analyze`, `skill` and `mcp` have options of their
own: `plota <command> --help` lists them with examples, and their chapters
explain them.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | The work failed: unreadable or unparseable input, a failed write, a failed `critique` gate, or any file in a batch failed |
| `2` | Usage error: unknown command or option, or a bad value |

Every failure prints one `plota: …` line to stderr.

## Checking diagrams in CI

`critique` gives each diagram a readability score — **lower is better** —
and names what costs it points: crossing connectors,
connectors running through shapes, overlaps, wasted page space and so on.
Add a gate and it exits `1` when a drawing is worse than you allow:

```bash
plota critique 'docs/**/*.mmd' --max-score 1.5 --fail-on D7,crossings,feasibility
```

- `--max-score <n>` fails a file whose score is above `n`.
- `--fail-on` fails a file that has any of the named problems: a defect code
  (`D7_page_empty`, or just `D7`), `crossings`, or `feasibility` (overlaps,
  lost connectors, routing failures).

With several files each one is reported and the exit code is `1` if any fails.
`critique --json` gives a stable object per file (score, the problems with
their counts, and `passed` / `failures`); fields are only ever added.

In a CI job:

```yaml
- run: npx -y @plota/cli critique 'docs/**/*.mmd' --max-score 1.5
- run: npx -y @plota/cli render docs --out-dir build/diagrams -f png
```

## The watermark

SVG, PNG and PDF exports carry a small "Made with Plota" mark in the bottom
right corner. `--no-watermark` leaves it out; JSON and Mermaid output never have
it.
