// CONFORMANCE-1: every Mermaid dialect the app reads, through every door the
// app has — read (`mermaidToDoc`), paste, the copilot's `import_mermaid` op,
// Tidy, JSON save/open and SVG export — held to what a correct drawing of that
// type is (`conformanceFixtures.mjs`): nothing lost, nothing overlapping that
// is not nested, every connector attached, the type's own geometry kept
// (sequence rows, git/timeline/journey order, crow's feet, start/end pips, the
// mind map's tree), and every door agreeing with the app's own drawing.
//
// The MCP's doors are driven against the same fixtures by
// `mcp-diagram-server/test/conformance.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURES, REFUSED, checkDoc, compareDrawings, splitOpen } from './conformanceFixtures.mjs';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { clipboardDiagramPayload } from '../src/ui/clipboardDiagram.ts';
import { importedToDoc } from '../src/io/importedDiagram.ts';
import { mergeDiagramContent } from '../src/io/mergeDiagramContent.ts';
import { placeArrival } from '../src/io/pageFit.ts';
import { routedExtent } from '../src/layout/routedMetrics.ts';
import { BANNER_H } from '../src/branding/model.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { applyTidyPlan, decidePipelineTidy } from '../src/layout/tidyPipeline.ts';
import { applyLayoutTo, layoutDoc } from '../src/layout/graph.ts';
import { DEFAULT_SPACING } from '../src/layout/types.ts';
import { applyPlan } from '../src/ai/ops.ts';
import { emptyDoc } from '../src/engine/store.ts';
import { layoutFor } from '../src/layout/tidyWhole.ts';

const read = (src) => {
  const r = mermaidToDoc(src, { direction: 'LR' });
  assert.ok(r.ok, r.error);
  return r.doc;
};
const open = new Set();
const conforms = (doc, fx, door) => {
  const { fails, open: o } = splitOpen(checkDoc(doc, fx), fx);
  for (const f of o) open.add(f);
  assert.deepEqual(fails, [], door);
};
test.after(() => { for (const f of open) console.log(`# open: ${f}`); });
const agrees = (doc, ref, door, geometry = true) => assert.deepEqual(compareDrawings(ref, doc, { geometry }), [], `${door} agrees with the app's drawing`);

/** The canvas's Tidy button on the whole drawing (`interact/actions.ts` `tidySelection`). */
function tidy(doc) {
  const decision = decidePipelineTidy(doc);
  if (!('skip' in decision)) {
    if (decision.apply) applyTidyPlan(doc, decision.plan);
    return doc;
  }
  const result = layoutDoc(doc, {
    algorithm: 'auto', preserveIntent: true, respectLocks: true, containerAware: true,
    spacing: { nodeGap: DEFAULT_SPACING.nodeGap, rankGap: DEFAULT_SPACING.rankGap },
    structured: 'rebuild',
  });
  if (!result.refusal && result.strategy !== 'unchanged') applyLayoutTo(doc, result);
  return doc;
}

for (const [type, fx] of Object.entries(FIXTURES)) {
  test(`conformance ${type}: read`, () => conforms(read(fx.src), fx, 'read'));

  test(`conformance ${type}: paste`, async () => {
    assert.equal(clipboardDiagramPayload(fx.src, '')?.kind, 'mermaid', 'the clipboard sniffer hands it to Mermaid');
    const r = await importClipboardDiagram(fx.src, '');
    assert.ok(r.ok, r.error);
    const doc = emptyDoc();
    const added = mergeDiagramContent(doc, importedToDoc(r.diagram), { x: 700, y: 450 });
    placeArrival(doc, added, BANNER_H, { extent: routedExtent });
    conforms(doc, fx, 'paste');
    agrees(doc, read(fx.src), 'paste');
  });

  test(`conformance ${type}: copilot import_mermaid op`, () => {
    const { doc, result } = applyPlan(emptyDoc(), [{ op: 'import_mermaid', args: { text: fx.src } }]);
    assert.ok(result.addedNodes.length, result.log.join('; '));
    conforms(doc, fx, 'copilot op');
    agrees(doc, read(fx.src), 'copilot op');
  });

  test(`conformance ${type}: copilot auto_layout op`, () => {
    const { doc } = applyPlan(emptyDoc(), [{ op: 'import_mermaid', args: { text: fx.src } }, { op: 'auto_layout', args: {} }], { layout: layoutFor });
    conforms(doc, fx, 'copilot auto_layout');
    agrees(doc, read(fx.src), 'copilot auto_layout', false);
  });

  test(`conformance ${type}: JSON save and open`, () => {
    const doc = read(fx.src);
    const back = jsonToDoc(docToJson(doc));
    assert.ok(back.ok, back.error);
    conforms(back.doc, fx, 'json round-trip');
    agrees(back.doc, doc, 'json round-trip');
    assert.deepEqual(Object.values(back.doc.edges).map((e) => e.waypoints ?? null), Object.values(doc.edges).map((e) => e.waypoints ?? null), 'bends survive');
  });

  test(`conformance ${type}: SVG export draws every word`, () => {
    const svg = docToSvg(read(fx.src));
    const text = [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ')).join(' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const missing = fx.labels.flatMap((l) => l.split(/\s+/)).filter((w) => !text.includes(w));
    const { fails, open: o } = splitOpen(missing.length ? [`SVG lost words: ${missing.join(', ')}`] : [], fx);
    for (const f of o) open.add(f);
    assert.deepEqual(fails, [], 'every word of every label is drawn');
  });

  test(`conformance ${type}: Tidy`, () => {
    const doc = tidy(read(fx.src));
    conforms(doc, fx, 'tidy');
    agrees(doc, read(fx.src), 'tidy', false);
  });
}

for (const [type, src] of Object.entries(REFUSED)) {
  test(`conformance ${type}: refused by name, never drawn`, async () => {
    const r = mermaidToDoc(src, { direction: 'LR' });
    assert.equal(r.ok, false, `${type} must not be drawn out of its data lines`);
    const word = src.trim().split(/\s/)[0];
    assert.match(r.error, new RegExp(`"${word}" diagrams are not supported`), `the refusal names "${word}" as a Mermaid type: ${r.error}`);
    const p = await importClipboardDiagram(src, '');
    assert.equal(p.ok, false, `pasting ${type} draws nothing`);
  });
}
