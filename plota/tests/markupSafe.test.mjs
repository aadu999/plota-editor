// Colours, fonts and chart options from a document never break out of the
// SVG/HTML they are written into (a share link or a file would otherwise run
// script on the editor origin, or in an exported .html/.svg someone opens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonToDoc, normalizeDoc } from '../src/io/serialize.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { docToHtml } from '../src/io/htmlViewer.ts';
import { stencilMarkerBody } from '../src/stencils/arrowheads.ts';
import { decodeShareHash, encodeShareHash } from '../src/io/shareLink.ts';
import { attrSafe, docNeedsScrub, scrubbedDoc } from '../src/io/markupSafe.ts';
import * as R from '../src/chart/render.ts';
import { useEditor } from '../src/engine/store.ts';

const EVIL = 'x" onmouseover="alert(1)" a="<img src=x onerror=alert(2)><script>alert(3)</script>';

/** Every element and attribute name in `markup`, read the way a browser tokenises tags. */
function injected(markup) {
  const bad = [];
  const tag = /<([a-zA-Z][\w:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
  for (const m of markup.matchAll(tag)) {
    const name = m[1].toLowerCase();
    if (name === 'script' || name === 'img' || name === 'iframe') bad.push(`<${name}>`);
    for (const a of m[2].matchAll(/\s+([^\s=>/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g)) if (/^on/i.test(a[1])) bad.push(`${name}@${a[1]}`);
  }
  return bad;
}

// the exported HTML viewer carries Plota's own runtime scripts (one holds the
// document JSON): the drawing is checked with them removed, and the number of
// scripts must match a harmless document's
const drawing = (html) => html.replace(/<script[\s\S]*?<\/script>/g, '');
const scripts = (html) => (html.match(/<script\b/gi) ?? []).length;

function evilDoc() {
  return {
    title: 'safe', version: 1, order: ['a', 'b', 'c'],
    theme: { name: EVIL, canvasBg: EVIL, gridColor: EVIL, palette: [EVIL], node: { process: { fill: EVIL, stroke: EVIL, color: EVIL } }, edge: { default: { stroke: EVIL } } },
    nodes: {
      a: { id: 'a', kind: 'process', x: 0, y: 0, w: 140, h: 60, text: 'A', style: { fill: EVIL, stroke: EVIL, color: EVIL, fontFamily: EVIL, bodyColor: EVIL, fillFlat: EVIL } },
      b: { id: 'b', kind: 'process', x: 320, y: 0, w: 140, h: 60, text: 'B', style: { color: EVIL } },
      c: { id: 'c', kind: 'chart', x: 0, y: 200, w: 420, h: 300,
        chart: { type: 'bar', font: EVIL, palette: [EVIL], data: { categories: ['a', 'b'], series: [{ name: 's', values: [1, 2], color: EVIL }] },
          annotations: [{ kind: 'line', value: 1, color: EVIL }],
          option: { textStyle: { fontFamily: EVIL, color: EVIL }, xAxis: { axisLabel: { fontFamily: EVIL } } } } },
    },
    edges: {
      e1: { id: 'e1', from: { node: 'a' }, to: { node: 'b' }, routing: 'orthogonal', style: { end: 'composition', stroke: EVIL, color: EVIL } },
      e2: { id: 'e2', from: { node: 'b' }, to: { node: 'a' }, routing: 'orthogonal', style: { end: 'arrow', start: 'diamond', stroke: EVIL } },
    },
  };
}

test('attrSafe keeps font stacks and drops what breaks out', () => {
  assert.equal(attrSafe('"Segoe UI", sans-serif'), "'Segoe UI', sans-serif");
  assert.equal(attrSafe('#0F4C81'), '#0F4C81');
  assert.ok(!/["<>]/.test(attrSafe(EVIL)));
});

test('a document from a file comes out of normalizeDoc with safe visual strings, and labels intact', () => {
  const raw = evilDoc();
  raw.nodes.a.text = 'a < b and "quoted"';
  const r = normalizeDoc(raw);
  assert.ok(r.ok);
  assert.equal(docNeedsScrub(r.doc), false);
  assert.equal(r.doc.nodes.a.text, 'a < b and "quoted"');
  assert.ok(r.warnings.some((w) => /not allowed in colours/.test(w)));
});

test('SVG and HTML exports of a hostile document carry no injected element or handler', async () => {
  await R.loadCharts?.();
  // straight into the exporter, as the CLI and the MCP server do (no normalizeDoc)
  const svg = docToSvg(evilDoc());
  assert.deepEqual(injected(svg), []);
  const html = docToHtml(evilDoc(), svg);
  assert.deepEqual(injected(drawing(html)), []);
  const plain = JSON.parse(JSON.stringify(evilDoc()).replaceAll(JSON.stringify(EVIL).slice(1, -1), '#336699'));
  assert.equal(scripts(html), scripts(docToHtml(plain, docToSvg(plain))));
  // through a file as well
  const viaFile = jsonToDoc(JSON.stringify(evilDoc())).doc;
  assert.deepEqual(injected(docToSvg(viaFile)), []);
});

test('the exporter does not change the caller\'s document', () => {
  const d = evilDoc();
  docToSvg(d);
  assert.equal(d.nodes.a.style.fill, EVIL);
  assert.notEqual(scrubbedDoc(d), d);
});

test('a chart\'s font and raw ECharts option cannot inject markup', async () => {
  await R.loadCharts?.();
  const m = R.chartMarkup(evilDoc().nodes.c, undefined);
  assert.deepEqual(injected(m.svg), []);
});

test('canvas arrowheads escape a hostile colour', () => {
  for (const head of ['composition', 'aggregation', 'generalization', 'crowZeroMany']) {
    assert.deepEqual(injected(stencilMarkerBody(head, EVIL).inner), [], head);
  }
});

test('a share link with a hostile stroke loads safe into the editor', async () => {
  const hash = await encodeShareHash(evilDoc());
  const d = await decodeShareHash(hash);
  useEditor.getState().loadDoc(d);
  assert.equal(docNeedsScrub(useEditor.getState().doc), false);
});

test('an edit that sets a hostile colour is made safe, and undo still works', () => {
  const s = useEditor.getState();
  s.loadDoc(normalizeDoc({ nodes: { a: { id: 'a', kind: 'process', x: 0, y: 0, w: 100, h: 50, text: 'A' } }, edges: {} }).doc);
  s.mutate('Paint', (d) => { d.nodes.a.style = { ...(d.nodes.a.style ?? {}), fill: EVIL }; });
  const fill = useEditor.getState().doc.nodes.a.style.fill;
  assert.ok(!/["<>]/.test(fill));
  useEditor.getState().undo();
  assert.equal(useEditor.getState().doc.nodes.a.style?.fill, undefined);
});
