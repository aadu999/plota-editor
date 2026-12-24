import test from 'node:test';
import assert from 'node:assert/strict';
import { useEditor } from '../src/engine/store.ts';
import { resizeBox } from '../src/engine/transform.ts';
import { parseRich } from '../src/style/richText.ts';
import { sanitizeSvg } from '../src/assets/images.ts';

test('mutateQuiet + commit syncs s.pages so diagramFile() preserves quiet drags', () => {
  const st = useEditor.getState();
  st.newDocument();
  const id = st.addNode('process', { x: 100, y: 100 });
  assert.ok(id);

  st.mutateQuiet((d) => {
    d.nodes[id].x = 320;
    d.nodes[id].y = 240;
  });
  st.commit('Move');

  const file = useEditor.getState().diagramFile();
  assert.equal(file.pages[0].doc.nodes[id].x, 320);
  assert.equal(file.pages[0].doc.nodes[id].y, 240);
});

test('duplicateSelection remaps container subtree parents and deleteSelection clears orphan parents', () => {
  const st = useEditor.getState();
  st.newDocument();
  const grp = st.addNode('group', { x: 50, y: 50 });
  const child = st.addNode('process', { x: 80, y: 90 });
  st.mutate('Reparent', (d) => {
    d.nodes[child].parent = grp;
  });
  st.select({ nodes: [grp] });
  st.duplicateSelection();

  const afterDup = useEditor.getState();
  const newGrp = afterDup.sel.nodes[0];
  assert.ok(newGrp && newGrp !== grp);
  const clonedChildren = Object.values(afterDup.doc.nodes).filter((n) => n.parent === newGrp);
  assert.equal(clonedChildren.length, 1);
  assert.notEqual(clonedChildren[0].id, child);

  // Deleting original group leaves no dangling parent on original child
  st.select({ nodes: [grp] });
  st.deleteSelection();
  assert.equal(useEditor.getState().doc.nodes[child].parent, undefined);
});

test('resizeBox with aspect lock on cardinal edge handle can shrink below original size', () => {
  const out = resizeBox({ x: 100, y: 100, w: 200, h: 100 }, 'e', -100, 0, {
    aspect: true,
    minW: 20,
    minH: 20,
  });
  assert.equal(out.w, 100);
  assert.equal(out.h, 50);
});

test('parseRich strips javascript: hrefs and sanitizeSvg strips script/event handlers', () => {
  const bad = parseRich('[click](javascript:alert(1))');
  assert.equal(bad[0].href, undefined);
  const ok = parseRich('[click](https://plota.live)');
  assert.equal(ok[0].href, 'https://plota.live');

  const clean = sanitizeSvg('<svg onload="alert(1)"><script>evil()</script><rect width="10" height="10"/></svg>');
  assert.equal(/<script|onload/i.test(clean), false);
});
