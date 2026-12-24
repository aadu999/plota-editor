# docs.plota.live

The public documentation site. Static HTML, no framework, one build-time
dependency (`marked`).

```bash
npm run docs:build     # docs/user-guide/*.md  →  docs-site/dist/
npm run docs:shots     # rebuild the clean app, retake the editor screenshots
npm run docs:renders   # rebuild the CLI, redraw the Mermaid pictures and the MCP viewer shots
```

## Where the content comes from

`docs/user-guide/` is the source of truth and stays that way. It is the thing
reviewed in pull requests, the thing the in-app Help panel is checked against,
and the thing a developer reads in the repository. `build.mjs` renders it; it
never becomes a second copy to keep in sync.

Adding a chapter means adding the file **and** listing it in `CHAPTERS` (or
`WALKTHROUGHS`) in `build.mjs`. An unlisted chapter fails the build rather than
quietly going unpublished — `tests/docsSite.test.mjs` catches it before that.

The build also rewrites links for the web: `08-import-and-export.md#svg` becomes
`/import-and-export/#svg`, heading ids match GitHub's so every anchor already
written in the guide keeps working, and a link it does not recognise is reported
instead of shipped.

## Screenshots

**Images come from `docs-site/shots/`, and nowhere else.** The guide links
them as `../../docs-site/shots/<name>.webp`, so the same picture shows on GitHub
and on the site.

The guide's original screenshots (`docs/img/`, removed in DOCS-2) were taken
from the customer-branded build and showed a customer's real diagram watermarked
with a classification marking. Publishing those is a disclosure, not a branding
slip, so the build reads no other image directory. A figure whose image is
missing is **dropped from the page** and listed at the end of the build.

Pages that link internal engineering documentation (`docs/internal/`, the
progress log, the architecture notes) **fail the build**: how the layout works
inside is not published.

`shots.mjs` retakes the editor pictures (WebP, a 1440 × 900 window at 2×):

- from the **clean edition** (`npm run build:single:clean`), which exists so no
  customer name, classification or bundled figure is in the bundle at all;
- against the bundled **AWS three-tier web app** template, so the pictures show
  something a reader can reproduce in two clicks;
- in a **fresh browser profile** with the model-server ports blocked. Both
  matter: an early run reused a profile, the app had saved a connection to a
  model server on that machine, and the next run published the operator's own
  model name into the documentation.

It drives Chromium over the DevTools protocol — Node 22 has a global
`WebSocket`, and Chromium is the one Playwright already downloaded for the
browse tooling. Set `CHROME_PATH` if it is somewhere else. The export dialog's
badge field is filled with neutral text before its picture is taken, because
its placeholder is a classification marking.

`renders.mjs` draws the rest:

- `mermaid-<type>.webp` — one picture per supported Mermaid type, from the
  conformance fixtures, through the `plota` CLI (`render … -f png`);
- `mcp-viewer-*.webp` — the MCP App viewer showing real tool results: the server
  is spawned over stdio, its viewer resource loaded into a minimal MCP Apps host
  page and captured. Needs `../mcp-diagram-server/dist` (its own build).

## Deploying

A separate Cloudflare Pages project from the app, so a docs change cannot
redeploy the editor:

```bash
npm run docs:build
npx wrangler pages deploy docs-site/dist --project-name plota-docs
```

`docs.plota.live` is attached to that project as a custom domain.
