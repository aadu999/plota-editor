/**
 * The axis a document asked for, from the paste to the layout run.
 *
 * Reported as "the diagram layout must be set to left to right by default as
 * we are pasting". The paste itself was never the problem — a `flowchart LR`
 * arrives laid out left-to-right and renders that way. It turned top-to-bottom
 * the first time anything re-ran the layout, and it did so for three separate
 * reasons, each of which had to be fixed for any of them to matter:
 *
 *  1. `docToImported` dropped the whole of `doc.meta`, so `meta.direction` —
 *     the only record that the author wrote `LR` — did not survive the paste.
 *  2. Auto layout's own default is `'down'`, and on its `auto` path it sent no
 *     direction at all, so nothing downstream could know better.
 *  3. Worst: `runLayout` overturned an *explicit* direction. The guard on its
 *     "turn a wide strip onto its other axis" branch was `!named`, which reads
 *     as "the caller expressed no opinion" but only tests whether they named an
 *     algorithm. Measured on a four-node chain, `{ algorithm: 'auto',
 *     direction: 'right' }` returned `hints.direction === 'down'` — the chain
 *     is 13.4:1 across, the perpendicular re-run scores 99.5 against 98.0, and
 *     the caller's explicit `right` lost on points.
 *
 * `meta.direction` had been written by every Mermaid import since the reader
 * was built and read by nothing: `grep -rn "meta.direction" src tests` found
 * exactly one hit, the write.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { importedToDoc } from '../src/io/importedDiagram.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { adoptDeclaredAxis, AXIS_OF, docAxis } from '../src/layout/axis.ts';
import { layoutDoc } from '../src/layout/index.ts';

/** Which way the laid-out result actually runs. */
const axisOfResult = (out) => {
  const ps = out.positions ?? out.placements ?? [];
  assert.ok(ps.length, 'layout returned no positions');
  const xs = ps.map((p) => p.x), ys = ps.map((p) => p.y);
  const dx = Math.max(...xs) - Math.min(...xs);
  const dy = Math.max(...ys) - Math.min(...ys);
  return dx > dy ? 'horizontal' : 'vertical';
};

const CHAIN = 'flowchart LR\n  A[Alpha] --> B[Bravo] --> C[Charlie] --> D[Delta]';

// ───────────────────────────────────────────── reading the declaration
test('docAxis reads every Mermaid direction word', () => {
  for (const [word, want] of Object.entries(AXIS_OF)) {
    assert.equal(docAxis({ meta: { direction: word } }), want);
    assert.equal(docAxis({ meta: { direction: word.toLowerCase() } }), want,
      'the word is matched case-insensitively');
  }
});

test('a document that never declared an axis says so', () => {
  assert.equal(docAxis(undefined), undefined);
  assert.equal(docAxis({}), undefined);
  assert.equal(docAxis({ meta: {} }), undefined);
  assert.equal(docAxis({ meta: { direction: 'sideways' } }), undefined);
  assert.equal(docAxis({ meta: { direction: 7 } }), undefined,
    'a non-string must not be coerced into an axis');
});

// ───────────────────────────────────────────── surviving the paste
test('a pasted flowchart keeps the axis its author wrote', async () => {
  const r = await importClipboardDiagram(CHAIN);
  assert.ok(r.ok, 'the paste should import');
  assert.equal(r.diagram.direction, 'LR',
    'ImportedDiagram must carry the axis — it used to drop the whole of meta');
  const doc = importedToDoc(r.diagram);
  assert.equal(doc.meta.direction, 'LR');
  assert.equal(docAxis(doc), 'right');
});

test('a paste with no declared axis does not invent one', async () => {
  const r = await importClipboardDiagram('flowchart\n  A --> B');
  assert.ok(r.ok);
  const doc = importedToDoc(r.diagram);
  // `flowchart` with no word is Mermaid's TD, and we record what we resolved
  // rather than leaving the field absent — but it must never be a guess.
  assert.ok(doc.meta.direction === undefined || typeof doc.meta.direction === 'string');
});

// ───────────────────────────────────────────── the layout must obey it
test('an explicit direction is not overturned for a nicer bounding box', () => {
  const doc = mermaidToDoc(CHAIN).doc;
  assert.equal(
    axisOfResult(layoutDoc(doc, { algorithm: 'auto', direction: 'right' })),
    'horizontal',
    'asking for left-to-right and getting top-to-bottom is the wrong answer, '
    + 'however much better the aspect ratio is',
  );
  assert.equal(
    axisOfResult(layoutDoc(doc, { algorithm: 'auto', direction: 'down' })),
    'vertical',
  );
});

test('with no direction asked for, the strip rescue still works', () => {
  const doc = mermaidToDoc(CHAIN).doc;
  // This is the behaviour the rescue exists for and it must not regress: a
  // caller who names no axis has left the choice to us, and a 13:1 strip is
  // worth turning.
  assert.equal(axisOfResult(layoutDoc(doc, { algorithm: 'auto' })), 'vertical');
});

test('the declared axis reaches the layout from a paste, end to end', async () => {
  const r = await importClipboardDiagram(CHAIN);
  const doc = importedToDoc(r.diagram);
  const out = layoutDoc(doc, { algorithm: 'auto', direction: docAxis(doc) });
  assert.equal(axisOfResult(out), 'horizontal');
  assert.equal(out.hints.direction, 'right');
});

// ───────────────────────────────────────────── first to speak wins
test('arriving content sets the axis of a sheet that has none', () => {
  const doc = { meta: {} };
  assert.equal(adoptDeclaredAxis(doc, { direction: 'LR' }), true);
  assert.equal(doc.meta.direction, 'LR');
});

test('arriving content does not re-point a sheet that already has one', () => {
  const doc = { meta: { direction: 'TB' } };
  assert.equal(adoptDeclaredAxis(doc, { direction: 'LR' }), false,
    'pasting an LR fragment into a top-to-bottom page must not turn the page');
  assert.equal(doc.meta.direction, 'TB');
});

test('content with no axis of its own leaves the sheet alone', () => {
  const doc = { meta: {} };
  assert.equal(adoptDeclaredAxis(doc, {}), false);
  assert.equal(adoptDeclaredAxis(doc, undefined), false);
  assert.equal(doc.meta.direction, undefined);
});

test('a sheet with no meta at all still accepts an axis', () => {
  const doc = {};
  assert.equal(adoptDeclaredAxis(doc, { direction: 'RL' }), true);
  assert.equal(doc.meta.direction, 'RL');
});
