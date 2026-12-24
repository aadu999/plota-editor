# Changelog

Newest first. Dates are omitted deliberately — this repository has been worked
on in rounds rather than releases, and the version in `package.json` (0.1.0) has
not moved.

## 0.7.1 — a page for each diagram

- **Agents:** a build tool used to start a new document each time, so a set of
  diagrams ended as one page. Every build tool now takes `page:"Name"`; the other
  pages stay, and the same name redraws that page. After `add_page`, a build draws
  on the page just added.
- **Live canvas:** a new diagram never replaces your pages, and a script's work
  appears page by page as it runs, still as one undo step. The agent's link opens
  editor.plota.live; the offline editor is the second choice.
- **Share** copies every page, not only the open one, and always a link others can
  open, also from the editor on your own computer.

## 0.7.0 — your agent on the open canvas

- **`plota live`** connects a coding agent to the diagram open in the browser:
  all the MCP server's tools, one undo step per call, your own edits kept. The
  page asks before anything changes. Set up with
  `plota mcp --agent <id> --live --install`; guide chapter 21. The same tools are
  offered to browsers with WebMCP.
- **Large cloud diagrams** with nested frames are arranged as a whole: about half
  the crossings on our 37 test diagrams, and read from the top or the left.
- **Slides:** connectors avoid boxes and labels; two new lint codes, `LINKBOX`
  and `LINKTEXT`. The guided tour lights whole cards, in reading order.
- **Agents' calls** accept common other argument names and say what they ignored.
- **Security and speed:** odd input no longer slows the Mermaid reader, the layout
  review or the `.gitignore` reader; unknown shape kinds are refused.

## Unreleased — data charts

- **Charts are a node kind.** `kind: 'chart'` with `DNode.chart` (type, data,
  palette, title, unit, toggles, an optional raw ECharts `option`, sanitised to
  JSON) draws one of 16 chart types — bar, line, area, pie, donut, scatter,
  radar, funnel, gauge, heatmap, treemap, sankey, sunburst, candlestick,
  waterfall, combo — through Apache ECharts 5.6 (tree-shaken, SVG renderer,
  server-side rendering). `src/chart/compile.ts` holds the look: the document
  font and inks, the theme palette without near-duplicates, rounded bars, a quiet
  grid, value labels where they fit. The SVG is cached by inputs and size and is
  the same fragment on the canvas, in SVG/PNG/PDF/draw.io/HTML export, in the MCP
  server and the CLI. ECharts loads lazily (a separate `vendor-echarts` chunk);
  exports await `ensureChartsReady(doc)`, which is free for a chart-free page.
- Editing: Shapes → Data → Chart, quick insert ("chart", "bar", "pie" …), an
  Inspector section (type, CSV data, title, unit, palette, legend, labels,
  stacked/horizontal/smooth), and pasting a CSV/TSV table onto the canvas makes
  a chart. The interactive HTML page adds hover read-outs.
- Decks: the `chart` layout draws a real chart (`chart:{type, data}`; the old
  `data[{label,value,highlight}]` still works, now as real bars) and a new
  `dashboard` layout puts 2-4 charts under a KPI row. On a branded deck (an
  imported PowerPoint template or a brand kit) charts take the kit's chart
  colours (`brandChartPalette`; `palette: 'brand'` asks for them), and a
  template's content fit scales a chart's labels with its box.
- Agents: op `add_chart` and `update_node{chart}` (Copilot and MCP
  `apply_op_plan`), MCP `create_chart` (data → chart → export in one call),
  `skill://plota-charts`, and `plota chart data.csv --type bar -o chart.svg`.

## Unreleased — the diagram that would not move

- **"when i'm trying to move the diagram the waypoints are not moving."**
  Reported with a screenshot of 43 shapes selected and dragged: every
  hand-routed connector had stayed behind, so the drawing trailed a fan of long
  curves back to the coordinates it had just left.

  A waypoint is an absolute document point, and nothing carried it. That is
  correct when one end of a connector moves — the run stretches and the bend
  the user placed stays put — and wrong when the whole connector moves. The
  rule now, in `src/engine/edgeGeometry.ts`: a connector with **both** feet
  inside the transform travels with it, bends and all; one foot outside and it
  behaves exactly as before.

  Wired into all four gestures that move shapes — drag, arrow-key nudge, resize
  (bends keep their proportional place) and rotate (bends orbit the same pivot)
  — each mapping a snapshot taken at pointer-down rather than the live points,
  so rounding cannot accumulate and a drag returned to its origin returns the
  route to its origin.

  The same file fixed a second defect found on the way: `duplicateSelection`
  spread the source edge, which handed the copy the original's own waypoint
  *array instance*. Reshaping either connector silently reshaped its twin.
  `tests/edgeGeometry.test.mjs` pins both, including the "one foot outside"
  case that must not change.

- **"the copilot warning is still showing the user to configure localhost" —
  and then: "this is wrong right, user can allow editor.plota.live in their
  ollama allowed origin and it should be able to use ollama."** The second
  report is the one that matters, and it was correct.

  `https://editor.plota.live` showed "Blocked: an HTTPS page cannot call a
  plain-HTTP local server", with advice to reopen the editor on
  `http://localhost:5199` or put a TLS proxy in front of Ollama. **The diagnosis
  itself was false.** Loopback is a potentially trustworthy origin — MDN, "Mixed
  content": *local resources are considered to be from secure origins, just like
  HTTPS origins … including loopback addresses such as `http://127.0.0.1/` or
  `http://localhost/`* — so an https page fetching `http://localhost:11434` is
  not mixed content and is not blocked. The request goes out.

  What actually stops it is **CORS**: Ollama answers only the origins named in
  `OLLAMA_ORIGINS`. Adding `https://editor.plota.live` to it is exactly the fix,
  precisely as reported. And `corsHelp` has produced that instruction — the
  right command for the user's platform, with the origin ready to paste — all
  along. It never ran, because `mixedContent()` in `ollama.ts` short-circuited
  on any http URL from an https page and returned the wrong problem first.

  That predicate now excludes loopback, so the hosted editor probes localhost
  like anywhere else and a daemon that is up but refusing produces the
  `OLLAMA_ORIGINS` card instead of a dead end. `mixedContentHelp` is left for
  the case that genuinely is blocked — an https page pointed at a plain-http
  address on *another* host, such as `http://192.168.1.5:11434` — where it now
  says so, says why `OLLAMA_ORIGINS` cannot help there, and points at the
  loopback address that would work.

  Two further notes earned along the way. `corsHelp` now mentions Chrome's Local
  Network Access prompt (shipped in Chrome 142, October 2025) when the page is
  hosted: a public site reaching a loopback address needs that permission, and a
  dismissed prompt fails silently in a way that looks exactly like a CORS
  refusal. And auto-detection stays quiet for a hosted visitor who simply has no
  daemon — the original complaint — without writing off the ones who do.

  The first attempt at this fix made the wrong call twice: it silenced the probe
  on the theory that it could never succeed, then rewrote the advice on the same
  false premise. Both are gone.

- **The suite is green again — 1692 passing, 0 failing, 6 skipped.** Fourteen
  tests had been failing for four reasons, none of which was a defect the tests
  were written to catch:

  - **The bundled figure pack is not in this repository.** It is extracted from
    a customer specification that is not ours to publish, so `src/figures/*.json`
    and the manifest entries are absent while the generator and the format stay.
    Six tests asserted properties of a pack that was not there. They now skip,
    naming `npm run docfigures` as the command that would produce it
    (`tests/figurePack.mjs`), and run in full for anyone who has the document.
    One assertion was kept unconditional because it caught something real: the
    published `manifest.ts` said `count: 31` beside an empty `figures`, so
    anything trusting the header advertised 31 pictures and had none to show.

  - **A formatter had been run over ten files.** It flipped `'` to `"` and split
    object literals across lines, and seven source-pinning tests went red
    claiming actions were missing that were sitting right there. Those tests
    pin structure — which identifier, which argument, in which order — not
    quote style, so they now read their sources through `tests/sourceText.mjs`,
    which normalises exactly those two things and nothing else.

  - **One test assumed the machine had no Ollama.** It pointed the configured
    URL at a dead port, but detection falls back to the usual local addresses,
    so on any developer's own machine it found a real daemon and failed. It now
    refuses every fetch, which is the condition under test, on any machine.

  - **The picture context menu genuinely grew a twelfth root row**, over its
    budget of eleven. That row is "Replace icon…", promoted out of the Picture
    submenu on purpose, because an action buried in a submenu of a submenu is
    indistinguishable from one that does not exist. The budget now says twelve
    for that target and explains why; every other target is still capped, and a
    new assertion keeps the table itself under the ceiling.

## Unreleased — the icons the model asked for

- **"the copilot is telling all the icons are missed where as all of it is
  available."** True, and the model was never at fault. The captured
  qwen2.5-coder stream behind the report (926 tokens, valid JSON, now
  `OLLAMA_ICON_PLAN` in `tests/planCorpus.mjs`) emitted nine `kind:"icon"`
  nodes, each naming its AWS service in **`styleKey`** — `aws-s3`,
  `aws-lambda`, `aws-dynamodb`, `aws-api-gateway`, `aws-sns`, `aws-sqs`,
  `aws-kinesis`, `aws-eks`, `aws-rds`. `styleKeyOf` checks that field against
  the theme's key table, so all nine were dropped with a warning apiece, and
  the plan drew **0 of 9 icons** — while `findIconsOffline("aws-s3")` answers
  with the real, bundled Amazon S3 mark at score 950, one import away.

  Measured on that exact plan: **0 of 9 nodes with an icon before, 9 of 9
  after**, and 9 of the 17 warnings changed from "unknown node style key … —
  ignored" to "… is not a style key — read as the icon instead".

  Three rules, each with a test that fails when it is removed
  (`tests/aiIconRouting.test.mjs`):

  - **A non-theme `styleKey` is offered to icon search before it is
    discarded.** The gate is `findIconsOffline` scoring ≥ 800 — the line
    between the vendor-mark, cloud-mark and curated-alias tiers and a loose
    keyword match. Deliberately *not* `resolveIcon`, which is the drawing path
    and answers confidently for anything vendor-shaped: it returns a
    `cloud:aws-flow-arrow` tile for a word that names no service.
  - **An `icon` node with no icon falls back to its own caption.** "S3",
    "Lambda", "API Gateway" all score 950. Gated on `kind:"icon"` because that
    shape is a bare 92×92 glyph plate and draws an empty square without one; a
    `process` box called "DynamoDB" keeps its box. The 800 floor refuses
    "Store" (40) and "Store Data" (90) even inside `kind:"icon"`.
  - **An edge keeps the warning**, because an edge draws no picture and
    `aws-flow-arrow` has no offline hit at all. The message now names the eight
    edge styles that do exist, which the old one did not.

  The instruction side is fixed too: `SYSTEM_PLAN` now says a logo goes in
  `icon` and never in `styleKey`, with a worked `add_node` example and twelve
  icon words — every one of which is asserted to resolve, so the prompt cannot
  advertise a word the app rejects.

- **"i see the model streaming but the content presented is not what it
  streamed and after streaming it is showing something else."** One concrete
  mechanism found and removed. `copilotStore.propose` called `planEdit` a
  **second time** whenever a genuine vendor mark arrived mid-request — a whole
  second generation from a sampling model, so the panel had streamed plan A and
  then silently showed plan B, under a note that mentioned only icons. The
  re-plan was never needed: `applyPlan` resolves icon words at apply time and
  `resolveIcon`'s memo is invalidated by `vendorMarkRevision()`, so the *same*
  ops draw the upgraded mark — asserted by priming a `logos:aws-lambda` and
  watching the applied node's `image.src` change with the ops untouched.

  The rest of the report is not reproducible as a defect. Three runs of one
  prompt yielding 12, 18 and 17 operations is what a sampling model does; the
  paths that legitimately present ops the user did not watch stream — a
  validation retry, a plan salvaged from the reasoning, the rule-based
  fallback — each already announce themselves in `notes`.

## Unreleased — the other Mermaid diagrams, and Markdown mind maps

- **"Many mermaid diagrams are not parsed — I tried to paste mermaid mindmap it
  did not work, similar to many. Also the markdown mind map
  (markdownviewer.org/markmap-editor) when I copy this and try to paste, it also
  did not create a mind map."** Both true. The import path read `flowchart`,
  `graph` and `sequenceDiagram` and nothing else. Measured on a corpus of 14
  snippets taken from Mermaid's own docs plus 3 markmap documents
  (`tests/mermaidCorpus.mjs`): **2 produced a Doc and both were wrong** —
  `classDiagram` fell through to the flowchart reader as 6 shapes with 0
  connectors, and `quadrantChart` became 9 shapes and 2 connectors built out of
  its `x-axis Low Reach --> High Reach` lines. The other 15 answered
  "unsupported diagram type" or "no shapes found in the flowchart".

  Now **12 of 20 corpus entries import** and the remaining 8 are refused on
  purpose: `mindmap`, `classDiagram`, `stateDiagram-v2`, `erDiagram`, `journey`,
  `timeline`, `C4Context`, `requirementDiagram` and indented-Markdown outlines
  all build real documents, scoring 83.8 (timeline) to 100.0 (C4Context,
  requirementDiagram) on `layout/metrics.ts`, with zero overlaps and zero
  container violations throughout.

  Three things are worth knowing about how it is built:

  - **No second layout engine.** Every new reader produces the flowchart
    reader's own `FlowGraphIR` and hands it to `docOfFlowIR`, so container
    nesting, the scored placement search and edge-port selection are the ones
    already pinned by `tests/mermaidSubgraph.test.mjs`. That is why a composite
    `state Moving { … }` nests exactly like a `subgraph`, and why a mind map
    only had to supply a different candidate pool (`tree`, `radial`) and ask for
    the search to run with no containers present. On Mermaid's own `mindmap`
    example that search scores 91.8 against 88.8 for its own first candidate.
  - **The app's own models are reused, not shadowed.** An imported `erDiagram`
    is `erdEntity` nodes sized by `stencils/erd.erdEntitySize`, with mermaid's
    `string custNumber PK` rewritten to the app's `PK custNumber: string` and
    crow's feet taken from `stencils/erdRelations`, so it can be edited with the
    same inspector menu as an ERD drawn here. A `classDiagram` is `umlClass`
    with its members in `body` and the `--` line `stencils/uml.compartments`
    draws the divider on.
  - **A refusal names the type.** "Mermaid \"gantt\" diagrams are not supported
    yet — flowchart/graph, sequenceDiagram, mindmap, … are", from both the paste
    handler and the file importer, which no longer wraps that in a contradictory
    "not recognised as a diagram — tried …". Users cannot report a bug they
    cannot name.

  Pasted Markdown is the one reader with no keyword to key off, so its sniffer
  is deliberately the strictest thing in `io/sniffDiagram.ts` and runs last:
  at least 3 headings or list items, on at least 2 nesting levels, making up at
  least 60 % of the non-blank lines, and no table rule. Measured: the markmap
  editor's default document is 12 outline lines of 13 across 5 levels (92 %) and
  imports; an ordinary article with 4 headings of 12 lines (33 %) does not, nor
  does a heading over a table (20 %), a heading over prose (25 %), a flat
  shopping list (one level) or a paragraph (no outline lines at all).

  Skipped on purpose, and refused by name rather than approximated: `gantt`,
  `pie`, `quadrantChart`, `gitGraph`, `block-beta`, `xychart` and `sankey`.
  Those are charts and grids, not shape-and-connector drawings; mapping them
  onto nodes and edges would produce something that parses, measures well and
  is not the diagram the user pasted — which is exactly what the old
  `quadrantChart` behaviour was. `tests/mermaidTypes.test.mjs` (18 tests) pins
  the whole table, the metrics, the heuristic and every refusal message.

## Unreleased — connectors in front

- **"There is no option to bring all connectors to front over the shape."**
  There was one, per connector: `edge.z > 0` lifts a single line above the
  shapes. But a `group`/`lane`/`plane` is filled opaquely and paints over
  everything drawn before it, and on the bundled gallery 48 connector/container
  pairs are in exactly that position — in `k8s-cluster`, `e_frontend_backend_2`
  is painted as element #2 and the `cluster` group that swallows it as #11.
  Lifting them one at a time was the only cure. **Connectors in Front** is now
  a document setting (`Doc.edgesOnTop`): with it on, that same connector is
  element #17 and the group is #0. Off by default, so no saved diagram moves,
  and stored as absent rather than `false` so an untouched file is unchanged.
  It is on the View toolbar next to Crossovers, in the Inspector's Canvas
  section, and in the command palette. The split itself is one shared function,
  `view/edgeLayers.ts`, called by both `canvas/Canvas.tsx` and
  `io/exportSvg.ts` — the export and the screen cannot disagree, which
  `tests/edgeLayerPaintOrder.test.mjs` pins from both sides.

## Unreleased — one appearance control

- **"The dark light mode switch appears multiple places."** It did, and worse:
  three *different* ideas were all presenting as "dark". The application's own
  light/dark, which repaints the chrome; the dark-canvas preview, which dims
  the drawing on screen only; and "apply dark to the document theme", which
  rewrites the document and therefore changes exports. Two of them sat side by
  side in the toolbar drawing near-identical crescents, and a fourth thing —
  the document's colour palette — was labelled simply "Theme" in the Inspector.
  There is now one **Appearance** menu in the toolbar, grouped *This app* /
  *This drawing*, each row saying what it changes and whether exports follow.
  The Inspector's section is "Document palette", and the palette can find the
  modes by name ("Appearance: Light").
- **A toolbar dropdown would not close on a click in the drawing.** The canvas
  calls `stopPropagation` on its own pointerdown, so the bubble-phase listener
  on `window` never saw it and the menu stayed open behind whatever happened
  next. Every dropdown dismisses in the capture phase now.
- **The `</> Code` chip floated over open menus** for the same stacking reason
  the command palette did — a dropdown lives inside the fixed `.shell` and
  cannot out-rank a panel mounted on `<body>`. The small floating affordances
  step aside while a menu is open; the code pane itself stays put, because a
  menu is a moment.

## Unreleased — the second round of reports

- **Two identical moons.** The appearance switch and the dark-canvas toggle drew
  the *same glyph*, side by side, immediately before Presentation — which is
  why the theme control read as "clubbed with presentation mode". Dark canvas
  now has its own half-filled contrast mark, appearance moved into its own
  group behind a separator and carries the word Light / Dark / System, and its
  tooltip says which of the two does what. Presentation mode itself was not
  broken (F5, the button and Escape all worked); what leaked into it were the
  body-mounted panels — the `</> Code` chip, the AI bar, the navigator and the
  selection toolbar all floated over a presented page. They are hidden now.
- **The stray empty shape, found.** A double-click that landed on the canvas's
  own chrome — a page-resize band, a quick-add ghost, a spacing grip — fell
  through to the surface handler, which hit-tested for a node, found none, and
  created one. Measured: eight double-clicks on the right-edge band gave eight
  empty shapes and walked the page from 1400 to 2520, each one moving the band
  further away so the next attempt landed further out again. A bare *click* on
  a connector port did the same, being read as a connector dragged into empty
  space. Both fixed; a 30-gesture sweep now creates nothing.
- **The page no longer chases an outlier.** Even with the strays gone, one shape
  a long way from everything else dragged the whole sheet after it — the user's
  1433-wide page had become 4026. Growth now follows the body of the drawing
  and reports the outlier as clipped instead of chasing it, while staying
  convergent and order-independent.
- **Tidy destroyed sequence diagrams.** A sequence document's messages are not
  node-to-node connectors — the builder pins each to two absolute points — so
  the graph engine received four unconnected boxes, clustered them into a
  column, and left every lifeline and arrow behind. Sequence documents now get
  the only tidy their structure admits: actor columns re-spaced on an even
  pitch, with each lifeline, activation, fragment and message endpoint carried
  along and message rows untouched. A9 figure pages are refused outright, with
  the reason.
- **Connector labels were painted under the shapes.** Both renderers split
  connectors by `edge.z` and drew the under-group before the nodes, so an
  unlifted connector's label went down with its line: nineteen labels in the
  bundled gallery lay under a shape, six completely covered ("OrderPlaced"
  under *Request path*, "read through" under *State*). The line keeps its
  z-order — that is a design choice — and the label moves to its own layer
  above every shape, in the canvas and in the exported file alike.
- **"Saving to a folder is not an option" — it is, three of them.** The Figures
  panel's footer named the Workspace panel and left the reader to find it, and
  the rail truncated that panel's name to "Worksp…". The footer is now a link
  that opens it, and rail labels wrap instead of truncating: 13 of 13 read in
  full.

## Unreleased — tidy, legends, workspace, appearance, the page

- **Tidy Up did nothing, or made things worse.** Both, for different reasons.
  It picked its algorithm from the *leaf* graph while placing the *frames*, so
  a page of three grouped blocks was classified by one leaf's connections and
  laid out radially; no algorithm could express "keep my arrangement", so the
  only alternatives were a mile-tall column or a grid with connectors flying
  over it; and the quality score could not see what "ruined" means — the
  microservices template went from 1249×616 on a 1399×796 page to 1428×1173,
  off the sheet in both axes, **while the score went up**. Fixed by classifying
  the graph that is actually placed, adding a third in-place candidate scored on
  the same scale, and teaching the metric two things it was blind to: connectors
  struck through unrelated shapes, and how much of the drawing is on the page.
  Measured across twelve documents: three visibly better, none worse, nothing
  grows off its page. Where the drawing already beats every candidate the bar
  now says **"Already tidy — nothing beat your arrangement"** instead of
  "0 moved, quality 87 → 87", and spends no undo step.
- **The legend was drawn on top of the diagram.** Its origin was the constant
  (34, 640) and nothing ever checked it: on 4 of 9 templates it sat on the
  author's own shapes, and on 2 it hung off the page. It is now placed by a
  pure function against the content, the page, the title banner, the footnote
  band and every shape — below, then beside, then above, then the free corners,
  then a scan — and stays where you drag it as long as that spot is still
  clear. All 9 templates: 0 overlaps, 0 off-page.
- **Saving to a folder always worked from `file://`** — the panel simply refused
  to offer it. The claim that a page opened off disk cannot use the directory
  picker was never measured, only assumed; Chromium reports `file://` as a
  secure context, and a genuinely blocked picker *rejects* while this one opens
  the native dialog. The workspace now offers the folder there, plus
  **Save to file…** (pick a path once, every later save overwrites it),
  **Save all N pages to a folder…**, and — only where a different origin really
  is the fix — a copyable `python3 -m http.server` recipe.
- **A real light mode, for the whole application.** Every chrome colour was a
  dark literal on `:root`, and the one button that looked like a theme switch
  re-mapped only the drawing — hence "it only changes for the diagram".
  Light / Dark / System now sets `data-theme` on `<html>`, persists with the
  other view preferences, and follows the OS when asked. The light palette is
  designed rather than inverted (a deeper accent, veils that darken instead of
  lifting) and is asserted complete — a token declared for dark and forgotten
  for light would silently keep its dark value. A composited-contrast audit of
  every text node in the chrome reports **0** below AA in both modes.
- **The page sizes itself to the drawing.** Opt-in and only for new documents,
  so the 31 bundled figures are untouched: the page grows to contain anything
  moved past its edge (which the export used to drop silently) and returns to
  the size you last set by hand when the drawing retreats — one undo step with
  the gesture that caused it, and proven to converge against full-bleed chrome
  that is itself sized from the page.
- **The title bar has a colour.** A gradient and ink for the document's banner,
  per document and session-wide, with the ink derived through the existing
  contrast guardrails and rendered identically by both renderers. The default
  is exactly today's appearance, asserted byte-for-byte against a shipped
  figure.

### Found in the sweep afterwards

- **Loading one document onto another could only grow the page.** The code
  pane's "never shrink under the caret" rule was also applied to a *wholesale*
  replacement, so nine templates loaded in a row ratcheted to 1560×2048 and
  every later export carried the largest page ever seen. Each template now gets
  its own page whatever preceded it.
- **Committing a label edit after its shape had gone killed the canvas.**
  `updateNode` assigned into `d.nodes[id]` with no existence check while its
  sibling `updateNodes` already guarded, and the text editor deliberately
  flushes from an unmount handler — so a page switch, a template load or File →
  New during an edit threw out of a React commit and left no drawing surface at
  all. Four of eight probed paths died; all eight are clean.
- **Connector labels did not match between canvas and export** — every one sat
  10px lower on screen than in the file, some 20px wider, at a different weight,
  and the canvas never wrapped them. Both renderers now draw from one shared
  chip geometry: 0 differences across seven documents.
- **Clicking the canvas left an open label editor open**, draft uncommitted,
  despite the editor's own flush being written on the assumption that it
  closed. It closes now, on the same press that starts the marquee.

## Unreleased — the reported defects

Each of these was reproduced and measured before it was changed; the numbers
are in the module headers and the tests.

- **The colour panel was unreadable.** It injected its own stylesheet against
  `--surface`, `--line` and `--muted` — three variables this app does not
  define — so every fallback fired: white buttons and white inputs carrying the
  dark theme's pale ink, on a dark panel. It now uses the app's tokens. An
  alpha-compositing contrast audit of every text node in the panel reports
  **0** below 3:1 (it was reporting white-on-white).
- **The export menu's page-scope chips** ("This page", "All N pages …") had no
  CSS at all and fell back to the user agent's own button styling — a light
  chip with the UA's ink on a dark menu, which read as blank.
- **The Workspace panel's buttons overlapped.** They used `.mini`, which is the
  20×20 *icon* button, for text labels: "Save to browser", "Save as…",
  "Download .json" and "Open file…" were each squeezed to 20px and printed on
  top of one another. They are `.btn sm` now; measured widths 88/91/60/87/66px,
  **0** overlapping pairs.
- **Search now covers the product, not just the commands.** The palette could
  find "Insert process" but not the Server stencil, not the PostgreSQL icon,
  not page 2, and not a shape in the diagram on screen — typing the text on a
  box found nothing. It now also searches the stencil library, the 201 bundled
  icons, the panels, the pages, and every shape and labelled connector on the
  open page (running one selects it and centres the view). The relevance floor
  was raised too: a bare subsequence match let "postgres" return "Change shape
  to Start" and bury the real hit.
- **The palette appeared underneath the code pane.** `.shell` is
  `position: fixed`, so it is a stacking context and the palette's z-index 300
  is 300 *inside the shell* — it cannot out-rank a panel mounted on `<body>`.
  It now marks the body the way the export dialog already did.
- **`Ctrl+Z` in the code pane did nothing** — not the text, not the diagram, no
  history entry. The editor's value is owned by the DSL store and rewritten
  from outside on every "From canvas" sync, which clears the browser's own undo
  stack. `src/dsl/textHistory.ts` keeps an explicit history instead, coalesced
  per run of typing and stopping at line breaks, and restores the caret.
- **Iconify said only "unreachable".** The request was being made correctly and
  the failure was honest but useless: the three causes need three different
  actions. It now names the cause — an HTTP status, a timeout, or, for the
  single-file build opened from a `file://` URL, the fact that the browser
  blocks the request and that serving the file over http fixes it — and offers
  a mirror host and a retry.
- **Exports lost work silently, or carried a blank area.** The exported box is
  the declared page, so a shape past it was simply absent from the file (a node
  at y=1400 on a 1058-high page, no warning anywhere), and an oversized page
  brought its empty remainder along. `src/io/pageFit.ts` measures both, the
  Export dialog and the Inspector say which is happening, and one undoable
  click fits the page to its content.
- **The minimap is a navigator.** It could only pan. It now has zoom (buttons,
  wheel, and `+`/`-`/`0`/`F` on the keyboard), fit-to-content and
  fit-to-selection, three sizes, a content/page framing toggle, the selection
  drawn where it actually is with an arrow pointing at it when it is off
  screen, Alt-click to select a shape, and an amber count of the shapes that
  are off the page — the only place in the product where a shape that exports
  will drop is visible as such. The floating selection bar no longer parks
  itself on top of it.

## Unreleased — layout, colour, interaction, routing depth

- **Auto layout.** Nine algorithms (`src/layout/`) — layered/hierarchical, tree,
  force-directed, radial, circular, grid, swimlane, orthogonal and a `Smart`
  chooser that infers the diagram's intent — behind a one-click **Tidy Up**, a
  preview-then-apply flow, and a measured 0–100 quality score
  (`src/layout/metrics.ts`: crossings, bends, length, overlaps, alignment,
  spacing, containers, aspect, compactness).
- **Colour.** OKLab/OKLCH ramps with published, *measured* guarantees: every
  swatch clears WCAG AA on its own ink, stays on one side of the dark-canvas
  threshold, and separates by at least `categoricalFloor(n)` / `sequentialFloor(n)`
  ΔE — including under all three dichromacies. Sequential ramps now place their
  steps by a max–min search across the two bands rather than splitting down the
  middle, which is what used to collapse steps to ΔE 4 on half the themes;
  diverging ramps rotate the high hue away when the two seeds collapse under
  CVD, which is the only way an achromatic theme can carry one at all.
  Gradients, "Colour by …", "Make it colourful", and a CVD preview.
- **Editor interaction** (`src/interact/`). A contextual floating toolbar that
  flips to stay on screen, drop-a-shape-on-a-connector to splice it in,
  insert-between with room-making, ghost `+` quick-add on all four sides
  (`Alt+Arrow`), shape swap that keeps connectors, labels and style, select
  connected / select similar, and spacing handles that re-space a whole run in
  one undo step.
- **Routing depth** (`src/routing/`). Bus routing (spur → shared trunk → spur
  for connectors between two clusters, −15.7% shared ink on the fixture), edge
  bundling on exact lane pitch (spacing RMS error 3.24 → 0.00), a per-edge
  routing mode including the new `Smart`, deterministic label collision
  avoidance against shapes, handles and other labels, and a crossings pass
  (62 → 46 across the 15-document corpus, never worse on any document). Hops
  are drawn once per crossing now, not twice, and the exporter draws them at
  all — canvas and export share `edgePathD` and `labelPosFor`.
- **The library rail.** The left panel's tab strip scrolled sideways with no
  scrollbar; at thirteen panels only three and a half were ever reachable. It
  is now a vertical rail that shows every panel at once and stays put when the
  panel is collapsed. Palette thumbnails no longer print full-size decor text
  across the panel (`thumbDecor`), and the shape grid uses `minmax(0, 1fr)` so
  a long shape name can no longer push a column off the edge.

## Unreleased — documentation

- **In-app help.** A `Help` tab in the left panel, a `?` button at the right of
  the toolbar, `F1` and `?` shortcuts, and four `help.*` commands in the
  palette. It contains a five-step walkthrough, a searchable keyboard reference
  **generated from `src/ui/shortcuts.ts`**, a “how do I…” list where clicking an
  entry runs the real command, and a what's-new section.
  `tests/helpPanel.test.mjs` fails if the shortcut list is ever transcribed by
  hand instead of generated. New files: `src/ui/HelpPanel.tsx`,
  `src/ui/helpFeature.ts`.
- **A written user guide** in `docs/user-guide/` — twelve chapters plus an ERD
  walkthrough and a draw.io migration walkthrough, illustrated with real
  screenshots in `docs/img/`.
- **README rewritten** around the architecture, the extension points (how to add
  a shape, a command, a panel, a feature), how routing works, and the test and
  Playwright harnesses.
- **A collected known-limitations list**
  (`docs/user-guide/12-known-limitations.md`) instead of the old “known rough
  edges” paragraph, which had gone stale (it still claimed there was no rotate
  handle and that containers did not carry their children).

## 0.1.0 — routing rewrite

- New obstacle-avoiding router: A\* over a visibility lattice built from
  clearance borders, with direction in the search state so bends cost what they
  should, and a guaranteed escape ring so there is no “cut through everything”
  fallback. Invariants: no path enters an obstacle's interior (including its own
  endpoints' shapes), every segment is axis-aligned, endpoints are exact.
- **Whole-graph routing.** `routeGraph` routes the page in four passes — face
  choice, port distribution across each crowded face, re-route with the shared
  slots, then lane separation (9 px pitch) for interior runs that would overlap.
  Memoised on the geometry; hand-pinned ports are never moved.
- Cheap-path shortcut and obstacle windowing: the common case is one A\* search
  instead of sixteen, with an unwindowed retry when the windowed answer is
  dirty.
- **Crossover hops** (`J`): horizontal runs jump vertical ones, so a crossing is
  drawn exactly once regardless of render order.
- Segment dragging that reshapes a route without changing its point count;
  `Alt`-click to insert a waypoint; endpoint and label dragging.
- Self-connections draw a proper loop off a free face instead of a zero-length
  path.
- `tests/routingQuality.test.mjs` scores route sets objectively so the tuning
  cannot regress silently.

## 0.1.0 — text, labels and styling

- **Border and outside label placement**: the label sits on the outline with a
  knock-out chip behind it, or clear of the shape, with a side and an offset.
- **Auto-fit text** — `off` / `shrink` / `fit`, solved on a quantised 0.25 px
  ladder (clamped 6–48 px) so the canvas and the SVG exporter agree bit-for-bit.
  The Inspector shows the solved size beside the authored one; typing a size by
  hand switches the shape to `off`.
- One shared label-geometry pass (`src/style/labelGeometry.ts`) for the canvas
  and the exporter — same wrap, line heights, baseline and chip.
- Rich-text markup in labels: `**bold**`, `*italic*`, `_underline_`,
  `~~strike~~`, `` `code` ``, `[text](url)`, with escaping, literal code spans,
  a word-boundary rule that protects `snake_case`, and byte-for-byte round-trip
  for text with no markup.
- Typography controls (family, size, weight, colours, alignment, line height,
  tracking, case, padding), named styles kept on the document, the format
  painter (`Ctrl/⌘ Alt C` / `V`), and four built-in themes.

## 0.1.0 — cross-tool import and paste

- One content sniffer (`io/sniffDiagram.ts`) and one set of readers behind both
  the file importer and the global paste handler, so a file and a paste of the
  same bytes cannot disagree.
- **draw.io**: `<mxGraphModel>`, `<mxfile>` plain *and* deflate-raw+base64, and
  `<mxlibrary>`; geometry, style string → shape kind, labels, edges, arrow
  heads.
- **Lucidchart**: the `text/html` clipboard flavour, plain / URI-encoded /
  base64; blocks, lines, fills, strokes, fonts.
- **PlantUML**: declarations, every arrow spelling, `[*]` terminals, `title`.
- **Mermaid**: `flowchart` / `graph` and `sequenceDiagram`, in and out.
- **SVG**: our own exports round-trip to the exact document; a foreign SVG
  becomes one image node and says so.
- Imports merge at the viewport centre, nudged clear of existing shapes, in one
  undo entry, and the dialog reports the format, the counts and every
  approximation.

## 0.1.0 — ERD and stencils

- ERD entities as content-driven shapes: one attribute per body line, parsed as
  `MARKER name: type` with `PK` / `FK` / `PFK` / `UQ` / `NN` / `IX` drawn as
  chips, the type muted and right-aligned. The stencil draws rows and dividers
  together so they cannot drift apart.
- Six crow's-foot cardinality presets (`1:1`, `1:N`, `N:M`, `0..1`, `0..N`,
  `1:1..N`) plus swap-ends, on the panel and in the palette; the heads render on
  the canvas and in the SVG, PDF and draw.io exports.
- Entity auto-size, an attribute editor in the Stencils panel, a repair command
  for hand-built entities, and “drag off an entity into space” creating a
  related entity.
- BPMN 2.0 (14 kinds), UML (7), network (14) and `table` (1) libraries, with a
  live column overlay for tables.

## 0.1.0 — AI copilot

- A typed op vocabulary shared with the MCP server, a schema validator, a pure
  applier and a plan differ. Every plan is previewed as a canvas ghost and
  applied as **one** undo entry.
- Rule-based critique: fourteen checks, each finding carrying the op plan that
  fixes it (plus a fifteenth that needs a model).
- Outline / prose / notes / code → a laid-out diagram; semantic search, smart
  connect, semantic grouping, duplicate merging, label normalisation — all
  deterministic, all working with no model at all.
- Providers: `none`, **Ollama**, OpenAI-compatible, WebLLM, swappable at
  runtime. Connection failures are classified (`cors`, `offline`,
  `mixed-content`, `timeout`, `not-found`, `unauthorized`, `http`) with
  copy-pasteable remediation per platform — including the `OLLAMA_ORIGINS`
  case, distinguished from “daemon is down” by a `mode:'no-cors'` re-probe.
- Ollama 0.5.0+ is sent a JSON schema for the op plan; older daemons get
  `format: 'json'`. Invalid plans are fed back with their errors, then fall
  back to the deterministic router.
- The `⌘I` command bar, per-node action chips, and `src/ai/COMMANDS.md` as the
  written contract.

## 0.1.0 — context menu and Assets

- The context menu became a **pure model** (`src/ui/menuModel.ts`) with eleven
  targets: canvas, node, nodes, edge, edges, mixed, container, image, erd,
  table, page. Tests assert every activatable entry has a label and every action
  id has a handler.
- Commands registered through `commandRegistry` surface in the menu by group, so
  a feature gets menu entries for free.
- A unified **Assets** library: one search over shapes, stencils, icons,
  document images, named styles, bundled figures and saved diagrams, with
  recently-used pinned; plus the Assets toolbar menu with per-library counts.

## 0.1.0 — export options and pages

- An export dialog with document metadata, header/footer, faded reference
  overlay, transparency, padding, PNG scale, page scope and a live SVG preview;
  options persist on the document and every edit is one undo step.
- PDF export written by hand (no dependency): vector-exact page geometry,
  multi-page output and A4 tiling, with the artwork rasterised from the
  exporter's own SVG so the two always match.
- Multi-page documents: page strip, status-bar page selector, per-page export or
  one combined PDF, whole-document JSON.
