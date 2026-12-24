# 17. Presentations

Plota builds slide decks. A deck is an ordinary Plota document with one slide
per page, so every slide is editable like any diagram. You can start from a
built-in theme or from your company's PowerPoint template, present it in the
editor, and export it to PowerPoint.

There are three ways to make one:

- **In the editor**, from the **Decks** tab in the left panel.
- **With the command line**: `plota deck` turns a short outline into a finished
  deck ([chapter 14](14-cli.md)).
- **From an AI agent**: the `create_presentation` MCP tool and the
  `plota-presentation` skill ([chapter 19](19-agent-skills.md)).

## Start a deck in the editor

Open the **Decks** tab in the left panel. Its heading is **Presentation
templates**. It has two lists:

- **Your templates** — PowerPoint templates you imported and deck looks you
  saved. They are kept in this browser.
- **Built-in themes** — the seven themes below.

Each card has **New deck** (a sample deck in that look) and **Apply** (rebuild
the open deck in that look). The `⋯` menu holds the rest: **New deck from an
outline…**, **Duplicate**, **Export as agent skill (.zip)**, export as
`.potx` or `.pptx`, and, for your own templates, **Rename…**, **Edit template
(open its pages)**, **Restore previous version** and **Delete…**.

**Apply** asks first, because it rebuilds the slides: changes you made directly
on the slides since the deck was built are not carried over. **Undo** brings
the deck back.

Other ways in:

- An empty canvas shows **Start a presentation**, with chips for Aero, Studio
  and Midnight, your saved templates, **Import .pptx template…** and **More…**.
- The command palette (`Ctrl/⌘ K`) has **New presentation: <theme> theme** for
  each theme, and **New deck from template: <name>** for each saved template.

When the deck opens, a message says how many slides it has: press `F5` to
present, or `G` in the show to see all slides.

### From an outline

In a card's `⋯` menu choose **New deck from an outline…**. Type the title on
the first line, then one point per line, and press **Build deck**. Plota picks
a layout for each point from its shape:

| You write | Layout |
|---|---|
| `# Chapter` | section |
| `> A quote — who said it` | quote |
| A sentence that starts with a measured number, like `42% fewer tickets` or `$3M saved` (a bare count or a year, `3 teams…`, `2024 was…`, stays a sentence) | metric |
| `Title: a -> b -> c` | process |
| `Title: a; b; c` | bullets or cards |
| Any other sentence | statement |

The deck also gets a cover, an agenda when there are two or more chapters, and
a closing slide. A message then reports the slide count and the first problem
the slide check found, if any.

The command line takes the same outline as JSON:

```json
{
  "title": "Checkout this quarter",
  "audience": "engineering leads",
  "goal": "agree the next steps",
  "points": ["p95 latency fell 38%", "Availability was 99.97%", "Next: one-click refunds"]
}
```

```bash
plota deck outline.json -o talk.html --theme paper
```

The goal becomes the cover's subtitle and the audience its kicker. A point can
also be an object with `notes` (speaker notes). For full control, write a
**deck spec** instead (`{theme, meta, slides[]}`, one entry per slide with its
layout); the `plota-presentation` skill documents every field.

## Layouts and themes

Every slide uses one of 26 layouts. Each layout knows how much text fits in
each of its boxes, so text is fitted, not cut off.

| Layout | Use it for |
|---|---|
| `cover` | Open the deck |
| `agenda` | Show the structure up front |
| `section` | Divide chapters |
| `statement` | One message to remember |
| `quote` | A voice: customer, expert, principle |
| `metric` | One number carries the slide |
| `kpis` | Two to five headline numbers |
| `bullets` | A short argument in points, with an optional callout |
| `cards` | 3–8 parallel ideas, decisions or risks |
| `process` | Ordered stages, left to right |
| `steps` | A how-to or method, top to bottom, with detail per step |
| `timeline` | Dated milestones, history |
| `roadmap` | A plan by phase and workstream |
| `comparison` | Before and after, current and target |
| `tradeoff` | Weigh one option: pros, cons, verdict |
| `table` | Exact values across attributes |
| `chart` | A real data chart ([chapter 18](18-charts.md)) |
| `dashboard` | Two to four charts and a KPI row on one slide |
| `matrix` | Likelihood × impact, prioritisation |
| `architecture` | Components placed on a grid, with numbered notes |
| `diagram` | A real auto-laid-out diagram, from Mermaid or a Plota diagram |
| `sequence` | Messages between parties over time |
| `code` | Code or config itself |
| `team` | People: owners, team, contacts |
| `image` | A screenshot or photo with a caption |
| `closing` | The ask, next steps, contact |

`cover`, `section`, `quote` and `closing` are dark slides.

| Theme | Look |
|---|---|
| `aero` | Navy and teal; light content slides, dark cover and section slides |
| `studio` | Neutral editorial: near-black ink, one indigo accent, generous white space |
| `midnight` | Dark keynote style for stage and screen, cyan accent |
| `paper` | Warm editorial light: serif headings, terracotta accent, hairline cards |
| `ember` | Warm dark keynote: charcoal slides with orange and amber light |
| `ocean` | Corporate blue on white, square-ish cards with a top rule, dot-grid covers |
| `mono` | High-contrast black and white, square corners, one red signal colour |

On the command line, `--theme <id>` picks a theme, or takes a `theme.json`
written by `plota template import`.

### Add a slide or change its layout

In an open deck, the page bar ends in **+ Slide** instead of **+ Page**.

- **Add a slide.** Click **+ Slide**. A picker shows every layout, drawn in
  your deck's own theme, brand kit and template. Type to filter (`chart`,
  `timeline`, `compare`) and click one. The slide goes after the one you are
  on, filled with neutral sample text to replace. **Blank page** in the same
  dialog adds an empty page to draw on by hand.
- **Change a slide's layout.** With nothing selected, the Inspector's
  **Slide** section names the slide's layout; click **Change layout…** and
  pick another. The title, kicker, speaker notes and the slide's list
  (points, cards, steps, events, people, rows…) carry over to the new layout.
  If the list is too long for it, the slide keeps as many items as fit without
  overflowing. It is one edit: **Ctrl+Z** brings the old layout back.
- Both are also on a slide tab's right-click menu (**Change slide layout…**,
  **Add slide after…**) and in the command palette (**Add slide…**,
  **Change slide layout…**).

A slide drawn by hand has no layout to carry over: changing it replaces its
shapes with the layout's sample, after asking. **Apply template** rebuilds the
slides as they now stand, in their current order, including the ones you added
or re-laid out.

## The slide check (lint)

Every deck is checked slide by slide when it is built:

| Code | Severity | What it means |
|---|---|---|
| `OVERFLOW` | error | Text needs more height than its box |
| `OFFSLIDE` | error | Text leaves the slide |
| `TINY` | warning | Text smaller than 9 px |
| `CONTRAST` | warning | Small text below a 4.5:1 contrast ratio |
| `WORDBREAK` | warning | One word is wider than its box |
| `OVERLAP` | warning | Two text boxes overlap |
| `LINKBOX` | warning | A connector runs through a box |
| `LINKTEXT` | warning | A connector runs through a text or a label, or its own label covers a box |

The command line prints one line per problem, with the slide, the text and a
suggested fix, then a summary:

```text
deck: 6 slides · theme paper · 0 error(s) · 0 warning(s) · wrote talk.html
```

`plota deck talk.json --lint` checks without writing anything, and exits `1`
when there is an error. In the editor, the check runs when you build a deck from
an outline, and the message after the build shows the first problem.

## Your PowerPoint template

Plota can reproduce your company's PowerPoint template — its masters, layouts,
colours and fonts — and build decks on its own layouts.

**In the editor:** press **Import template…** in the Decks tab (or **Import
.pptx template…** on an empty canvas) and pick a `.pptx` or `.potx` file. A
dialog shows:

- a thumbnail of every layout it reproduced;
- the colours and the heading and body fonts it found, and the logo;
- fidelity notes, such as fonts to install for exact glyphs, or that a 4:3
  template was stretched to 16:9;
- **Template name**, **Tags** and **Description**;
- **Save to Presentation templates**, what to open next (a deck built on it,
  its pages to edit, or nothing), and **Also download an agent skill**.

**On the command line:**

```bash
plota template import brand.pptx --out brand --skill
```

```text
fidelity: 7/7 pages exact · nothing approximated · 6 designed slides used as layouts
wrote brand/template.diagram.json
wrote brand/theme.json
wrote brand/brand.json
wrote brand/SKILL.md
...
```

Then build on it:

```bash
plota deck talk.json --template brand/template.diagram.json -o talk.pptx
plota deck talk.json --theme brand/theme.json -o talk.html
```

`--skill` also writes an agent skill for the template (see
[Agent skills](19-agent-skills.md#a-skill-for-your-own-powerpoint-template)).
Password-protected files and old `.ppt` files are refused with a message that
says so.

### Save and reuse templates

In the editor, **Save deck as template…** (or **Save as template…**) in the
Decks tab saves the open deck's look: its theme, brand kit (colours, fonts,
logo, footer) and the layouts you tick. Fill in **Name**, **Description** and
**Tags**. Saving over an existing name keeps the previous version; bring it
back with **Restore previous version**. A deleted template can be brought back
with **Undo** in the message that follows.

To change a template, choose **Edit template (open its pages)**. The panel
then shows its colours, heading and body fonts, footer text, logo (upload one
under 400 KB) and where the logo sits, and which layouts decks may use.

The command line keeps its own library, in `~/.plota/templates` (or the folder
in `PLOTA_TEMPLATES_DIR`). A local MCP server reads the same folder.

```bash
plota template save brand.pptx --name "Northwind" --tags sales,board
plota template list
plota deck talk.json --template "Northwind" -o talk.pptx
plota template rm "Northwind"
```

## Brand kit

The **Branding** tab in the left panel has a **Presentation brand** section:
the brand kit decks are built with. It holds the colours (primary, secondary,
headings, text, background, dark slides), the chart palette, the heading and
body fonts, footer text, a disclaimer, slide numbers on or off, and where the
logo goes. **Load…** reads a `brand.json`, **Export** writes one, **Save kit**
keeps it in the browser.

On the command line, `plota deck … --brand brand.json` applies a brand kit, or a
patch over the theme's.

## Export

- **PowerPoint (.pptx).** `Export ▸ Export…` → **PowerPoint**: every page
  becomes a slide with native, editable text, shapes, tables and charts. A deck
  built on an imported template uses that template's own masters and layouts.
  Speaker notes, transitions (including Morph), click builds and rehearsed
  timings go into the file. On the command line: `-o talk.pptx`.
- **An HTML deck.** One offline file you can present from any browser, with
  the presenter view, builds, Morph and tours built in. Make it with
  `plota deck talk.json -o talk.html`, or press `W` (**Web**) in presentation
  mode to open the current deck as one. Add `#kiosk` to its address to start
  it playing on its own.
- **Plota JSON.** `-o talk.diagram.json` opens in the editor.

## Present

Press `F5` (or **Presentation mode** in the view toolbar or the palette). The
editor goes full screen and shows one slide at a time.

| Key | What it does |
|---|---|
| `→` `↓` `Space` `Enter` `PageDown` | Forward: the next build, chart step or flow step, then the next slide |
| `←` `↑` `Backspace` `PageUp` | Back |
| `Home` / `End` | First / last slide |
| `G` | All slides, as a grid |
| `P` | Presenter view |
| `N` | Speaker notes for this slide (you can edit them here) |
| `T` | Guided tour of the slide |
| `S` / `F` | Play the slide's flow step by step / flow animation on or off |
| `K` | Auto-play |
| `R` | Rehearse timings |
| `L` / `H` / `E` | Laser pointer / highlighter pen / erase the ink |
| `B` or `.` | Blank screen; any key or click brings the slide back |
| `W` | Open the deck as an HTML deck in a new window |
| `?` | The keys |
| `Esc` | Leave |

On a touch screen, swipe left or tap the right two-thirds of the screen to go
forward; swipe right or tap the left third to go back.

The bar at the bottom has the same controls as buttons, and a counter such as
`Checkout · 2/6`, with a `build 1/3` or `step 1/4` badge while a slide is still
playing.

### Presenter view

Press `P`. The presenter view shows:

- the time since the show started, and this slide's time against its rehearsed
  time, marked when you run over;
- the current slide, and the next one (or "End of the show");
- your speaker notes, which you can edit;
- **‹ Back** and **Next ›** buttons.

**Pop out** moves it to its own window for a second screen. If nothing opens,
allow pop-ups for the site.

**On a phone or tablet** the presenter view shares the screen with the slide:
under it in portrait, beside it in landscape. Your notes and large Back / Next
buttons stay; the slide thumbnails are hidden. On a small phone the bar keeps
only icon buttons on one line, and the counter shows the build or step as a
badge.

### Click builds

A build brings a slide's content in one group per click, like a PowerPoint
animation: a bullet with its dot, a card with its text and icon, a table row,
a connector with the second of the shapes it joins. A chart builds series by
series. A slide has at most 12 clicks.

Builds are set in the deck spec, per slide: `"build": true` (fade), or
`"appear"`, `"fade"`, `"fly"` or `"zoom"`, or `{"effect": "fly", "by": "all"}`
to bring the whole slide in at once. The editor plays them; there is no button
to set them up yet. They play in the editor, in the HTML deck, and in
PowerPoint as entrance effects.

### Morph transitions

With Morph, shapes that appear on two slides in a row move and resize from one
to the next instead of cutting. In the editor, run **Slide transition: Morph**
from the command palette on a slide (the others are **None**, **Fade** and
**Push**); in a deck spec, set `"transition": "morph"` on a slide or the whole
deck. The default transition is a fade.

Plota pairs shapes between the two slides by, in order: the same morph id, the
same text (a card titled "Gateway" on both), the same named id, and then the
closest match by kind, place and size. A connector moves when both its ends
move; a connector only the new slide has draws itself in.

In the exported `.pptx`, the slide uses PowerPoint's own Morph (PowerPoint 2016
or newer; older versions show a fade).

### Guided tours

A tour walks the audience through a diagram slide: the whole picture, then each
region (container, lane or zone) framed and lit with a caption, then the key
path step by step, then the whole picture again. It is made for you from the
diagram.

On any other slide the tour goes point by point: each card, bullet, milestone,
number or table row in reading order, its box, icon and words together, with the
conclusion last. A cover, a quote or a single statement is shown whole.

Press `T` (or **Tour**) in the show, or run **Guided tour of this page** from
the palette. In the tour, `←` `→` step by hand, `Space` pauses and `Esc` leaves.
In a deck spec, `"tour": true` turns it on for a slide; `{"autoplay": true}`
plays it when you reach the end of the slide and then moves on, and `stops`
lets you choose the regions and captions yourself.

### Rehearsed timings

Press `R` in the show and run through the deck. A chip shows the time on this
slide and in total. Press `R` again to save: each slide keeps its time (the
change can be undone). The timings are then used by:

- **Auto-play** (`K`), which moves on when a slide's time is up (8 seconds when
  a slide has no time);
- the presenter view, which shows each slide's time against its plan;
- the exported `.pptx`, as PowerPoint's own auto-advance times.

In an HTML deck, rehearsing offers **Save timings to the editor** (when it was
opened from the editor) or **Download a timed copy**.

## Limits

- Slides are 16:9. A template in another shape is stretched to fit, and the
  import says so.
- Changing a slide's layout rebuilds that slide from its content: edits made
  directly on its shapes (moved boxes, recoloured text) are not carried over.
- Click builds and tour stops are set in the deck spec; the editor plays them
  but has no controls to author them yet.
- Lint results in the editor show only in the message after an outline build;
  the command line prints them all.
- Templates saved in the editor live in that browser's storage. Export a
  template (`⋯` → **Export template**) to keep or share it.
