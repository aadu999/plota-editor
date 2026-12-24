/**
 * UI-FIXES-1 — the editor chrome at laptop widths, tile captions with Smart
 * Route off, and no leftover client wording in the shipped app.
 *
 *  1. At 1440, 1280 and 1024 px the toolbar overflowed and widened the whole
 *     editor, pushing the right panel off screen. The optional toolbar groups
 *     now give way into a "More" menu; `segmentsToHide` decides how many.
 *  2. A figure banner invented a "C2 — CONFIDENTIAL" badge when the author
 *     wrote none, and the Inspector / Export dialog suggested it as a
 *     placeholder.
 *  3. With Smart Route off, a connector leaving a service tile downwards ran
 *     straight through the tile's own caption.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { segmentsToHide } from '../src/ui/toolbarFit.ts';
import { routeEdge, captionedTile } from '../src/engine/routing.ts';
import { iconTileLabelBox } from '../src/style/iconTileGeometry.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { FIGKIT_SHAPES } from '../src/stencils/figkit.ts';
import { indexDoc, clearNodeIndex } from '../src/stencils/nodeContext.ts';

const ROOT = new URL('..', import.meta.url).pathname;

// ───────────────────────────────────────────── 1. toolbar fit

const order = ['a', 'b', 'c'];
const widths = { a: 100, b: 50, c: 80 };

test('everything stays on the bar when it fits, and no More button is charged', () => {
  assert.equal(segmentsToHide({ available: 1000, core: 770, widths, order, moreWidth: 40 }), 0);
});

test('segments leave in the stated order, the More button counted once', () => {
  // 230 of segments + 700 core = 930 > 900: one has to go, and then More costs 40
  assert.equal(segmentsToHide({ available: 900, core: 700, widths, order, moreWidth: 40 }), 1);
  assert.equal(segmentsToHide({ available: 850, core: 700, widths, order, moreWidth: 40 }), 2);
  assert.equal(segmentsToHide({ available: 760, core: 700, widths, order, moreWidth: 40 }), 3);
});

test('a bar too narrow for even the core hides every segment rather than looping', () => {
  assert.equal(segmentsToHide({ available: 100, core: 700, widths, order, moreWidth: 40 }), 3);
});

test('the shell cannot be widened by its toolbar', () => {
  const css = readFileSync(join(ROOT, 'src/ui/styles.css'), 'utf8');
  const shell = css.slice(css.indexOf('\n.shell {'), css.indexOf('}', css.indexOf('\n.shell {')));
  assert.match(shell, /grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    'an auto-sized grid column grows to the toolbar and pushes the right panel off screen');
});

// ───────────────────────────────────────────── 2. no invented badge

test('a figure with no badge gets no badge', () => {
  const { doc } = codeToDoc('mode: figure\ntitle: Order flow\n\nplane p "Plane" {\n  card a "A"\n}\n');
  const banner = doc.nodes.__banner;
  assert.ok(banner);
  assert.equal(banner.meta.figBadge, undefined);
  indexDoc(doc);
  const svg = FIGKIT_SHAPES.figBanner.decor({ x: banner.x, y: banner.y, w: banner.w, h: banner.h });
  clearNodeIndex?.();
  assert.ok(!/CONFIDENTIAL/i.test(svg), 'the banner drew a badge nobody wrote');
});

test('the badge the author writes is still drawn', () => {
  const { doc } = codeToDoc('mode: figure\ntitle: Order flow\nbadge: INTERNAL\n\nplane p "Plane" {\n  card a "A"\n}\n');
  const banner = doc.nodes.__banner;
  indexDoc(doc);
  const svg = FIGKIT_SHAPES.figBanner.decor({ x: banner.x, y: banner.y, w: banner.w, h: banner.h });
  clearNodeIndex?.();
  assert.match(svg, /INTERNAL/);
});

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

test('no client wording left in the shipped sources', () => {
  const hits = [];
  for (const dir of ['src', 'public']) {
    for (const f of walk(join(ROOT, dir))) {
      if (!/\.(tsx?|css|html|json|txt|webmanifest|svg)$/.test(f) || f.includes('/assets/icons/')) continue;
      const text = readFileSync(f, 'utf8');
      for (const re of [/C2 — CONFIDENTIAL/, /\bCIIC\b/, /HABv4/, /a9\.docx/, /fig11-first-time-activation/]) {
        if (re.test(text)) hits.push(`${f.slice(ROOT.length)}: ${re}`);
      }
    }
  }
  assert.deepEqual(hits, []);
});

// ───────────────────────────────────────────── 3. captions with Smart Route off

const crosses = (a, b, r) => {
  // an axis-aligned segment against a rect, strictly inside
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  return x1 > r.x && x0 < r.x + r.w && y1 > r.y && y0 < r.y + r.h;
};

for (const avoid of [false, true]) {
  test(`no connector runs through its own tile's caption (Smart Route ${avoid ? 'on' : 'off'})`, () => {
    const t = TEMPLATES.find((x) => x.name === 'AWS three-tier web app');
    const { doc } = codeToDoc(t.code);
    const nodes = Object.values(doc.nodes);
    const edges = Object.values(doc.edges);
    let checked = 0;
    for (const e of edges) {
      const { points } = routeEdge(e, doc.nodes, { obstacles: nodes, avoid, edges });
      for (const id of [e.from.node, e.to.node]) {
        const n = doc.nodes[id];
        if (!captionedTile(n)) continue;
        const band = iconTileLabelBox(n);
        for (let i = 1; i < points.length; i++) {
          assert.ok(!crosses(points[i - 1], points[i], band),
            `${n.text}: connector ${e.id} crosses its caption — ${JSON.stringify(points)}`);
        }
        checked++;
      }
    }
    assert.ok(checked > 10, 'the template has captioned tiles to check');
  });
}

test('a port the author pinned is still honoured with Smart Route off', () => {
  const t = TEMPLATES.find((x) => x.name === 'AWS three-tier web app');
  const { doc } = codeToDoc(t.code);
  const e = Object.values(doc.edges).find((x) => x.from.port === 's');
  assert.ok(e, 'the template has a downward connector');
  const pinned = { ...e, from: { ...e.from, soft: false } };
  const { points } = routeEdge(pinned, doc.nodes, { obstacles: Object.values(doc.nodes), avoid: false });
  const n = doc.nodes[e.from.node];
  assert.ok(points[1].y > points[0].y && points[0].x === points[1].x, 'a hard south port leaves downwards');
  assert.ok(Math.abs(points[0].x - (n.x + n.w / 2)) < 1);
});
