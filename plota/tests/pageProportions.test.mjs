/**
 * D7 — empty area and proportions (`docs/internal/architecture/80-defect-audit.md`).
 *
 * Three things are pinned here:
 *
 * 1. **The page is the drawing plus its margin.** The Mermaid importer floored
 *    every page at 640 × 480 and the code builder at 900 × 600, so a short
 *    left-to-right chart sat at the top of a page two thirds empty (`chain`:
 *    172 px of content on a 480 px page) and the CI/CD column used 420 of 900.
 * 2. **A snake is placed at the margin** like everything else, so the page's
 *    four margins are equal (it was left at the origin: 8 px on the right).
 * 3. **Long flows fold harder, and tall ones fold into two columns**, judged
 *    on the routed drawing: `chain` and `gen-flow-b` from 5.8:1 and 5.6:1 to
 *    under 3:1, `incident-response` from 0.26:1 to 1.2:1 — while `auth`
 *    keeps its two-row snake (its only no-worse fold turns it) and
 *    `cicd-pipeline` its column (no balanced cut that one connector crosses).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { measureRoutedGeometry, routedExtent } from '../src/layout/routedMetrics.ts';

const fx = (id) => mermaidToDoc(FIXTURES.find((f) => f.id === id).src).doc;
// the legacy constructor's serpentine and its page (A0 PR 7.2: the compiler's is judged against it per chart)
const fxLegacy = (id) => mermaidToDoc(FIXTURES.find((f) => f.id === id).src, { construct: 'legacy' }).doc;
const tpl = (id) => codeToDoc(TEMPLATES.find((t) => t.id === id).code).doc;
const shapes = (doc) => Object.values(doc.nodes).filter((n) => !n.hidden);
const bounds = (doc) => {
  const N = shapes(doc);
  const x0 = Math.min(...N.map((n) => n.x)), y0 = Math.min(...N.map((n) => n.y));
  const x1 = Math.max(...N.map((n) => n.x + n.w)), y1 = Math.max(...N.map((n) => n.y + n.h));
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
};

test('an imported short chart gets a page the size of its drawing, not 640 × 480', () => {
  for (const id of ['chain', 'auth', 'fanout', 'tree', 'parcel', 'delivery', 'gen-flow-b']) {
    const doc = fxLegacy(id);
    const b = bounds(doc);
    // every one of these was exactly 480 tall; gen-flow-b now folds to three
    // rows, and parcel (once decision ports were judged on the routed drawing)
    // to a 1.68:1 fold with no crossing — taller than that on their own; fanout's
    // portfolio drawing (OPTIMIZER-PORTFOLIO-1: its doubled lines gone) is 484 tall
    if (id !== 'gen-flow-b' && id !== 'parcel' && id !== 'fanout') assert.ok(doc.height < 480, `${id}: page ${doc.width}×${doc.height} around ${Math.round(b.w)}×${Math.round(b.h)}`);
    // the page ends one margin past the drawing (labels and side channels
    // can only push it further, never leave it short)
    assert.ok(doc.height >= b.y1 + 48 - 1 && doc.height <= b.y1 + 48 + 40, `${id}: bottom margin ${doc.height - b.y1}`);
    assert.ok(doc.width >= b.x1 + 48 - 1, `${id}: right margin ${doc.width - b.x1}`);
  }
});

test('a snaked chart sits at the margin, so its four margins are equal', () => {
  for (const id of ['chain', 'auth', 'delivery', 'gen-flow-b', 'parcel']) {
    const doc = fx(id);
    const b = bounds(doc);
    assert.equal(Math.round(b.x0), 48, `${id}: left ${b.x0}`);
    assert.equal(Math.round(b.y0), 48, `${id}: top ${b.y0}`);
    assert.ok(doc.width - b.x1 >= 47, `${id}: right margin ${doc.width - b.x1}`);
  }
});

test('a code diagram gets a page the size of its drawing, not 900 × 600', () => {
  for (const id of ['cicd-pipeline', 'incident-response', 'ecommerce-erd', 'order-state-machine']) {
    const doc = tpl(id);
    const b = bounds(doc);
    // the drawing includes its connectors: a fold's wrapping connector may run
    // round the far side of the second column (incident-response, M23)
    const far = routedExtent(doc);
    const x1 = Math.max(b.x1, far.x), y1 = Math.max(b.y1, far.y);
    assert.equal(doc.width, Math.round(x1 + 80), `${id}: width ${doc.width} for a drawing ending at ${x1}`);
    assert.equal(doc.height, Math.round(y1 + 80), `${id}: height ${doc.height} for a drawing ending at ${y1}`);
  }
});

test('a page never shrinks below MIN_PAGE', () => {
  const doc = mermaidToDoc('flowchart LR\n  A[One]').doc;
  assert.ok(doc.width >= 200 && doc.height >= 200, `${doc.width}×${doc.height}`);
  const code = codeToDoc('mode: flowchart\na "One"').doc;
  assert.ok(code.width >= 200 && code.height >= 200, `${code.width}×${code.height}`);
});

test('a long left-to-right flow folds to under 3:1 when the routed drawing is no worse', () => {
  for (const [id, was] of [['chain', { len: 616, bends: 0 }], ['gen-flow-b', { len: 2839, bends: 22 }]]) {
    const doc = fxLegacy(id);
    const b = bounds(doc);
    const ratio = b.w / b.h;
    assert.ok(ratio <= 3 && ratio >= 1.6, `${id}: ${Math.round(b.w)}×${Math.round(b.h)} is ${ratio.toFixed(2)}:1`);
    const m = measureRoutedGeometry(doc);
    assert.equal(m.crossings + m.overlaps, 0, `${id}: ${m.crossings} crossings, ${m.overlaps} overlaps`);
    assert.ok(m.bends <= was.bends, `${id}: bends ${m.bends}, two-row snake had ${was.bends}`);
    assert.ok(m.length <= was.len, `${id}: length ${Math.round(m.length)}, two-row snake had ${was.len}`);
  }
});

test('a fold never turns a left-to-right chart: auth keeps its two rows', () => {
  const b = bounds(fx('auth'));
  assert.ok(b.w / b.h > 3, `auth: ${(b.w / b.h).toFixed(2)}:1 — folded to four rows its main path runs down the page`);
});

test('a tall runbook folds into two columns that both read downwards', () => {
  const doc = tpl('incident-response');
  const b = bounds(doc);
  const ratio = b.w / b.h;
  assert.ok(ratio >= 0.62 && ratio <= 1.6, `incident-response: ${Math.round(b.w)}×${Math.round(b.h)} (${ratio.toFixed(2)}:1)`);
  const m = measureRoutedGeometry(doc);
  assert.equal(m.crossings + m.overlaps, 0, `${m.crossings} crossings, ${m.overlaps} overlaps`);
  // exactly one connector runs from the first column to the second, and it
  // is the step that leaves the first column's last rank
  const N = doc.nodes;
  const mid = b.x0 + b.w / 2;
  const left = (id) => N[id].x + N[id].w / 2 < mid;
  const across = Object.values(doc.edges).filter((e) => left(e.from.node) !== left(e.to.node));
  assert.equal(across.length, 1, `connectors between the columns: ${across.map((e) => e.id).join(', ')}`);
  assert.equal(N[across[0].to.node].y, Math.min(...shapes(doc).filter((n) => !left(n.id)).map((n) => n.y)),
    'the second column starts with the step the first column hands on');
});

test('a column with no balanced cut that one connector crosses keeps its column', () => {
  // cicd's quality gate sends "No" to rank 9, so every balanced cut is
  // crossed twice and the single-connector cuts (after ranks 2, 3, 9) are
  // ledges, not folds
  const b = bounds(tpl('cicd-pipeline'));
  assert.ok(b.h / b.w > 3, `cicd-pipeline: ${Math.round(b.w)}×${Math.round(b.h)}`);
});

test('a plain twelve-step pipeline in code folds in two, and a pinned one does not', () => {
  const steps = Array.from({ length: 12 }, (_, i) => `s${i} "Step ${i}"`);
  const links = Array.from({ length: 11 }, (_, i) => `s${i} > s${i + 1}`);
  const code = ['mode: flowchart', ...steps, ...links].join('\n');
  const folded = bounds(codeToDoc(code).doc);
  assert.ok(folded.h / folded.w < 3, `folded: ${Math.round(folded.w)}×${Math.round(folded.h)}`);
  const pinned = code.replace('s0 "Step 0"', 's0 "Step 0" [at: 80 100]');
  const column = bounds(codeToDoc(pinned).doc);
  assert.ok(column.h / column.w > 3, `pinned: ${Math.round(column.w)}×${Math.round(column.h)}`);
});

test('the same source folds the same way twice', () => {
  const a = tpl('incident-response'), b = tpl('incident-response');
  assert.deepEqual(shapes(a).map((n) => [n.id, n.x, n.y]), shapes(b).map((n) => [n.id, n.x, n.y]));
});
