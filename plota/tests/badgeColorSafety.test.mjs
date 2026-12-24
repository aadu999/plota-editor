import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBadgeLayout, safeBadgeColor } from '../src/engine/badge.ts';
import { jsonToDoc } from '../src/io/serialize.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

test('safeBadgeColor keeps real colours and rejects CSS injection', () => {
  for (const ok of ['#0F4C81', '#fff', '#ffffff80', 'rgb(1, 2, 3)', 'rgba(1,2,3,0.5)', 'hsl(200 50% 40%)', 'tomato']) {
    assert.equal(safeBadgeColor(ok, 'x'), ok, ok);
  }
  for (const bad of ['red;stroke:url(#x)', 'url(https://evil/x)', 'expression(alert(1))', '#12', '', 42, null, 'rgb(1,2,3);x:y']) {
    assert.equal(safeBadgeColor(bad, 'fallback'), 'fallback', String(bad));
  }
});

test('a hostile badge colour never reaches the exported SVG', () => {
  const n = { id: 'a', kind: 'process', x: 10, y: 10, w: 120, h: 60, text: 'A', badge: '1',
    badgeStyle: { color: 'red;fill:url(https://evil.example/x)', textColor: '#fff' } };
  assert.equal(resolveBadgeLayout(n)?.fill, '#0F4C81');
  const r = jsonToDoc(JSON.stringify({ id: 'd', version: 1, title: 't', width: 400, height: 300,
    nodes: { a: n }, edges: {}, order: ['a'] }));
  assert.ok(r.ok);
  assert.equal(r.doc.nodes.a.badgeStyle?.color, undefined, 'dropped on load');
  assert.ok(!docToSvg(r.doc).includes('evil.example'));
});
