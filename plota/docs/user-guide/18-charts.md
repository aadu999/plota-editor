# 18. Data charts

Plota draws data charts from a table of numbers: bar, line, pie, sankey and 16
more. A chart is a shape like any other. It can sit in a diagram or on a slide,
it exports as SVG, PNG or an animated HTML page, and it becomes a native,
editable chart in PowerPoint.

## The 20 chart types

| Purpose | Types |
|---|---|
| Compare | Bar (also ranked, horizontal bars), Lollipop, Radar, Bullet |
| Trend | Line, Area, Slope, Bar + line (`combo`), Candlestick |
| Part to whole | Donut, Pie, Stacked 100%, Treemap, Sunburst, Waterfall |
| Distribution | Scatter, Heatmap |
| Flow | Sankey, Funnel |
| KPI | KPI + sparkline (`kpi`), Gauge, Actual vs target (`bullet`) |

The names in brackets are what `--type` takes on the command line. It also
accepts common synonyms such as `column`, `doughnut` and `bridge`.

## Add a chart in the editor

Open the **Charts** tab in the left panel. It shows a gallery grouped by
purpose (Compare, Trend, Part to whole, Distribution, Flow, KPI), drawn in your
document's theme.

- **Click** a card to insert that chart in the middle of the view, or **drag**
  it onto the canvas. It starts with sample data and plays its entry animation,
  and the Inspector opens on it.
- **Design** above the gallery picks the preset new charts get.
- **Paste data**: paste rows into the box (`Month, Sales, Cost` on the first
  line, then `Jan, 12, 9` …) and press **Make chart**, or press **Import CSV**
  to read a `.csv`, `.tsv` or `.txt` file.
- **Chart from selection** turns a selected table, or a text box holding CSV,
  into a chart.

You can also paste a table straight onto the canvas: copy cells from a
spreadsheet (or CSV text) and press `Ctrl/⌘ V`. Plota makes a chart from it.

From the command palette (`Ctrl/⌘ K`): **Charts: open the gallery**, **Insert
chart**, **Chart from the selected table**, **Play chart animation** and
**Chart motion on canvas: on / off**. Typing "chart" in the canvas quick
insert offers one too.

### Which type you get

When you paste data, Plota picks the type from its shape. You can change it
afterwards.

- `source, target, value` columns → sankey
- `open, close, low, high` columns → candlestick
- a first column of numbers → scatter
- categories that look like dates (years, `Q1`, month or weekday names) and
  more than four of them → line
- one series of six or fewer values that add up to 100 (or 1) → donut
- anything else → bar

## Your data

- The **first row** is the header and the **first column** holds the
  categories. Each other column is one series.
- Commas, semicolons, tabs and `|` all work as separators. Quoted fields are
  fine.
- Numbers can be written as people write them: `$1,200`, `12%`, `3.4k`, `2M`,
  `(5)` for a negative.
- Some types want a particular shape: sankey takes `source, target, value`;
  treemap and sunburst take path columns then a value; candlestick takes
  `date, open, close, low, high`; scatter takes `x, y` (and an optional size).
  The Inspector shows a hint for the chosen type.
- Limits: 2,000 rows and 60 columns.

```csv
quarter,revenue,cost
Q1,61,40
Q2,72,44
Q3,80,50
Q4,97,52
```

## Edit a chart in the Inspector

Select a chart and the Inspector opens on its **Style** tab with three groups.

**Data**

- **Title** — write the finding, not the topic ("Q4 was the best quarter").
- **Subtitle** — units or source. **Unit** — `%`, `ms`, `$`…: a currency goes
  before the number, anything else after it.
- The data grid: edit cells in place, and use **+ Row**, **+ Series**,
  **− Row**, **− Series** or **Import CSV**. Paste CSV or TSV into the box under
  it to replace the data. **Expand** opens a larger data editor.
- ▶ plays the chart's entry animation.

**Type & style**

- The chart type, as a row of icons.
- **Design** — the preset (below), and **Palette**.
- **Legend** (auto, top, bottom, right, off) and **Value labels** (auto, on,
  off).
- **Stacked** (bar, line, area, Bar + line), **100%** (bar, area, Bar + line),
  **Horizontal** (bar, waterfall) and **Smooth** (line, area, Bar + line), where
  the type supports them.

**Annotations** point at what matters. Choose a kind and press **+ Add**:
**Target line**, **Average line**, **Pin the max**, **Pin the min**, **Pin a
point**, **Shaded band** or **Callout**. Each can carry a label. A chart takes
up to 12.

**Motion** — see [Animation](#animation).

### Presets and palettes

| Preset | Look |
|---|---|
| `clean` | Quiet grid, soft rounded marks — the default |
| `bold` | Heavier marks, gradients, soft shadows — for slides |
| `editorial` | Key series in colour, the rest grey, lines named at their ends |
| `minimal` | No grid, direct labels — for dashboards and small multiples |

Palettes: **Theme** (the document theme's series colours), **Brand** (your
brand kit), **Vivid** (a colour-blind-checked set), **Spectrum**, **Cool**,
**Warm** and **Mono**. On the command line, `--palette` also takes a list of
colours: `--palette "#0a7,#f80"`.

## Animation

Charts can animate in: bars grow, lines draw, slices sweep.

In the Inspector's **Motion** group, tick **This chart moves**, then choose:

- **Entry**: Natural (each type's own), Grow, Draw, Sweep, Fade in or Rise;
- **Duration**: Fast, Normal or Slow;
- **Easing**: Smooth, Snappy, Gentle, Spring or Linear;
- **Stagger**: point by point, series by series, or all at once;
- **Story**: reveal the chart one series or one category at a time. Each step
  can have a **caption**, shown in place of the subtitle while that step is on
  screen. Heatmap, treemap, sankey, sunburst, gauge, scatter, candlestick and
  KPI charts have no steps; they enter whole.

Where it plays:

- **On the canvas** when you insert a chart, press Play, or reach its slide.
  Opening a document does not animate it. **Motion on canvas** (or your
  system's reduced-motion setting) turns it off on the canvas; exports keep it.
- **In presentation mode** a chart plays as its slide arrives. With a story,
  `→` shows the next step before moving to the next slide.
- **In an HTML page or HTML deck** a chart plays when it scrolls into view.
  With a story, a click or `→` shows the next step.
- **In PowerPoint** an editable chart with motion settings gets an entrance
  effect (bars wipe up, lines wipe in from the left, pies use a wheel), and a
  series story builds one series per click.
- SVG, PNG and PDF show the final frame.

## On the command line

```bash
plota chart sales.csv -o sales.svg                         # type picked from the data
plota chart rev.csv --type bar --preset bold --highlight Q4 --mark max \
  --title "Q4 was the best quarter" -o revenue.svg
plota chart latency.csv --type line --unit ms -o latency.png
plota chart revenue.csv --target 90:Plan -o revenue.html   # an animated page
plota chart regions.csv --type line --story series -o story.html
plota chart rev.csv -o rev.diagram.json                    # open it in the editor
```

```text
chart: bar · Q4 was the best quarter · wrote revenue.svg
```

| Option | Meaning |
|---|---|
| `--type <t>` | The chart type (default: picked from the data) |
| `--title`, `--unit` | Title, and the value unit |
| `--preset`, `--palette` | Design preset and colours |
| `--size WxH` | Size in pixels (default `520x320`) |
| `--stacked`, `--percent`, `--horizontal` | Stack the series, stack to 100%, lay bars sideways |
| `--target n[:label]` | A dashed target line |
| `--mark max,min,average` | Pin those values |
| `--highlight a,b` | Draw these categories (or series) in colour, the rest muted |
| `--callout "cat=text"` | Pin a sentence to a category |
| `--animate`, `--duration`, `--easing`, `--stagger`, `--story` | Motion for the HTML page |
| `--still` | No motion |

The input can be CSV, TSV, or a JSON chart spec (`{type, title, data, …}`).
`-` reads standard input. A file with no table in it fails with "no table
found", exit code `1`.

Highlighting a category (`--highlight`) is available from the command line, a
chart spec and the MCP tools; the Inspector has no control for it yet.

## From an AI agent

The `create_chart` MCP tool draws a chart and exports it in the same call; the
`plota-charts` skill ([chapter 19](19-agent-skills.md)) teaches an agent to
pick the type, write the insight as the title and annotate it.

## Charts in decks and PowerPoint

On a slide, use the `chart` layout for one chart or `dashboard` for two to four
charts with a KPI row ([Presentations](17-presentations.md)).

In an exported `.pptx`, bar, line, area, Bar + line, pie, donut, scatter, radar
and waterfall charts are **native PowerPoint charts** with their data in an
embedded workbook, so they stay editable. The other types (heatmap, treemap,
sankey, sunburst, candlestick, gauge, funnel, lollipop, slope, bullet and KPI)
are placed as pictures.
