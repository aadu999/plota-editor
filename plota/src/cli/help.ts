/**
 * The CLI's help text: `plota --help` (HELP) and `plota <command> --help`
 * (COMMAND_HELP). Its own module, with no imports, so the build can publish
 * the same text in https://plota.live/llms-full.txt (src/agentDocs.ts) without
 * bundling the CLI; tests/agentDocs.test.mjs holds the two together.
 */

export const HELP = `plota — diagrams, decks and charts from the command line, offline

Run without installing: npx -y @plota/cli <command>   (or npm i -g @plota/cli, then plota <command>)

Usage:
  plota render <input...> [options]    Compile and render (svg, png, html, json, mermaid, pptx)
  plota import-image <image> [options] Parse diagram/whiteboard image into editable diagram (dsl, svg, png, json)
  plota vision <image> [options]       Alias for import-image
  plota critique <input...> [options]  Layout quality and defect audit; can gate CI
  plota views <input> [options]        Split a sectioned flowchart into overview + detail pages
  plota deck <spec.json> [-o file]     Build a presentation (one slide per page) from a deck spec or an
                                       outline {title, audience, goal, points[]} (layouts picked for you);
                                       -o x.diagram.json (default stdout), x.html or x.pptx (editable
                                       PowerPoint: native text, shapes, tables, charts); lints every slide
  plota chart <data.csv> [-o file]     A data chart from CSV/TSV (or a JSON chart spec): --type bar|line|
                                       area|pie|donut|scatter|radar|funnel|gauge|heatmap|treemap|sankey|
                                       sunburst|candlestick|waterfall|combo|lollipop|slope|bullet|kpi
                                       (default: picked from the data); -o chart.svg | .png | .html |
                                       .diagram.json
  plota template import <deck.pptx> [--out dir] [--skill]
                                       Reproduce a PowerPoint template (.pptx/.potx) in Plota: writes
                                       template.diagram.json (every layout and sample slide as pages,
                                       for deck --template), theme.json, brand.json, a fidelity line and,
                                       with --skill, an agent skill folder (SKILL.md + references/:
                                       layouts and capacities, brand, fidelity, example.deck.json)
  plota template save <file> --name N  Save a presentation template in your template library (a .pptx/
                                       .potx, a template.diagram.json, or a deck's look from a
                                       .diagram.json deck); saving over a name keeps the previous version
  plota template list [--json]         The saved templates (PLOTA_TEMPLATES_DIR, else ~/.plota/templates)
  plota template rm <name>             Remove a saved template
  plota analyze [dir] [-o out-dir]     Repository → its architecture diagrams, read from the code with
                                       evidence: context (C4), cloud (AWS/Azure/GCP icons from Terraform,
                                       CDK, CloudFormation/SAM, Serverless, Pulumi, Bicep, ARM), docker,
                                       k8s, ci, erd, flow, sequence, deps. -o writes <kind>.diagram.json
                                       + .svg per diagram, repo-model.json and README.md; --json for agents
  plota bootstrap [dir] [-o file]      Draft an architecture Mermaid diagram for a project (the context
                                       view of plota analyze; --out-dir writes the whole set)
  plota editor [input] [-o file.html]  The full Plota editor, offline: serves it on 127.0.0.1
                                       (or writes one self-contained .html), input preloaded
  plota skill install [--agent a,b|all|auto] [--project] [--mcp [--local]] [--dry-run]
                                       Teach your coding agents to use Plota (Claude Code, Codex, Cursor,
                                       Copilot, Gemini CLI, Antigravity, opencode, Windsurf, Devin, AGENTS.md);
                                       --mcp also adds the Plota MCP server to each agent's config
  plota skill print                    Print the skill (SKILL.md) to stdout
  plota mcp [--agent <id>] [--local] [--install] [--project] [--dry-run]
                                       Print (or, with --install, write) the MCP config for an agent:
                                       the hosted server, a local stdio server with --local, or
                                       plota live with --live
  plota live [--dir <folder>] [--port <n>] [--all-tools] [--open]
                                       An MCP server for a coding agent to start: its tools draw on the
                                       diagram open in your browser, while you watch
  plota --version | --help             plota <command> --help shows a command's options and examples

<input> is a file, "-" (stdin), a directory (every .mmd/.mermaid/.json/.plota/.dsl in it),
or a glob (src/**/*.mmd). Several inputs, a directory or a glob make a batch.

Options:
  -o, --output <file>       Output file (render; default: stdout)
  --out-dir <dir>           Output directory (batch render, multi-page render, views)
  -f, --format <fmt>        svg | png | html | json | mermaid (default: from -o extension, else svg);
                            analyze: a comma list of svg,png,html (default svg)
                            html: one offline, interactive page (pan/zoom, SVG/PNG/JSON download)
  -d, --direction <dir>     Flow direction: TD | LR | RL | BT
  --views <mode>            render: single | overview-detail | auto (multi-page needs --out-dir or -o)
  --compact-legend[=auto]   Move verbose node text into a legend table
  --embed-fonts             (default: svg and png carry the bundled Inter Display faces)
  --no-watermark            Omit the watermark
  --watch                   render <file>: live-reload preview server; survives parse errors
  --port <n>                Port for --watch / editor (default: any free port) / live (default: 17650, or the next free)
  --precision <p>           import-image detector: dfine-int8 (default) | dfine-fp32 (high
                            precision, larger one-time download) | int8 | fp32 (alternative
                            engine). Models are cached in ~/.cache/plota/vision
  --engine <e>              import-image: js (default) | python (development: runs the script
                            named by PLOTA_VISION_SCRIPT with PLOTA_VISION_PYTHON)
  --json                    critique / views / analyze: machine-readable output
  --kinds <list>            analyze: context,cloud,docker,k8s,ci,erd,flow,sequence,deps | all (default all)
  --model <file>            analyze: draw from a repo model JSON instead of scanning (import-image:
                            the python engine's model)
  --theme <id|file>         deck: aero | studio | midnight | paper | ember | ocean | mono, or a theme.json from "plota template import"
                            (default: the spec's theme)
  --template <file|name>    deck: build on an imported template's layouts (template.diagram.json),
                            or a template saved with "plota template save" (by name)
  --brand <file>            deck: a brand kit (brand.json) or a patch over the theme's
  --out <dir>               template import: output folder (default: ./<template-name>-deck)
  --skill                   template import: also write SKILL.md, a skill for coding agents
  --name <s>                template save: the name to save under (default: the template's own)
  --description <s>         template save: one line on what the template is for
  --tags <list>             template save: comma list of tags
  --type <t>                chart: the chart type (default: suggested from the data)
  --title <s>               chart: title
  --unit <u>                chart: value unit ("%", "ms", "$" …)
  --palette <p>             chart: theme | brand | vivid | spectrum | cool | warm | mono, or a comma list of colours
  --size <WxH>              chart: size in px (default 520x320)
  --stacked, --horizontal   chart: stack the series / lay bars sideways (--percent: stack to 100%)
  --preset <p>              chart: clean | bold | editorial | minimal
  --target <n[:label]>      chart: a dashed target line; --mark max,min,average pins those
  --highlight <a,b>         chart: draw these categories (or series) in colour, the rest muted
  --callout <cat=text>      chart: pin a sentence to a category
  --animate <entry>         chart: html entry: auto | grow | draw | sweep | fade | rise | none
  --duration, --easing      chart: fast|normal|slow (or ms) / smooth|snappy|gentle|spring|linear
  --stagger, --story        chart: points|series|none / reveal series|points step by step
  --lint                    deck: print the lint (exit 1 on overflow or off-slide text); writes only with -o
  --max-score <n>           critique: exit 1 when the score is above n (lower is better)
  --fail-on <list>          critique: exit 1 when any named defect is present. Comma list of
                            defect codes (D7_page_empty or just D7), "crossings", "feasibility"
  --agent <list>            skill: claude-code,cursor,copilot,codex,gemini,antigravity,opencode,windsurf,
                            devin,agents-md | all | auto (default: the agents found on this machine)
                            mcp: claude-code, claude-desktop, cursor, copilot, codex, gemini,
                            antigravity, opencode, windsurf, devin, other
  --project                 skill / mcp: write into this repository instead of your home folder
  --mcp                     skill install: also add the Plota MCP server to each agent's config
  --local                   skill --mcp / mcp: a local stdio server instead of the hosted one
  --server <file>           --local: the server's entry file (mcp-diagram-server/dist/index.js;
                            default: $PLOTA_MCP_SERVER, or a Plota checkout next to this CLI)
  --live                    mcp: configure plota live (tools on the diagram open in your editor)
  --dir <folder>            live: the folder files are read from and saved in (default: where the agent runs)
  --all-tools               live: list every tool instead of the short list plus search_tools
  --open                    live: open the editor in your browser when a tool needs it
  --install                 mcp: write the config instead of printing it
  --dry-run                 skill / mcp: show what would be written, write nothing
  -h, --help                Show this help
  -v, --version             Print the version

Exit codes: 0 ok; 1 failed (bad input, failed write, gate failed, a batch file failed); 2 usage error.

Examples:
  plota render flow.mmd -o flow.svg
  plota render docs/diagrams --out-dir build/diagrams --format png
  plota render big.mmd --views auto --out-dir build/pages
  plota render flow.mmd -o flow.html
  plota editor flow.mmd
  plota import-image whiteboard.png -o whiteboard.diagram.json
  plota critique flow.mmd --max-score 1 --fail-on D7,crossings
  plota chart sales.csv --type bar --title "Revenue" -o revenue.svg
  plota deck talk.json -o talk.diagram.json --theme studio
  plota deck outline.json -o talk.html --theme paper
  plota deck talk.json -o talk.pptx
  plota template import brand.pptx --out brand --skill && plota deck talk.json --theme brand/theme.json
  plota analyze . -o docs/architecture --format svg,png
  plota analyze . --kinds cloud,erd --json
  plota skill install --dry-run
  plota skill install --agent cursor --mcp
  plota mcp --agent codex --install
`;

/** `plota <command> --help`: what it does, its options, and examples. */
export const COMMAND_HELP: Record<string, string> = {
  render: `plota render <input...> [-o file | --out-dir dir] [options]

Compile Mermaid, Plota DSL or Plota JSON and render it. The format comes from
-o's extension (or -f): .svg, .png (needs the optional sharp), .html (one
offline interactive page), .json / .plota.json (editable), .mmd (Mermaid),
.pptx (every page of a .diagram.json as an editable PowerPoint slide).

Options: -f <fmt>, -d TD|LR|RL|BT, --views single|overview-detail|auto,
  --compact-legend[=auto], --no-watermark, --watch [--port n]

Examples:
  plota render flow.mmd -o flow.html
  plota render flow.mmd -o flow.svg
  plota render docs/diagrams --out-dir build/diagrams -f png
  plota render big.mmd --views auto --out-dir build/pages
  plota render flow.mmd --watch
`,
  critique: `plota critique <input...> [--json] [--max-score n] [--fail-on list]

Audit layout quality (lower score is better) and list defects. With
--max-score or --fail-on it exits 1 on a regression, for CI.

Examples:
  plota critique flow.mmd --json
  plota critique 'docs/**/*.mmd' --max-score 1 --fail-on crossings,D7
`,
  views: `plota views <input> --out-dir dir [--json]

Split a sectioned flowchart (subgraphs) into an overview page plus one detail
page per section.

Example:
  plota views big.mmd --out-dir build/pages
`,
  deck: `plota deck <spec.json> [-o file] [--theme id|theme.json] [--template file|name] [--brand file] [--lint]

Build a 16:9 presentation from an outline {title, audience, goal, points[]}
(layouts picked for you) or a full deck spec {theme, meta, slides[]}.
-o x.html: one offline deck; -o x.diagram.json: opens in the editor (F5 presents);
-o x.pptx: editable PowerPoint (native text, shapes, tables and charts; on a
--template, the template's own masters, layouts and placeholders).
--template takes a template.diagram.json, or the name of a template saved with
"plota template save" (see "plota template list").

Examples:
  plota deck outline.json -o talk.html --theme paper
  plota deck talk.json -o talk.diagram.json --theme studio
  plota deck talk.json --template brand/template.diagram.json -o talk.html
  plota deck talk.json --template brand/template.diagram.json -o talk.pptx
  plota deck talk.json --template "Northwind" -o talk.pptx
  plota deck talk.json --lint
`,
  chart: `plota chart <data.csv|spec.json> [-o file] [--type t] [--title s] [options]

Draw a data chart from CSV/TSV or a JSON chart spec. -o .svg | .png | .html | .diagram.json.
Types: bar line area pie donut scatter radar funnel gauge heatmap treemap sankey
sunburst candlestick waterfall combo lollipop slope bullet kpi (default: suggested
from the data). An .html file is an animated page (bars grow, lines draw, slices
sweep; a story reveals a step per click or →); .svg / .png are the final frame.

Options: --unit u, --palette theme|brand|vivid|spectrum|cool|warm|mono|#a,#b, --size WxH,
  --stacked, --percent, --horizontal, --preset clean|bold|editorial|minimal,
  --target n[:label], --mark max,min,average, --highlight a,b, --callout "cat=text",
  --animate entry, --duration fast|normal|slow|ms, --easing e, --stagger s,
  --story series|points, --still (no motion)

Examples:
  plota chart sales.csv --type bar --title "APAC grew fastest" -o chart.svg
  plota chart latency.csv --type line --unit ms -o latency.png
  plota chart revenue.csv --preset bold --target 90:Plan --mark max -o revenue.html
  plota chart regions.csv --type line --preset editorial --story series -o story.html
`,
  template: `plota template import <deck.pptx|.potx> [--out dir] [--skill]
       plota template save <deck.pptx|.potx|template.diagram.json|deck.diagram.json> [--name N] [--description D] [--tags a,b]
       plota template list [--json]
       plota template rm <name>

Reproduce a PowerPoint template in Plota: template.diagram.json (every layout
and sample slide), theme.json and brand.json, and print a fidelity line (pages
exact, approximations, fonts to install). --skill also writes an agent skill
folder for the brand: SKILL.md, references/ (layouts and what each placeholder
takes, brand rules, fidelity) and example.deck.json, which builds clean.

save keeps a template in your template library (PLOTA_TEMPLATES_DIR, else
~/.plota/templates; the local MCP server reads the same folder), so decks can
name it: plota deck talk.json --template "Northwind". It takes a PowerPoint
file, a template.diagram.json, or a deck (.diagram.json), whose look (theme,
brand kit, layouts) becomes the template. Saving over a name keeps the
previous version as previous.diagram.json. list shows the library; rm removes one.

Errors name the problem, cause and fix: password-protected files, legacy .ppt,
and files that are not PowerPoint packages.

Examples:
  plota template import brand.pptx --out brand --skill
  plota deck brand/example.deck.json --template brand/template.diagram.json -o example.html
  plota deck talk.json --template brand/template.diagram.json -o talk.html
  plota template save brand.pptx --name "Northwind" --tags sales,board
  plota template list
  plota deck talk.json --template "Northwind" -o talk.pptx
  plota template rm "Northwind"
`,
  analyze: `plota analyze [dir] [-o out-dir] [--kinds list] [--format svg,png,html] [--json]
              [--model file] [--no-watermark]

Read a repository (manifests, compose, Kubernetes, Terraform/CDK/CloudFormation/SAM/Serverless/
Pulumi/Bicep/ARM, CI workflows, SQL/ORM models, routes) and draw its architecture diagrams:
context (C4), cloud (AWS/Azure/GCP with real icons), docker, k8s, ci, erd, flow, sequence, deps.
Every shape and connector cites the file:line it came from. Nothing leaves the machine.

-o writes, per diagram, <kind>.diagram.json + source + the --format images, plus
repo-model.json and README.md (an index). Without -o it prints a summary; --json prints the
model and each diagram's one-call MCP arguments, for agents.

Examples:
  plota analyze . -o docs/architecture --format svg,png
  plota analyze . --kinds cloud,erd --json
  plota analyze infra --kinds cloud -o docs/cloud --format html --no-watermark
`,
  bootstrap: `plota bootstrap [dir] [-o file] [--out-dir dir]

Draft an architecture diagram (Mermaid) for a project folder, to refine and render: the context
view of plota analyze (a folder sketch when no runtime components are found). --out-dir writes
the whole analyze set.

Example:
  plota bootstrap . -o docs/architecture.mmd && plota render docs/architecture.mmd -o docs/architecture.html
`,
  editor: `plota editor [input] [-o file.html] [--port n]

The full Plota editor, offline: served on 127.0.0.1 with the input preloaded,
or written as one self-contained .html that opens from disk.

Examples:
  plota editor flow.mmd
  plota editor -o plota.html
`,
  'import-image': `plota import-image <image> [-o file] [--precision p]

Turn a picture of a diagram or whiteboard (PNG, JPG, WebP) into an editable
diagram, locally. The detector model downloads once to ~/.cache/plota/vision.

Example:
  plota import-image whiteboard.png -o whiteboard.plota.json
`,
  skill: `plota skill install [--agent a,b|all|auto] [--project] [--mcp [--local]] [--dry-run]
plota skill print

Teach coding agents to use Plota. Without --agent, installs for every agent
found on this machine (or, with --project, the agents this repository is set up
for, plus AGENTS.md). --mcp also adds the Plota MCP server (hosted; --local for
a stdio server) to each agent's config. Every file written is listed; a file
that already holds the same text is left alone.

Agents: claude-code cursor copilot codex gemini antigravity opencode windsurf devin agents-md

Examples:
  plota skill install --dry-run
  plota skill install
  plota skill install --agent cursor,copilot --project
  plota skill install --agent claude-code,cursor --mcp
`,
  live: `plota live [--dir <folder>] [--port <n>] [--all-tools] [--open]

An MCP server (stdio) that lets a coding agent work on the diagram open in your
browser. The agent starts it; set that up once with

  npx -y @plota/cli mcp --agent antigravity --live --install

Then ask the agent for a diagram. It answers with a link: open it, press Allow,
and every change it makes lands on your canvas as one undo step. The badge in
the status bar shows who is connected, what was called, and Disconnect.

It listens on 127.0.0.1 only. The link carries a random key that is new on every
run and is removed from the address bar when the page opens.

  --dir <folder>   the only folder files are read from and saved in (default: the
                   folder the agent runs in)
  --port <n>       use this port (default 17650, or the next free one)
  --all-tools      list every tool instead of the short list plus search_tools
  --open           open the editor in your browser when a tool first needs it

Example (an agent's MCP config):
  { "mcpServers": { "plota-live": { "command": "npx", "args": ["-y", "@plota/cli", "live"] } } }
`,
  mcp: `plota mcp [--agent <id>] [--live | --local [--server file]] [--install] [--project] [--dry-run]

Print the Plota MCP server's config for an agent, or write it into the agent's
own config file with --install. Only Plota's entry changes: other servers,
comments and formatting are kept, the old file is copied to
<file>.plota-backup-<time> first, and an entry already in place is left alone.
Hosted by default (https://mcp.plota.live/mcp, token in $PLOTA_TOKEN, which the
config refers to rather than copies, except for Antigravity, which cannot read
it); --local runs the server on this machine over stdio; --live adds a second
server, plota-live, whose tools act on the diagram open in your editor (plota
live --help). No token is ever written for it.

Agents: claude-code claude-desktop cursor copilot codex gemini antigravity opencode windsurf devin other

Examples:
  plota mcp --agent cursor
  plota mcp --agent cursor --install
  plota mcp --agent antigravity --live --install
  plota mcp --agent copilot --install --project
  plota mcp --agent codex --local --server ~/plota/mcp-diagram-server/dist/index.js --install
`,
};
COMMAND_HELP.vision = COMMAND_HELP['import-image'];
