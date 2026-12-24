/**
 * "Tidy Up — compact sections": the whole-diagram Tidy with the importer's
 * opt-in `compactSections` (M13). It is a choice next to Tidy, not the default,
 * because on most framed charts no compact arrangement holds the crossings.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { applyTidyPlan, conflictsOf, decidePipelineTidy } from '../src/layout/tidyPipeline.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const docOf = (id, opts) => mermaidToDoc(FIXTURES.find((f) => f.id === id).src, opts).doc;
const area = (doc) => {
  const ns = Object.values(doc.nodes);
  const w = Math.max(...ns.map((n) => n.x + n.w)) - Math.min(...ns.map((n) => n.x));
  const h = Math.max(...ns.map((n) => n.y + n.h)) - Math.min(...ns.map((n) => n.y));
  return w * h;
};

test('compact Tidy packs the aircraft sections into a smaller drawing, no more conflicts', () => {
  // imported without it, as a chart over 16 sections or an older one would be
  // (and before M16's finishing pass, which takes the plain one to 3 crossings)
  const doc = docOf('aircraft', { compactSections: false, seat: false });
  const d = decidePipelineTidy(doc, { compactSections: true });
  assert.ok(!('skip' in d));
  assert.ok(d.apply, 'the compact arrangement is taken');
  assert.ok(conflictsOf(d.after) <= conflictsOf(d.before), `${conflictsOf(d.before)} -> ${conflictsOf(d.after)}`);
  const after = structuredClone(doc);
  applyTidyPlan(after, d.plan);
  assert.ok(area(after) < area(doc) * 0.75, `drawing ${Math.round(area(doc))} -> ${Math.round(area(after))}`);
});

test('plain Tidy on a freshly imported chart is still "already tidy"', () => {
  for (const id of ['aircraft', 'chain', 'incident']) {
    const d = decidePipelineTidy(docOf(id));
    if ('skip' in d) continue;
    assert.equal(d.changed, 0, `${id}: plain Tidy would move ${d.changed}`);
  }
});
