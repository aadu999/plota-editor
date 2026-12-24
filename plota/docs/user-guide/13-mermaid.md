# 13. Mermaid diagrams

Plota reads Mermaid source and turns it into a normal, editable drawing: real
shapes, real connectors, frames for subgraphs. Once it is on the canvas it is
yours to move, restyle and export like anything you drew by hand.

## Bringing Mermaid in

Any of these work, and all of them read the same way:

- **Paste** — copy the Mermaid text (with or without a ```` ```mermaid ```` fence)
  and press `Ctrl/⌘ V` on the canvas. A paste merges into the current page.
- **Import** — `Import Diagram` in the toolbar (`Ctrl/⌘ O`) and choose an
  `.mmd` / `.mermaid` file, or drop the file onto the canvas. Import asks
  whether to add the drawing to this page or open it as a new document.

![A Mermaid flowchart pasted onto a new page](../../docs-site/shots/mermaid-paste.webp)

The title in the front matter (`title:`) names the page, and the direction you
wrote (`flowchart LR`, `TD`, …) is kept when you later run Tidy.

If something in the source could not be drawn exactly, the import summary says
what and why — an unknown shape word, for example, becomes a process box and
is named in the warning rather than passing silently.

## The 13 supported types

Each picture below is the editor's own export of a small chart of that type
(drawn by the `plota` CLI, which uses the same exporter — see
[the CLI chapter](14-cli.md)).

| Type | Header | What you get |
|---|---|---|
| Flowchart | `flowchart` / `graph` | Every Mermaid node shape, subgraphs as frames, link styles and labels |
| Sequence | `sequenceDiagram` | Lifelines, messages in rows, activations, notes, `alt`/`opt`/`loop`/`par`/`break` frames with their branches, `autonumber` |
| Class | `classDiagram` | Classes with their attributes and methods, inheritance, composition, aggregation, multiplicities |
| State | `stateDiagram-v2` | States, start and end markers, composite states as frames |
| Entity relationship | `erDiagram` | Entities with their attributes, crow's-foot ends |
| C4 | `C4Context`, `C4Container`, `C4Component`, `C4Dynamic`, `C4Deployment` | People, systems, containers, databases, boundaries |
| Architecture | `architecture-beta` | Services, groups and junctions |
| Block | `block-beta` | Blocks in their columns, including the cylinder and other block shapes |
| Git history | `gitGraph` | Commits in order, one lane per branch, merges |
| Mind map | `mindmap` (or an indented Markdown outline) | A tree around the root |
| Timeline | `timeline` | Periods in order, with sections |
| User journey | `journey` | Sections and steps, with who takes part and the score, coloured by score |
| Requirement | `requirementDiagram` | Requirements and elements with their relationships |

| | |
|---|---|
| ![Flowchart: a stock check with yes and no branches](../../docs-site/shots/mermaid-flowchart.webp) | ![Sequence diagram: four lifelines, numbered messages, a note, an alt frame and a loop](../../docs-site/shots/mermaid-sequence.webp) |
| ![Class diagram: Dog and Cat inherit from Animal, which shows its attributes and method](../../docs-site/shots/mermaid-class.webp) | ![State diagram with a composite state drawn as a frame](../../docs-site/shots/mermaid-state.webp) |
| ![Entity relationship diagram with attributes and crow's-foot ends](../../docs-site/shots/mermaid-er.webp) | ![C4 container diagram: a customer, a boundary with a web app, single-page app and database, and an e-mail system](../../docs-site/shots/mermaid-c4.webp) |
| ![Architecture diagram: an API gateway, a Lambda inside a VPC group, DynamoDB and S3](../../docs-site/shots/mermaid-architecture.webp) | ![Block diagram](../../docs-site/shots/mermaid-block.webp) |
| ![Git history: main and develop lanes with a merge](../../docs-site/shots/mermaid-gitgraph.webp) | ![Mind map around a central topic](../../docs-site/shots/mermaid-mindmap.webp) |
| ![Timeline with sections](../../docs-site/shots/mermaid-timeline.webp) | ![User journey: two sections of steps, each with its actors and a score out of 5](../../docs-site/shots/mermaid-journey.webp) |
| ![Requirement diagram: two requirements and an element with contains and satisfies links](../../docs-site/shots/mermaid-requirement.webp) | |

## What is refused, and why

Some Mermaid types are charts or grids rather than boxes and arrows. Drawing
them as shapes would produce something that looks parsed but is not the chart
you wrote, so Plota refuses them **by name** — the message says which type it
saw and lists the ones it supports:

`gantt`, `pie`, `quadrantChart`, `xychart` / `xychart-beta`, `sankey` /
`sankey-beta`, `packet` / `packet-beta`, `kanban`, `radar-beta`,
`treemap-beta` and `zenuml`.

Text with no diagram keyword and no connector syntax is answered with "not
Mermaid" rather than a guess.

## Large charts: an overview and a page per section

A flowchart with many sections gets hard to read as one drawing. When you paste
or import a flowchart that has **two or more subgraphs** and is past **80 shapes
or 100 connectors**, Plota draws it as written and offers, in the status bar,
to split it:

![The split offer in the status bar after pasting an 84-shape chart with four sections](../../docs-site/shots/split-offer.webp)

**Split into overview + details** adds an **Overview** page — one box per
section, with how many shapes it holds and how the sections connect — and one
page per section. Your original page is kept. Nothing is split until you click,
and the split is one undo step. The same command is in the palette
(`Ctrl/⌘ K` → "Split into overview + details") for any sectioned chart already
on the canvas, and `Go to linked page` jumps from an overview box to its page.

![The Overview page after the split: four section boxes, followed by one page per section in the page strip](../../docs-site/shots/overview-page.webp)

The CLI (`plota views`, or `plota render --views`) and the MCP server
(`import_mermaid_views`) produce the same overview and detail pages.

## Icons and service tiles

The Icons panel searches the bundled icon catalogue, including AWS, Azure and
GCP service marks; drop one on the canvas or onto a shape. The bundled **AWS
three-tier web app** template shows service tiles in use.

When a diagram is built through the [MCP server](15-mcp-server.md), icons are
applied for you: a node whose caption names a cloud service (CloudFront,
Lambda, DynamoDB, …) becomes that service's tile, and a caption naming another
product or technology gets its icon beside the label. Mermaid's own
`id@{ icon: "aws:lambda" }` syntax is honoured there too. Pass `icons: false`
to turn this off. Pasting Mermaid into the editor keeps plain shapes.

## Notes

A long note does not belong inside a box. Sequence, class and state notes are
drawn where Mermaid puts them, and flowchart comments such as
`%% cost db [$1.2k/mo]: Aurora Multi-AZ` become numbered notes with a badge.
Through the MCP server, give a node a `note` (or a list of `notes`) and it is
shown as a numbered marker on the shape with the full text in the notes panel;
the viewer lists every note on the page. See
[Notes and badges](16-notes-and-badges.md).

![The MCP viewer showing a cloud diagram with service tiles and two numbered note badges](../../docs-site/shots/mcp-viewer-tiles.webp)
