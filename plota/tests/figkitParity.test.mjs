/**
 * Canvas / export agreement for the figure kit.
 *
 * `NodeView` (canvas) and `renderNode` (SVG export) are two separate renderers.
 * They can only agree because both take their label geometry from one call —
 * `labelGeometry` — and both draw their ornaments from one call, `ShapeDef.decor`.
 *
 * This test asserts that link rather than assuming it: for every kit primitive
 * it computes `labelGeometry` exactly as `NodeView` does, then reads the
 * numbers back out of the real exported SVG and requires them to match. If the
 * exporter ever falls back to its own legacy wrap for one of these kinds — which
 * it does whenever a style has no typography knob set — the baselines separate
 * and this fails.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { docToSvg } from '../src/io/exportSvg.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';
import { shapePath } from '../src/engine/shapes.ts';
import { FIGKIT_KINDS, FIGKIT_SHAPES } from '../src/stencils/figkit.ts';
import { indexDoc } from '../src/stencils/nodeContext.ts';
import { edgeSeqBadge, EDGE_SEQ_BASELINE } from '../src/style/edgeLabelGeometry.ts';
import { routeEdge } from '../src/engine/routing.ts';

/** What `renderNode` writes for a number: at most 2 dp, trailing zeros gone. */
const num2 = (v) => {
  const s = v.toFixed(2);
  return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
};

const NODES = FIGKIT_KINDS.map((kind, i) => ({
  id: `n_${kind}`,
  kind,
  x: 34,
  y: 40 + i * 170,
  w: kind === 'figChip' ? 140 : 482,
  h: kind === 'figChip' ? 19 : 120,
  text: 'Primary label for the primitive',
  body: kind === 'figTable' || kind === 'figChevron' ? undefined : 'Secondary body copy under it.',
  styleKey: kind,
  layer: 'base',
  meta: {
    figTag: 'Aircraft-installed device',
    figKicker: 'Plota Production Security & Device Lifecycle  /  Figure 1',
    figBadge: 'C2 — CONFIDENTIAL',
    figNum: '03',
    figAccent: 'amber',
    figLoc: 'Factory / supplier',
    figFlag: 'D-03 WPA-TLS ownership open',
    figTone: kind === 'figStepCell' ? 'gate' : '',
    figCorners: 'tl,br',
    figDir: 'right',
    figFrom: '0',
    figTo: '1',
    figTable: {
      cols: 2, colW: [0.4, 0.6], header: ['Gate', 'Condition'],
      rows: [['BOM', 'Parts match the release.']], keyColumn: true,
    },
  },
}));

function kitDoc() {
  const nodes = {};
  for (const n of NODES) nodes[n.id] = n;
  return {
    id: 'kit', version: 1, title: 'Kit', banner: false, note: '',
    width: 1050, height: 40 + NODES.length * 170 + 60,
    nodes, edges: {}, order: NODES.map((n) => n.id),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
    exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false },
  };
}

/** The `<g>` the exporter wrote for one node. */
function groupFor(svg, id) {
  const at = svg.indexOf(`data-node-id="${id}"`);
  assert.ok(at > 0, `${id} was not exported at all`);
  const start = svg.lastIndexOf('<g', at);
  let depth = 0;
  let i = start;
  while (i < svg.length) {
    const open = svg.indexOf('<g', i + 1);
    const close = svg.indexOf('</g>', i + 1);
    if (close < 0) break;
    if (open >= 0 && open < close) { depth++; i = open; continue; }
    if (depth === 0) return svg.slice(start, close + 4);
    depth--; i = close;
  }
  return svg.slice(start);
}

test('the exported label lands exactly where labelGeometry puts it', () => {
  const doc = kitDoc();
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });

  for (const n of NODES) {
    const st = { ...THEME.node[n.styleKey] };
    const G = labelGeometry(n, st, {
      gutter: 0, canvasBg: THEME.canvasBg, explicitColour: false,
    });
    if (!G.titleLines.length) continue;
    const g = groupFor(svg, n.id);

    // the rich path writes the block's typography as an inline style and hangs
    // the first tspan off (tx, titleY) — the very numbers the canvas uses
    const first = /<tspan x="(-?[\d.]+)" y="(-?[\d.]+)"/.exec(g);
    assert.ok(first, `${n.kind}: no positioned tspan in the export`);
    assert.equal(first[1], num2(G.tx), `${n.kind}: label x`);
    assert.equal(first[2], num2(G.titleY), `${n.kind}: title baseline`);

    const size = /font-size:([\d.]+)px/.exec(g);
    assert.ok(size, `${n.kind}: no font-size on the exported label`);
    assert.equal(Number(size[1]), Number(num2(G.titleSize)), `${n.kind}: title size`);
    assert.ok(g.includes(`text-anchor="${G.anchor}"`), `${n.kind}: label anchor`);

    if (G.bodyLines.length) {
      const ys = [...g.matchAll(/<tspan x="(-?[\d.]+)" y="(-?[\d.]+)"/g)].map((m) => m[2]);
      assert.ok(ys.includes(num2(G.bodyY)),
        `${n.kind}: body baseline ${num2(G.bodyY)} is not in the export (${ys.join(', ')})`);
    }
  }
});

test('the exported ornament is byte-identical to the decoration the canvas draws', () => {
  const doc = kitDoc();
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });

  for (const n of NODES) {
    const def = FIGKIT_SHAPES[n.kind];
    if (!def.decor) continue;
    // this is precisely the call `NodeView` makes
    const frag = def.decor({ x: n.x, y: n.y, w: n.w, h: n.h });
    if (!frag) continue;
    const g = groupFor(svg, n.id);
    assert.ok(g.includes(frag),
      `${n.kind}: the exported decoration differs from the one the canvas draws`);
  }
});

test('the outline the exporter draws is the outline the canvas draws', () => {
  const doc = kitDoc();
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });
  for (const n of NODES) {
    const st = THEME.node[n.styleKey];
    const d = shapePath(n.kind, { x: n.x, y: n.y, w: n.w, h: n.h }, st.radius);
    const g = groupFor(svg, n.id);
    assert.ok(g.includes(`d="${d}"`), `${n.kind}: exported outline differs from shapePath`);
  }
});

test('a kit node exports under its own theme class, never the process fallback', () => {
  const doc = kitDoc();
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });
  for (const n of NODES) {
    const g = groupFor(svg, n.id);
    assert.ok(g.includes(`class="n n-${n.kind}"`),
      `${n.kind}: exported as something else — its theme entry is missing`);
    assert.ok(svg.includes(`.n-${n.kind}`), `${n.kind}: no CSS class in the style block`);
  }
});


/**
 * `bodyInDecor` is how a step cell and a phase card keep their body copy on the
 * one hook both renderers call. If `labelGeometry` ever laid it out as well the
 * body would be drawn twice — once by each of them, at different baselines.
 */
test('a bodyInDecor primitive draws its body once, from the shared decoration', () => {
  for (const kind of ['figStepCell', 'figPhaseCard']) {
    const st = THEME.node[kind];
    assert.equal(st.bodyInDecor, true, `${kind} should keep its body in decor`);
    const n = NODES.find((x) => x.kind === kind);
    const G = labelGeometry(n, { ...st }, { canvasBg: THEME.canvasBg });
    assert.equal(G.bodyLines.length, 0,
      `${kind}: labelGeometry still lays the body out — it would be drawn twice`);
  }
});

/** The number badge a phase card and a step cell draw is the accent's, not the
 *  label ink's, so a navy title and an amber badge can live on one node. */
test('the accent ornament and the label ink are separate channels', () => {
  const doc = kitDoc();
  indexDoc(doc);
  for (const kind of ['figStepCell', 'figPhaseCard']) {
    const n = NODES.find((x) => x.kind === kind);
    const frag = FIGKIT_SHAPES[kind].decor({ x: n.x, y: n.y, w: n.w, h: n.h });
    // meta.figAccent is amber on the fixture; a step cell's `gate` tone
    // overrides it with the document's own amber, which is the same ink
    assert.ok(frag.includes('#B45309'), `${kind}: the badge did not take the accent`);
  }
});

/**
 * `edge.meta.seq` — the sequence-message number. The exporter has always drawn
 * it; the canvas draws it now, from `edgeSeqBadge`, and this asserts the two
 * land on the same pixel.
 */
test('a sequence message is numbered identically by the canvas and the export', () => {
  const nodes = {
    a: { id: 'a', kind: 'figLifeline', x: 100, y: 60, w: 10, h: 300, text: '', styleKey: 'figLifeline', layer: 'base' },
    b: { id: 'b', kind: 'figLifeline', x: 500, y: 60, w: 10, h: 300, text: '', styleKey: 'figLifeline', layer: 'base' },
  };
  const edge = {
    id: 'm1', from: { node: 'a', side: 'e' }, to: { node: 'b', side: 'w' },
    styleKey: 'message', label: 'Submit provisioning request over protected API path',
    routing: 'straight', meta: { seq: 4 },
  };
  const doc = {
    id: 'seq', version: 1, title: 'Seq', banner: false, note: '',
    width: 700, height: 420, nodes, edges: { m1: edge }, order: ['a', 'b'],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
    exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false },
  };
  indexDoc(doc);
  const svg = docToSvg(doc, { background: '#FBFCFE' });

  // this is exactly the call `EdgeView` makes
  const { points } = routeEdge(edge, nodes, { obstacles: [], avoid: false, edges: [edge] });
  const fs = THEME.edge.message.fontSize ?? 11.5;
  const badge = edgeSeqBadge(points, 0.5, edge.label, fs, fs >= 12 ? 500 : 600);

  const m = /<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="9" class="badge-c"\/>/.exec(svg);
  assert.ok(m, 'the export drew no sequence badge');
  assert.ok(Math.abs(Number(m[1]) - badge.cx) < 0.02, `badge cx ${m[1]} vs ${badge.cx}`);
  assert.ok(Math.abs(Number(m[2]) - badge.cy) < 0.02, `badge cy ${m[2]} vs ${badge.cy}`);
  const t = /<text x="(-?[\d.]+)" y="(-?[\d.]+)" class="badge-t"[^>]*>4<\/text>/.exec(svg);
  assert.ok(t, 'the export drew no sequence number');
  assert.ok(Math.abs(Number(t[2]) - (badge.cy + EDGE_SEQ_BASELINE)) < 0.02,
    `badge baseline ${t[2]}`);
});
