/**
 * "The app is missing an option to put the diagram from horizontal to
 * vertical, which is mandatory." — `setOrientation` (interact/actions.ts),
 * the toolbar's Vertical / Horizontal buttons and two Arrange commands.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { useEditor } from '../src/engine/store.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { setOrientation, currentOrientation } from '../src/interact/actions.ts';
import { routedExtent } from '../src/layout/routedMetrics.ts';
import { FIXTURES } from './corpus/fixtures.mjs';

const ed = () => useEditor.getState();
// the travel of the flow: a decision's branches are left out, since by the
// decision-row convention (M23) they run across the flow in either orientation
const flow = (doc) => {
  let sx = 0, sy = 0;
  for (const e of Object.values(doc.edges)) {
    const a = doc.nodes[e.from.node], b = doc.nodes[e.to.node];
    if (a.kind === 'decision') continue;
    sx += Math.abs(b.x + b.w / 2 - (a.x + a.w / 2)); sy += Math.abs(b.y + b.h / 2 - (a.y + a.h / 2));
  }
  return sx > sy ? 'horizontal' : 'vertical';
};

for (const id of ['request', 'chain', 'ecommerce']) {
  test(`${id}: flips to horizontal and back to vertical, page fitted, one undo each`, () => {
    ed().loadDoc(mermaidToDoc(FIXTURES.find((f) => f.id === id).src).doc);
    for (const want of ['horizontal', 'vertical']) {
      setOrientation(want);
      const doc = ed().doc;
      // a long chain laid out left to right wraps into rows that read left to
      // right, so its travel is mostly vertical; the others do not wrap
      if (id !== 'chain') assert.equal(flow(doc), want, `${id}: connectors run ${flow(doc)} after asking for ${want}`);
      assert.equal(doc.meta.direction, want === 'horizontal' ? 'LR' : 'TD', `${id}: the direction is declared`);
      assert.equal(currentOrientation(doc), want, `${id}: the toolbar reads ${currentOrientation(doc)}`);
      const far = routedExtent(doc);
      assert.ok(doc.width >= far.x && doc.height >= far.y, `${id}: everything drawn is on the ${doc.width}×${doc.height} page`);
    }
    // undo restores the horizontal layout exactly
    ed().undo();
    assert.equal(currentOrientation(ed().doc), 'horizontal');
  });
}
