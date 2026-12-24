# Visual defect audit

Measured detectors for the defect classes in
`docs/internal/architecture/80-defect-audit.md`:
doubled lines, connectors missing their glyph, frame titles crossed, facet
ports, arrowhead placement, jogs, proportions, foreign-frame crossings, and more.
They measure the **exported** SVG, so what they count is what a reader sees.

    PATH=<node 22>:$PATH tools/audit/run.sh [repo-root] [out-dir] [--png]

Writes `defects.json` (every instance with coordinates) and `summary.txt`.
`geom.sh`, `iconInk.sh` and `shot.sh` drive a headless Chromium through the
gstack `browse` binary (`~/.claude/skills/gstack/browse/dist/browse`); the
detectors themselves are plain Node: `detectors.mjs` (`analyseDiagram`, pure, also used by
`tools/review/`) and `detect.mjs`, the CLI over a render directory.

Mermaid charts are built with the reader's default options — what a paste ships (compact
sections up to 16 sections). `AUDIT_COMPACT=1` forces compact sections, `AUDIT_COMPACT=0` the
plain layout. (Before M14 an unset variable meant `compactSections: false`, so from `43b5a3f`
the audit had stopped measuring the default.)

For a before/after view of every diagram with a composite score, see
[`tools/review/`](../review/README.md).
