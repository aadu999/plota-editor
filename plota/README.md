<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/assets/brand/logo-on-dark.svg">
    <img src="src/assets/brand/logo-primary.svg" alt="Plota" height="64">
  </picture>
</p>

# Plota Diagrammer

Plota makes diagrams, slide decks and data charts, for people and for AI
agents (landing page: https://plota.live, built from `src/Dashboard.tsx` and
prerendered by `scripts/prerender-landing.mjs`). This package is the editor,
the `plota` CLI (`@plota/cli`) and the landing page.

A browser diagram editor built around a semantic document model. Vite + React 19

- TypeScript, zustand + immer for state, no runtime UI framework beyond that.
  Everything runs client-side: no server, no account, no telemetry.

**Using it?** Start with the [user guide](docs/user-guide/README.md), or press
`F1` in the app.
**Driving it from an agent?** See [Getting started with agents](docs/user-guide/15-mcp-server.md#getting-started-with-agents):
`npx -y @plota/cli skill install` teaches the coding agents on a machine to use Plota, and the hosted MCP
server (`https://mcp.plota.live/mcp`) gives them every tool
with an interactive MCP App viewer (`ui://plota/viewer.html`).
**Using the headless CLI?** `npx -y @plota/cli <command>` (published as `@plota/cli`), or `npm run cli -- <command>` in this checkout.

```bash
npm install
npm run dev              # http://localhost:5173
npm run build            # dist/              — code-split, AI runtimes included
npm run build:single     # dist-single/       — Plota edition, one 6.6 MB HTML file
npm run build:single:clean  # dist-single-clean/ — generic edition, one 1.3 MB HTML file
npm run cli -- render input.mmd -o output.svg # headless render
npm run cli -- render input.mmd --watch       # real-time SSE live preview
npm test                 # node --test tests/*.test.mjs
npx tsc -b               # type-check
npx oxlint               # lint
```

`SINGLE=1` (both single-file scripts) aliases the three heavy AI packages to
stubs in `src/ai/stubs/` and inlines everything into one HTML file. It works
from `file://` and offline. What it loses: WebLLM, transformers.js embeddings
and image background removal.

### The two single-file builds

The same code, one build-time flag — there is no second copy of anything.

| Script                       | Output                                                 | Size   | Ships                                                                |
| ---------------------------- | ------------------------------------------------------ | ------ | -------------------------------------------------------------------- |
| `npm run build:single`       | `dist-single/plota-diagrammer.html` (and `index.html`) | 6.6 MB | the 31 Plota figures, the 31 document images, the A9 sample document |
| `npm run build:single:clean` | `dist-single-clean/diagrammer.html` (and `index.html`) | 1.3 MB | nothing but the editor — an empty canvas                             |

`CLEAN=1` turns on the `strip-bundled-content` plugin in `vite.config.ts`, which

- swaps `src/figures/index.ts`, `src/docFigures/index.ts` and
  `src/docFigures/manifest.ts` for the empty stand-ins in `src/cleanBuild/`
  (1.1 MB of figure JSON, 3.3 MB of WebP and 290 KB of manifest never enter the
  bundle),
- deletes the `public/figures/` copies from the output,
- and retitles the page `Diagrammer`.

Nothing is conditionally rendered by hand: the Figures panel drops the
"Bundled figures" and "Document images" sections when they are empty, the app's
first-run document load finds nothing and leaves the canvas blank, and the panel
footer says so. Both files are verified in a real browser by
`node scripts/verify-builds.mjs` (see [Browser harnesses](#browser-harnesses)).

Each directory also keeps an `index.html` identical to the named file, so
`vite preview` and a bare directory URL still work.

---

## What it does

|                |                                                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shapes**     | 68 kinds — 29 core (flowchart, UML, architecture, basic) and 39 stencil (BPMN 2.0, UML, ERD, network, table)                                                                                                                           |
| **Connectors** | Orthogonal / elbow / straight / curved; whole-graph obstacle-avoiding routing with port distribution and lane separation; crossover hops; waypoint, segment, endpoint and label dragging; 15 arrow heads including UML and crow's foot |
| **Text**       | Inline editing with a rich-text subset, auto-fit (`off`/`shrink`/`fit`), label placement inside / on the border / outside, full typography controls                                                                                    |
| **Structure**  | Groups and containers, layers, multi-page documents, rotation, lock and hide                                                                                                                                                           |
| **Data**       | Typed shape data, badges, conditional formatting rules, CSV/JSON import and CSV export, tables                                                                                                                                         |
| **Interop**    | Import and paste from draw.io, Lucidchart, PlantUML, Mermaid, SVG, Plota JSON and images; export SVG, PNG, PDF, draw.io, Mermaid, JSON                                                                                                 |
| **AI**         | Deterministic op plans, rule-based critique with applicable fixes, outline→diagram, semantic search, label normalisation; optional Ollama / OpenAI-compatible / WebLLM providers                                                       |
| **Decks**      | 26 slide layouts, 7 themes, brand kits, outline → deck with per-slide lint; any PowerPoint template reproduced (masters, layouts, embedded fonts) and a template library; export to HTML, editable .pptx (on the template's own masters) and PDF |
| **Charts**     | 20 chart types, 4 design presets (clean, bold, editorial, minimal), annotations (target, max/min/average, highlight, callout), animation and story steps; SVG, PNG, animated HTML, native PowerPoint charts                           |
| **Repos**      | `plota analyze`: a repository → C4 context, AWS/Azure/GCP (Terraform, CDK, CloudFormation/SAM, Serverless, Pulumi, Bicep, ARM), Docker Compose, Kubernetes, CI, ERD, flows, sequences, dependencies; file:line evidence on every element |
| **Agents**     | `plota skill install` (Claude Code, Grok Build/Cursor, Copilot, Codex, Gemini CLI, Antigravity, opencode, Windsurf, Devin, AGENTS.md); hosted and stdio MCP server; llms.txt, llms-full.txt, skills as .md/.zip at plota.live           |
| **Chrome**     | Command palette, per-target context menu, minimap, rulers and guides, find, presentation mode, in-app help                                                                                                                             |

The 31 bundled figures are the Plota A9 diagram set (460 nodes, 353 edges),
converted with their semantic structure intact: decisions are decision nodes,
sequence messages are edges between lifelines, swimlane children are parented to
their lane. `JSON → edit → SVG → JSON` round-trips to the same document.

---

## Headless CLI (`plota`)

The compiler, exporter and critic run headless, with no browser or DOM.

**Install.** The app sources use extensionless imports, so the CLI ships as one self-contained
bundle (built with rolldown, which comes with vite) that plain `node` runs:

```bash
npm run build:cli            # -> dist-cli/plota.mjs (shebang, executable; `npm pack` runs it too)
npm link                     # puts `plota` on your PATH   (or: node dist-cli/plota.mjs ...)
npm run cli -- <args>        # development: runs the TypeScript sources directly, no build
```

Node 20+. PNG output needs the optional `sharp` package (present via the AI dependencies;
otherwise `npm install sharp`); everything else is in the bundle. Published, it is `@plota/cli`
(`npm run release:cli` stages it): `npx -y @plota/cli <command>`.

**Commands**

```bash
plota render flow.mmd -o flow.svg                 # svg | png | json | mermaid, from -o's extension or -f
plota render flow.mmd -o flow.png
cat flow.mmd | plota render - -f svg > flow.svg   # "-" is stdin; PNG to a pipe is raw bytes
plota render docs/diagrams --out-dir out -f png   # batch: a directory (.mmd .mermaid .json .plota .dsl) or a glob
plota render 'docs/**/*.mmd' --out-dir out        # one "ok  in -> out" line per file; exit 1 if any failed
plota render big.mmd --views auto --out-dir pages # multi-page: files NN-<page>.svg (or overview-detail)
plota render flow.mmd --watch --port 4000         # live-reload preview; a parse error keeps the last good drawing
plota views arch.mmd --out-dir pages [-f png]     # overview + per-section detail pages, as 01-<page>.svg ...
plota critique flow.mmd [--json]                  # layout score and defect audit
plota bootstrap . -o arch.mmd                     # draft an architecture diagram from a folder
plota render flow.mmd -o flow.html                # one offline interactive page
plota editor flow.mmd                             # the full editor on 127.0.0.1, diagram preloaded
plota deck outline.json -o talk.html              # a presentation; --template for a PowerPoint template
plota chart sales.csv --type bar -o sales.svg     # a data chart (16 types)
plota skill install [--mcp] [--dry-run]           # teach coding agents Plota (+ the MCP server config)
plota mcp --agent cursor [--install]              # print / write one agent's MCP config
plota mcp --agent cursor --live --install         # let the agent draw on the diagram open in your editor (plota live)
plota --version | --help | <command> --help
```

Flags: `-o/--output`, `--out-dir`, `-f/--format`, `-d/--direction TD|LR|RL|BT`,
`--views single|overview-detail|auto`, `--compact-legend[=auto]`, `--embed-fonts`, `--no-watermark`,
`--watch`, `--port`, `--json`, `--max-score`, `--fail-on`, and the deck / chart / skill / mcp flags
listed by `plota --help`. Unknown flags and bad values are rejected (with a "did you mean" hint),
never ignored. `plota --help` is the full reference; `plota <command> --help` adds examples. The help
text lives in `src/cli/help.ts` and is published verbatim in https://plota.live/llms-full.txt.

**Exit codes.** `0` success. `1` the work failed: unreadable or unparseable input, a failed write,
a failed `critique` gate, or any file of a batch failed. `2` usage error (unknown command or flag,
bad value). Every failure prints one `plota: ...` line to stderr.

**Gating diagrams in CI.** `critique` exits 1 when a drawing is worse than you allow (lower score is
better):

```bash
plota critique 'docs/**/*.mmd' --max-score 1.5 --fail-on D7,crossings,feasibility
```

`--fail-on` takes defect codes (`D7_page_empty`, or the short `D7`), `crossings`, or `feasibility`
(overlaps, lost edges, routing failures). With several inputs each file is reported and the exit
code is 1 if any fails. GitHub Actions:

```yaml
- run: npm ci && npm run build:cli
- run: node dist-cli/plota.mjs critique 'docs/**/*.mmd' --max-score 1.5
- run: node dist-cli/plota.mjs render docs --out-dir build/diagrams -f png
```

**`critique --json` (stable shape).** One file gives an object; several give
`{ "passed": bool, "files": [{ "file": "...", ...object }] }`; a file that failed to compile is
`{ "error": "...", "passed": false }`. The object holds `title`, `width`, `height`, `score`,
`bands` (`struck`, `tracing`, `tidy`, `page`), `feasibility` (`lostEdges`, `routingFailures`,
`nodeOverlaps`, `containment`, `throughShapes`), `tie` (`bends`, `length`, `form`, `area`, `key`),
`crossings`, `defectCounts`, `defectCodes` (code to count, only those present), `defects` (raw
review detail), and the gate result `passed` and `failures` (strings; empty when passing). Fields
are added, never renamed.

---

## Compiler v2 & Dialects

- **13 Mermaid diagram types** (`SUPPORTED_TYPES` in `src/io/mermaidTypes.ts`): flowchart/graph, sequence, class, state, ER, C4 (`C4Context` … `C4Deployment`), `architecture-beta`, `block-beta`, `gitGraph`, mindmap, timeline, journey and requirement. Chart types (gantt, pie, xychart, …) are refused by name; data charts are `plota chart` / `create_chart`.
- **Decision Corridors & Return Loops**: Same-rank return loops (such as decision retry loops in HACCP) exit on non-colliding faces and avoid crossing through shape interiors (`0` self-intersections).
- **Serpentine & Folded Layouts**: Long extreme-aspect flows automatically fold into balanced rows (e.g. 2-row serpentine for HACCP, aspect 2.06:1, penalty score 1.95) with dedicated inter-row corridors.
- **Theme-Aware Geometry**: Frame titles, caption bands, and label knockouts dynamically scale with custom font sizes and letter spacing.

---

## Architecture

```
src/
  engine/     types.ts        the document schema — the contract everything shares
              store.ts        zustand + immer patches, undo/redo, every mutation
              shapes.ts       shape registry: one path generator per kind
              routing.ts      per-edge and whole-graph routing, labels, waypoints, hops
              router.ts       the obstacle-avoiding A* itself
              labelPlacement.ts  where a node's label goes (inside/border/outside)
              autosize.ts     content-aware node sizing (shared with the MCP server)
              transform.ts    selection maths: containment, rotation, scaling, layers
              snap.ts         grid snap + alignment guides
              theme.ts        the A9 look as named style keys
  canvas/     Canvas.tsx      the pointer state machine, ports, marquee, overlays
              NodeView / EdgeView / TextEditor / Transform / hitTest
  style/      labelGeometry.ts  ONE label layout pass, shared by canvas and exporter
              richText.ts     the inline markup parser
              themes / namedStyles / formatPainter / patch / typography
  stencils/   catalog.ts      the stencil kinds, their defaults and keywords
              bpmn / uml / erd / network / table / arrowheads / drawio
  io/         exportSvg · exportPng · exportPdf · exportDrawio · mermaid · serialize
              importDrawio · importLucid · importPlantuml · importSvg · importClipboard
              sniffDiagram.ts one classifier for paste AND file import
  data/       props · rules · csv · importModel · features.ts (feature bootstrap)
  ui/         Shell · Toolbar · Inspector · CommandPalette · ContextMenu · menuModel
              commandRegistry.ts  how features add commands, panels and overlays
              shortcuts.ts    the authoritative keyboard table
              HelpPanel / helpFeature   in-app help
  view/       minimap, rulers and guides, find, presentation, zoom, dark canvas
  ai/         ops · copilot · critique · outline · semantic · labels · providers
              COMMANDS.md     the AI command contract (also the MCP mapping)
  workspace/  names · capability · folder · handleStore · store · WorkspacePanel
              saving diagrams into a real folder, with a localStorage fallback
  figures/    the 31 diagrams as JSON, bundled at build time (Plota build only)
  cleanBuild/ the empty stand-ins CLEAN=1 swaps in for figures/ and docFigures/
  assets/     the icon catalogue (201 bundled icons) and image intake
```

### Deliberate design decisions

**A semantic document model, not flat SVG.** A diagram is nodes and edges. A
node has a `kind`, a rect, text, an optional style key into the theme and
optional overrides; an edge has two ends (node+port, or a free point), a routing
mode and optional waypoints. That is why moving a shape re-routes its
connectors, why morphing a shape keeps its text and its connections, why an
export can be read back losslessly, and why the AI layer and the MCP server can
reason about the document instead of pushing pixels.

**One shared label-geometry pass.** `style/labelGeometry.ts` is called by both
`canvas/NodeView` and `io/exportSvg`: same wrap, same line heights, same
baseline, same knock-out chip, same auto-fit solve. The auto-fit search runs on
a quantised 0.25 px ladder specifically so the two agree bit-for-bit and a
one-pixel drag cannot produce a font size that differs in the ninth decimal.
An export that differs from the screen is treated as a bug.

**Patch-based undo.** `store.mutate(label, fn)` runs an immer producer with
patches enabled and pushes `{undo, redo, label}`. Drags use `mutateQuiet` and
seal with `commit(label)`, so one gesture is one entry. An AI plan is applied
with `applyPlanTo` inside a single `mutate`, so it is also one entry.

**The router never cheats.** A returned path never enters the interior of any
obstacle, including the source and target shapes; every segment is axis-aligned;
the endpoints are exactly the requested port points. There is a guaranteed
escape ring outside the scene so the search always finds _some_ clean path
rather than falling back to a straight cut.

**Features register, they do not edit shared files.** `ui/commandRegistry.ts` is
the seam: `registerCommand`, `registerPanel`, `registerOverlay`. Panels appear
as extra tabs, commands appear in the palette _and_ in the context menu, and
overlays draw inside the canvas transform. Nothing in `Shell.tsx`,
`Toolbar.tsx` or `CommandPalette.tsx` has to know a feature exists — which is
what lets several people work on this tree at once.

**One classifier, one set of readers.** `io/sniffDiagram.ts` decides what a blob
is; `io/importClipboard.ts` reads it. The paste handler and the file importer
both go through them, so a file and a paste of the same bytes can never produce
different results.

**The keyboard table is data.** `ui/shortcuts.ts` lists every combo with the
module that binds it. `tests/shortcuts.test.mjs` fails if anything is `unbound`;
the Help panel is generated from the same table and `tests/helpPanel.test.mjs`
fails if anyone transcribes it by hand.

---

## How to add things

### A shape kind

1. Add the kind to `ShapeKind` in `src/engine/types.ts`.
2. Add an entry to `SHAPES` in `src/engine/shapes.ts`:

```ts
myKind: {
  label: 'My kind',
  group: 'flow',                                   // palette group
  path: (r) => `M${r.x},${r.y} …Z`,                // the outline
  decor: (r) => `<line … />`,                      // optional extra ink
  inset: (r) => pad(r, 10, 8),                     // text box inside the outline
  size: [180, 84],                                 // default drop size
},
```

3. Add it to a group in `SHAPE_GROUPS` if it should be in the palette and the
   `Insert …` commands.
4. Give it a theme entry in `src/engine/theme.ts` (or a stencil default style in
   `src/stencils/catalog.ts` — stencil kinds deliberately have no theme entry).

It then appears in the palette, the morph grid, the command palette, the
exporters, the auto-size solver and the MCP server's `list_shapes` with no
further work. Optional extras: `square: true` to lock the aspect ratio, an entry
in `AUTOSIZE_SKIP` if it is a container, an entry in `PASSTHROUGH_KINDS`
(`engine/routing.ts`) if connectors should route through it, and a draw.io style
mapping in `src/stencils/drawio.ts` for export.

### A command

```ts
import { registerCommands } from "./ui/commandRegistry"

registerCommands([
  {
    id: "thing.do", // stable — menus and agents reference it
    title: "Thing: do the thing",
    group: "Thing", // groups the palette and the context menu
    icon: "check",
    hint: "Ctrl+.", // display only; bind the key yourself
    keywords: "extra search terms",
    enabled: () => useEditor.getState().sel.nodes.length > 0,
    run: () => {
      /* one store.mutate = one undo entry */
    },
  },
])
```

It is immediately in `Ctrl/⌘ K`, and `menuModel.ts` can surface a whole group in
the context menu by name. A command with `enabled` renders disabled rather than
disappearing.

### A panel

```ts
registerPanel({
  id: "thing",
  title: "Thing",
  side: "left",
  order: 50,
  icon: "grid",
  render: () => createElement(ThingPanel),
})
```

Register it **twice** — once now and once on the next tick — because the Shell
subscribes to the registry in its own mount effect and the two orders are not
guaranteed. Every existing feature does this; copy `src/ui/assetsFeature.ts`.

`side: 'left'` panels are reachable programmatically (`useUI.setLeftTab(id)`);
`side: 'right'` panels are not, because the right rail's tab is component-local
state. `side: 'bottom'` is accepted by the registry and never rendered.

### A feature bootstrap

Put the registrations in an idempotent `initXFeatures()` and call it from
somewhere the chrome already imports — most do it from `src/data/features.ts`,
which `src/io/index.ts` imports for its side effect. Keep the module free of
JSX if you want its pure parts importable from `node --test`.

---

## How routing works

`engine/router.ts` is an A\* over a **visibility lattice**: the candidate lines
are the clearance borders of every obstacle plus the two port points. Direction
is part of the search state, so bends are costed correctly, and a ring outside
the whole scene guarantees a path exists.

`engine/routing.ts` wraps it:

- `resolveEnd` turns an edge end into a point plus an outward normal.
- `smartRoute` tries candidate face pairs and keeps the cheapest clean route.
  The obvious pair is tried first and wins immediately if it comes back clean
  with at most two bends and no meaningful detour — that turns the common case
  from sixteen A\* searches into one. Obstacles are windowed to the corridor
  between the ports, with an unwindowed retry if the windowed answer is dirty.
- `routeGraph` routes the whole page in four passes: learn the faces, distribute
  the attachment points along each face that carries more than one connector,
  re-route with the shared slots, then push overlapping interior runs into
  parallel lanes (9 px pitch), rolling back any shift that would enter a shape.
  Memoised on the geometry.
- `pathWithJumps` draws crossover hops; the convention is that horizontal runs
  jump vertical ones, so a crossing is drawn once.
- `segmentsOf` / `moveSegment` back segment dragging: the point count never
  changes, so a drag reshapes the route instead of littering it with points.

Only orthogonal, waypoint-free, node-to-node edges join the whole-graph pass.

---

## Tests

```bash
npm test                       # 421 assertions across tests/*.test.mjs
node --test tests/routingQuality.test.mjs
```

The suite runs on `node --test` against the TypeScript sources directly (Node's
type stripping). Two consequences: imports inside anything a test touches need
explicit `.ts` extensions, and a test can never import a `.tsx` file. Pure logic
therefore lives in `.ts` modules and the React file is a thin renderer over it —
`ui/helpFeature.ts` + `ui/HelpPanel.tsx` is the pattern.

Notable suites: `routingQuality` (objective route metrics), `labelPlacement` and
`autoFit` (the shared geometry), `menuModel` (every context-menu target),
`shortcuts` (nothing advertised is unbound), `helpPanel` (the help shortcut list
is generated), `importDrawio` / `importLucid` / `importFile` / `pasteMerge`,
`erd`, `stencils`, `conditionalFormat`, `transform`, `view`, the `ai*` set, and
`workspaceNames` / `workspaceCapability` / `workspaceFolder` — the pure half of
the folder workspace, the last of them driving every file operation against the
fake directory handle in `tests/fakeDirectory.mjs`.

### Browser harnesses

The Playwright scripts in `scratch` drive a running dev
server. They are ad-hoc but they are how UI claims get checked:

```bash
cd scratch
node claims.mjs         # keyboard, tools, toggles, menus — 30 assertions
node helpverify.mjs     # the Help panel: toolbar, F1, ?, palette, search, tasks
node walkthroughs.mjs   # the ERD and draw.io walkthroughs, end to end
node audit2.mjs         # every control in every panel has a title or a label
```

`scripts/verify-builds.mjs` lives in this repo instead, and checks the two
single-file builds and the workspace against a real Chromium:

```bash
npm run build:single && npm run build:single:clean
python3 -m http.server 5311 --directory dist-single-clean &
python3 -m http.server 5312 --directory dist-single &
node scripts/verify-builds.mjs
```

It asserts that the clean build opens on an empty canvas with no bundled figures
and no console errors, that the Plota build still lists 31 figures and opens one,
and — because Playwright cannot operate the native folder picker — drives the
workspace against a fake directory handle injected into the page, then removes
`showDirectoryPicker` entirely and checks that the fallback copy is what the user
actually sees.

They expect the dev server on `http://127.0.0.1:5199/` and Chromium at
`/opt/pw-browsers/chromium-1194/chrome-linux/chrome`, and they read state
through `window.__editor` (the store, exposed for exactly this).

---

## Saving: the folder workspace

`Workspace` (left rail, and the `Workspace` group in the command palette) is
where a diagram goes when you save it. It has two modes and it always says which
one it is in.

**Folder mode** — Chromium-based browsers on `https://` or `http://localhost`.
Pick a folder once and every save writes a plain `.json` file into it:
`Plant overview.json`, not an opaque id. The panel lists what is actually on
disk, opening a row reads that file back, and rename and delete act on the real
file. Save As asks for a name; a clash with something already in the folder
becomes `Plant overview 2.json` rather than overwriting a stranger's work. The
toolbar's Save writes to the folder too, once one is connected.

The directory handle is kept in IndexedDB (`diagrammer-workspace`), so the
workspace is still there after a reload. The _permission_ is not: browsers hand
a restored handle back in the `prompt` state, and only a click can re-grant it —
so the panel shows **Reconnect folder** rather than prompting on page load.

Autosave is off by default. Switched on, it writes the file that is already open
a few seconds after editing stops, it is visible in the panel with a **Stop**
beside it, and it turns itself off if a write fails.

**Fallback mode** — everywhere else. `showDirectoryPicker` is a Chromium API:
**Firefox and Safari do not implement it**, and no polyfill can (it hands out
real OS file handles). It also requires a secure context, which `https://` and
`http://localhost` are and **a `file://` page is not** — which matters here,
because the single-file build is made to be double-clicked off a disk. In any of
those cases the panel shows a `Browser storage` badge, says in one line why, and
offers the browser library (`src/io/savedDiagrams.ts`, `localStorage`) plus
explicit **Download .json** / **Open file…**. There is no folder button that
would silently do nothing.

> To get a folder workspace out of the single-file build, serve it rather than
> opening it: `npx serve dist-single-clean`, or any static host over https.

Files are the ordinary multi-page document JSON, so anything written here opens
again unchanged — and opens in the normal build too.

Layout: `src/workspace/names.ts` (filenames and collisions),
`capability.ts` (which mode, and why), `folder.ts` (every read and write, over
the narrow `WsDirectoryHandle` interface in `types.ts`), `handleStore.ts`
(IndexedDB), `store.ts` (state and autosave), `WorkspacePanel.tsx`, and
`index.ts` which registers the panel and commands through
`ui/commandRegistry.ts`. The browser API is never touched outside `store.ts`,
which is why `tests/workspaceFolder.test.mjs` can drive the whole of `folder.ts`
against the fake handle in `tests/fakeDirectory.mjs`.

---

## Known limitations

The honest list is
[`docs/user-guide/12-known-limitations.md`](docs/user-guide/12-known-limitations.md).
The ones that most often surprise a developer:

- PDF artwork is a raster at 200 dpi (the geometry is vector-exact); text in a
  PDF is not selectable.
- `registerOverlay({ layer: 'screen' })` and `registerPanel({ side: 'bottom' })`
  register successfully and are never rendered.
- Only SVGs this app wrote re-import as documents; a foreign SVG becomes one
  image node.
- Mermaid import understands `flowchart`/`graph` and `sequenceDiagram` only.
- Content-driven stencils (ERD entity, `table`, `umlClass`) draw their own body
  text, so the rich-text markup does not apply inside their rows.
- Two toolbar tooltips advertise keys the app does not bind (see the
  limitations page).

## License

Open source under the [AGPL-3.0](../LICENSE.md), commercial use included. What you
make with Plota is yours. Third-party parts: [`../THIRD-PARTY.md`](../THIRD-PARTY.md).
