/**
 * Transparency as a first-class fill.
 *
 * Two spellings, and both have to survive every road out of the document:
 *   • `fill: 'none'`      — no interior at all
 *   • `fillOpacity: 0…1`  — a partial one
 *
 * The properties this file pins down:
 *   1. anything a human or a file can type normalises to those two;
 *   2. the canvas and the exporter resolve to the *same* paint (the project's
 *      core invariant — asserted here on resolved values, not markup);
 *   3. a see-through shape's label is judged against what is behind it, so
 *      "no fill" can never produce white-on-white;
 *   4. it round-trips through save/load, copy/paste, the DSL and draw.io;
 *   5. the fill stays a plain `#RRGGBB`, which is what keeps the dark-canvas
 *      remap in `view/darkCanvas.ts` working — the reason the alpha is a
 *      separate property rather than an `#RRGGBBAA` string.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NO_FILL, backdropFor, clampOpacity, fillAlpha, fillOpacityAttr, groundFor,
  isNoFill, normaliseFill, paintedFill,
} from '../src/colour/transparency.ts';
import { inkFor, seenFill, readableOn } from '../src/colour/guardrails.ts';
import { contrast, AA } from '../src/colour/space.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';
import { edgeChipPaint, EDGE_CHIP_OPACITY } from '../src/style/edgeLabelGeometry.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { docToDrawio } from '../src/io/exportDrawio.ts';
import { drawioXmlToDiagram, parseStyle } from '../src/io/importDrawio.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { codeToDoc, docToCode } from '../src/dsl/index.ts';
import { resolveColor } from '../src/dsl/vocab.ts';
import { parseColor } from '../src/view/darkCanvas.ts';
import { THEME } from '../src/engine/theme.ts';
import { effectiveFill } from '../src/colour/gradient.ts';
import { lintDocument } from '../src/colour/lint.ts';

// ───────────────────────────────────────────── a document to test on
/** A dark container with children of every transparency flavour inside it. */
function doc(children) {
  const nodes = {
    host: {
      id: 'host', kind: 'group', x: 0, y: 0, w: 900, h: 600, text: 'Host',
      style: { fill: '#0B2F52' }, layer: 'base',
    },
  };
  const order = ['host'];
  children.forEach((c, i) => {
    const id = c.id ?? `n${i}`;
    nodes[id] = {
      id, kind: c.kind ?? 'process',
      x: 60 + (i % 3) * 260, y: 60 + Math.floor(i / 3) * 180, w: 200, h: 90,
      text: c.text ?? `Node ${i}`, style: c.style, layer: 'base',
      ...(c.styleKey ? { styleKey: c.styleKey } : {}),
    };
    order.push(id);
  });
  return {
    id: 'd', title: 'Transparency', nodes, edges: {}, order,
    theme: JSON.parse(JSON.stringify(THEME)), meta: {},
  };
}

// ───────────────────────────────────────────── 1. normalising input
test('every spelling of transparent normalises to the two stored properties', () => {
  const cases = [
    ['none', { fill: NO_FILL }],
    ['  TRANSPARENT ', { fill: NO_FILL }],
    ['#00000000', { fill: NO_FILL }],
    ['rgba(1,2,3,0)', { fill: NO_FILL }],
    ['#1F6FB2', { fill: '#1F6FB2' }],
    ['#abc', { fill: '#AABBCC' }],
    ['#1F6FB280', { fill: '#1F6FB2', fillOpacity: 128 / 255 }],
    ['#1F6FB2FF', { fill: '#1F6FB2' }],
    ['#abcd', { fill: '#AABBCC', fillOpacity: 0xDD / 255 }],
    ['rgba(31,111,178,0.4)', { fill: '#1F6FB2', fillOpacity: 0.4 }],
    ['rgb(31,111,178)', { fill: '#1F6FB2' }],
    ['url(#grad1)', { fill: 'url(#grad1)' }],
  ];
  for (const [input, want] of cases) {
    assert.deepEqual(normaliseFill(input), want, `normaliseFill(${JSON.stringify(input)})`);
  }
});

test('a value that is not a paint is refused, so a half-typed hex cannot wipe a fill', () => {
  for (const junk of ['', '  ', '#', '#12', 'chartreuse-ish', 'rgba(1,2)', '#12345']) {
    assert.equal(normaliseFill(junk), null, JSON.stringify(junk));
  }
});

test('isNoFill knows the difference between "transparent" and "inherit the theme"', () => {
  assert.equal(isNoFill('none'), true);
  assert.equal(isNoFill('transparent'), true);
  assert.equal(isNoFill('#FFFFFF'), false);
  // undefined means "use the theme's fill", which may well be opaque
  assert.equal(isNoFill(undefined), false);
});

test('alpha is clamped and the SVG attribute is omitted when it would say nothing', () => {
  assert.equal(clampOpacity(-3), 0);
  assert.equal(clampOpacity(9), 1);
  assert.equal(clampOpacity(Number.NaN), 1);
  assert.equal(fillOpacityAttr({ fill: '#FFF' }), undefined, 'opaque writes no attribute');
  assert.equal(fillOpacityAttr({ fill: '#FFF', fillOpacity: 1 }), undefined);
  assert.equal(fillOpacityAttr({ fill: 'none', fillOpacity: 0.5 }), undefined,
    'there is no interior to fade when there is no fill');
  assert.equal(fillOpacityAttr({ fill: '#FFF', fillOpacity: 0.35 }), 0.35);
  assert.equal(fillAlpha({ fill: 'none' }), 0);
  assert.equal(fillAlpha({ fill: '#FFF' }), 1);
  assert.equal(fillAlpha({ fill: '#FFF', fillOpacity: 0.25 }), 0.25);
});

// ───────────────────────────────────────────── 2. what the eye sees
test('paintedFill composites onto the backdrop rather than inventing a colour', () => {
  assert.equal(paintedFill({ fill: 'none' }, '#0B2F52'), '#0B2F52');
  assert.equal(paintedFill({ fill: '#FFFFFF' }, '#0B2F52'), '#FFFFFF');
  // 50% white over navy is the midpoint of the two in sRGB
  assert.equal(paintedFill({ fill: '#FFFFFF', fillOpacity: 0.5 }, '#000000'), '#808080');
  // a gradient degrades to its flat mean before compositing
  assert.equal(
    paintedFill({ fill: 'url(#g)', fillGradient: { type: 'linear', stops: [] }, fillFlat: '#204060' }, '#FFFFFF'),
    '#204060',
  );
});

test('the backdrop of a shape inside a container is the container, not the page', () => {
  const d = doc([{ style: { fill: NO_FILL }, text: 'inside' }]);
  assert.equal(backdropFor(d, d.nodes.n0), '#0B2F52', 'the enclosing group is what is behind it');
  assert.equal(backdropFor(d, d.nodes.host), d.theme.canvasBg, 'the container itself sits on the page');
  // and a shape that no container encloses sits on the page
  const loose = doc([]);
  loose.nodes.free = { id: 'free', kind: 'process', x: 2000, y: 2000, w: 100, h: 60, layer: 'base' };
  loose.order.push('free');
  assert.equal(backdropFor(loose, loose.nodes.free), loose.theme.canvasBg);
});

test('groundFor resolves a transparent child all the way down to the page', () => {
  const d = doc([{ style: { fill: NO_FILL } }]);
  // the child shows the container; the container itself is opaque navy
  assert.equal(groundFor(d, d.nodes.n0), '#0B2F52');
  // a fresh document, because the backdrop memo is keyed on document identity
  // — which is exactly right under immer, where any edit makes a new one
  const clear = doc([{ style: { fill: NO_FILL } }]);
  clear.nodes.host.style = { fill: NO_FILL };
  assert.equal(groundFor(clear, clear.nodes.n0), clear.theme.canvasBg,
    'a transparent child of a transparent container reaches the page');
});

// ───────────────────────────────────────────── 3. ink on transparent
test('seenFill hands the guardrails the colour a reader actually receives', () => {
  assert.equal(seenFill('none', '#FBFCFE'), '#FBFCFE');
  assert.equal(seenFill('transparent', '#0B2F52'), '#0B2F52');
  assert.equal(seenFill('#FFFFFF', '#000000', 0.5), '#808080');
  assert.equal(seenFill('#FFFFFF', '#000000', 1), '#FFFFFF');
});

test('inkFor on a no-fill shape reads the ground, not black', () => {
  // The bug this fixes, measured: `luminance('none')` is 0, so without a
  // ground `inkFor` believed a transparent shape was black and returned white.
  const onPaper = inkFor('none', { ink: '#0B1F3A', paper: '#FFFFFF', behind: '#FBFCFE' });
  assert.ok(contrast(onPaper, '#FBFCFE') >= AA,
    `ink ${onPaper} on paper is only ${contrast(onPaper, '#FBFCFE').toFixed(2)}:1`);
  const onNavy = inkFor('none', { ink: '#0B1F3A', paper: '#FFFFFF', behind: '#0B2F52' });
  assert.ok(contrast(onNavy, '#0B2F52') >= AA,
    `ink ${onNavy} on a navy container is only ${contrast(onNavy, '#0B2F52').toFixed(2)}:1`);
  assert.notEqual(onPaper, onNavy, 'the same no-fill shape needs different ink on different grounds');
});

test('inkFor clears AA over every ground a partly transparent fill can land on', () => {
  const grounds = ['#FFFFFF', '#FBFCFE', '#0B2F52', '#1E8E5A', '#C0392B', '#EAF2F9'];
  const fills = ['#1F6FB2', '#FFFFFF', '#0B1F3A', '#C7A20A', 'none'];
  for (const behind of grounds) {
    for (const fill of fills) {
      for (const alpha of [0, 0.15, 0.4, 0.75, 1]) {
        const ink = inkFor(fill, { ink: '#0B1F3A', paper: '#FFFFFF', behind, alpha });
        const seen = seenFill(fill, behind, alpha);
        assert.ok(readableOn(ink, seen),
          `${fill}@${alpha} over ${behind}: ink ${ink} is ${contrast(ink, seen).toFixed(2)}:1`);
      }
    }
  }
});

test('a see-through label is judged on its ground; an opaque one is left exactly as it was', () => {
  const n = { kind: 'process', x: 0, y: 0, w: 200, h: 90, text: 'Start here' };
  // `start` is white-on-navy in the theme. Drop the fill and the white ink is
  // sitting on the page — which is what used to render white on white.
  const startStyle = { ...THEME.node.start };
  const opaque = labelGeometry(n, startStyle, { canvasBg: '#FBFCFE' });
  assert.equal(opaque.colour, '#FFFFFF', 'an opaque fill keeps the theme ink untouched');

  const clear = labelGeometry(n, { ...startStyle, fill: NO_FILL }, { canvasBg: '#FBFCFE', ground: '#FBFCFE' });
  assert.ok(contrast(clear.colour, '#FBFCFE') >= 4,
    `no-fill ink ${clear.colour} is ${contrast(clear.colour, '#FBFCFE').toFixed(2)}:1 on the page`);
  assert.ok(contrast(clear.bodyColour, '#FBFCFE') >= 3,
    `no-fill body ink ${clear.bodyColour} is unreadable on the page`);

  // inside a dark container the very same shape keeps its light ink
  const onNavy = labelGeometry(n, { ...startStyle, fill: NO_FILL }, { canvasBg: '#FBFCFE', ground: '#0B2F52' });
  assert.equal(onNavy.colour, '#FFFFFF', 'a dark ground still wants light ink');

  // an author who sets the colour explicitly is obeyed either way
  const forced = labelGeometry(n, { ...startStyle, fill: NO_FILL }, {
    canvasBg: '#FBFCFE', ground: '#FBFCFE', explicitColour: true,
  });
  assert.equal(forced.colour, '#FFFFFF', 'an explicit colour is never second-guessed');
});

// ───────────────────────────────────────────── 4. canvas ↔ export parity
/**
 * The exporter's resolved paint for one node: the class the theme wrote, with
 * the node's inline overrides applied on top — i.e. what the browser computes.
 */
function exportedPaint(svg, id, cls) {
  const g = svg.split(`<g data-node-id="${id}"`)[1]?.split('</g>')[0] ?? '';
  const path = /<path [^>]*class="n n-([a-z0-9_-]+)"([^>]*)\/>/i.exec(g);
  if (!path) return null;
  const inline = /style="([^"]*)"/.exec(path[2])?.[1] ?? '';
  const rule = new RegExp(`\\.n-${path[1]}\\s*\\{([^}]*)\\}`).exec(svg)?.[1] ?? '';
  const read = (decls, prop) => {
    const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(decls);
    return m ? m[1].trim() : undefined;
  };
  return {
    fill: read(inline, 'fill') ?? read(rule, 'fill'),
    fillOpacity: read(inline, 'fill-opacity') ?? read(rule, 'fill-opacity') ?? '1',
    cls,
  };
}

test('the exporter resolves to the same fill and fill-opacity the canvas paints', () => {
  const kids = [
    { kind: 'process', style: { fill: '#C0392B', fillOpacity: 0.5 } },
    { kind: 'process', style: { fill: NO_FILL } },
    { kind: 'start', style: { fill: NO_FILL }, styleKey: 'start' },
    { kind: 'note', style: { fill: '#1E8E5A', fillOpacity: 0.15 }, styleKey: 'note' },
    { kind: 'process', style: {} },
    { kind: 'process', style: { fillOpacity: 0.8 } },
  ];
  const d = doc(kids);
  const svg = docToSvg(d);
  for (const id of Object.keys(d.nodes)) {
    const n = d.nodes[id];
    const themeStyle = d.theme.node[n.styleKey ?? n.kind] ?? d.theme.node.process ?? {};
    const merged = { ...themeStyle, ...(n.style ?? {}) };
    // this is exactly what NodeView puts on the <path>
    const canvasFill = merged.fill ?? '#fff';
    const canvasFo = fillOpacityAttr({ ...merged, fill: canvasFill });
    const exp = exportedPaint(svg, id);
    assert.ok(exp, `${id}: no path in the export`);
    assert.equal(exp.fill.toLowerCase(), canvasFill.toLowerCase(), `${id}: fill`);
    assert.equal(Number(exp.fillOpacity), canvasFo ?? 1, `${id}: fill-opacity`);
  }
});

test('a theme style that is itself see-through puts its opacity on the class, once', () => {
  const d = doc([{ kind: 'process', styleKey: 'ghost' }]);
  d.theme.node.ghost = { fill: '#1F6FB2', fillOpacity: 0.3, stroke: '#1F6FB2', color: '#0B1F3A' };
  const svg = docToSvg(d);
  assert.match(svg, /\.n-ghost\s*\{[^}]*fill-opacity:0\.3/, 'the class carries the opacity');
  const g = svg.split('<g data-node-id="n0"')[1].split('</g>')[0];
  assert.ok(!/fill-opacity/.test(g), 'and the node writes no redundant inline override');
});

test('a node that overrides a see-through class back to opaque says so explicitly', () => {
  // Only an explicit `1` can cancel an inherited `fill-opacity`; leaving the
  // attribute off would let the class win and the file would be wrong.
  const d = doc([{ kind: 'process', styleKey: 'ghost', style: { fillOpacity: 1 } }]);
  d.theme.node.ghost = { fill: '#1F6FB2', fillOpacity: 0.3, stroke: '#1F6FB2' };
  const g = docToSvg(d).split('<g data-node-id="n0"')[1].split('</g>')[0];
  assert.match(g, /fill-opacity:1/);
});

test('a see-through node takes the shared label path, so its ink cannot diverge', () => {
  // The legacy export label path paints the class colour; only the shared
  // `labelGeometry` path knows the ground. autoFit 'off' is the one route to
  // the legacy path, so that is the case to pin.
  const d = doc([
    { kind: 'process', style: { fill: NO_FILL, autoFit: 'off' }, text: 'Clear' },
    { kind: 'process', style: { autoFit: 'off' }, text: 'Solid' },
  ]);
  const svg = docToSvg(d);
  const clear = svg.split('<g data-node-id="n0"')[1].split('</g>')[0];
  const solid = svg.split('<g data-node-id="n1"')[1].split('</g>')[0];
  assert.match(clear, /<text[^>]*style="[^"]*fill:#/, 'the transparent one writes its ink explicitly');
  assert.match(solid, /class="t-/, 'the opaque one still takes the class path');
});

// ───────────────────────────────────────────── 5. connectors
test('a connector label chip is a fill: it can be faded and it can be removed', () => {
  assert.deepEqual(edgeChipPaint(undefined, '#FBFCFE'), { fill: '#FBFCFE', opacity: EDGE_CHIP_OPACITY });
  assert.deepEqual(edgeChipPaint({ labelFill: '#FFF0F0' }, '#FBFCFE'),
    { fill: '#FFF0F0', opacity: EDGE_CHIP_OPACITY });
  assert.deepEqual(edgeChipPaint({ labelFillOpacity: 0.3 }, '#FBFCFE'), { fill: '#FBFCFE', opacity: 0.3 });
  assert.equal(edgeChipPaint({ labelFill: 'none' }, '#FBFCFE'), null);
  assert.equal(edgeChipPaint({ labelFill: 'transparent' }, '#FBFCFE'), null);
  assert.equal(edgeChipPaint({ labelFillOpacity: 0 }, '#FBFCFE'), null);
});

test('the exported chip carries the canvas alpha, and none at all when it is off', () => {
  const d = doc([{ kind: 'process' }, { kind: 'process' }]);
  d.edges = {
    keep: { id: 'keep', from: { node: 'n0' }, to: { node: 'n1' }, label: 'keep' },
    drop: { id: 'drop', from: { node: 'n0' }, to: { node: 'n1' }, label: 'drop', style: { labelFill: NO_FILL } },
  };
  const svg = docToSvg(d);
  assert.match(svg, new RegExp(`\\.e-lbl-bg\\s*\\{[^}]*opacity:${EDGE_CHIP_OPACITY}`),
    'the file now knocks the same hole in the page the canvas does');
  const keep = svg.split('<g data-edge-label="keep">')[1].split('</g>')[0];
  const drop = svg.split('<g data-edge-label="drop">')[1].split('</g>')[0];
  assert.match(keep, /class="e-lbl-bg"/);
  assert.ok(!/e-lbl-bg/.test(drop), 'a transparent chip is not drawn at all');
  assert.match(drop, /<text/, 'but the label text is still there');
});

// ───────────────────────────────────────────── 6. round trips
test('save and load keeps both properties', () => {
  const d = doc([
    { style: { fill: NO_FILL } },
    { style: { fill: '#1F6FB2', fillOpacity: 0.35 } },
  ]);
  d.edges = {
    e: { id: 'e', from: { node: 'n0' }, to: { node: 'n1' }, label: 'x',
         style: { labelFill: NO_FILL, labelFillOpacity: 0.5 } },
  };
  const back = jsonToDoc(docToJson(d));
  assert.equal(back.ok, true, back.ok ? '' : back.error);
  assert.equal(back.doc.nodes.n0.style.fill, NO_FILL);
  assert.equal(back.doc.nodes.n1.style.fillOpacity, 0.35);
  assert.equal(back.doc.edges.e.style.labelFill, NO_FILL);
  assert.equal(back.doc.edges.e.style.labelFillOpacity, 0.5);
});

test('the DSL can say transparency, and says it again on the way out', () => {
  const src = [
    'flow',
    '  a "Clear box" [background: none]',
    '  b "Ghost box" [background: blue, opacity: 40%]',
    '  a -> b',
  ].join('\n');
  const { doc: built, diagnostics } = codeToDoc(src);
  assert.deepEqual(diagnostics.filter((x) => x.severity === 'error'), []);
  assert.equal(built.nodes.a.style.fill, NO_FILL);
  assert.equal(built.nodes.b.style.fill, '#1F6FB2');
  assert.equal(built.nodes.b.style.fillOpacity, 0.4);

  const code = docToCode(built);
  assert.match(code, /background: none/);
  assert.match(code, /opacity: 40%/);

  // and a second pass through the language is a fixed point
  const again = codeToDoc(code).doc;
  assert.equal(again.nodes.a.style.fill, NO_FILL);
  assert.equal(again.nodes.b.style.fillOpacity, 0.4);
});

test('the DSL treats none/transparent/clear as colours, because they are', () => {
  assert.equal(resolveColor('none'), 'none');
  assert.equal(resolveColor('Transparent'), 'none');
  assert.equal(resolveColor('clear'), 'none');
  assert.equal(resolveColor('blue'), '#1F6FB2');
});

test('draw.io carries both properties out and back', () => {
  const d = doc([
    { style: { fill: NO_FILL }, text: 'Clear' },
    { style: { fill: '#1F6FB2', fillOpacity: 0.4 }, text: 'Ghost' },
  ]);
  const xml = docToDrawio(d);
  // the label is HTML-wrapped in the export, so address the cells by id
  const cell = (id) => xml.split(`<mxCell id="${id}"`)[1].split('</mxCell>')[0];
  assert.match(cell('n0'), /fillColor=none/);
  assert.ok(!/fillOpacity/.test(cell('n0')), 'no fill needs no fill opacity on top of it');
  assert.match(cell('n1'), /fillOpacity=40/);

  const back = drawioXmlToDiagram(xml);
  assert.equal(back.ok, true, back.ok ? '' : back.error);
  const byText = Object.fromEntries(Object.values(back.diagram.nodes).map((n) => [n.text, n.style ?? {}]));
  assert.equal(byText.Clear.fill, 'none');
  assert.equal(Math.round((byText.Ghost.fillOpacity ?? 1) * 100), 40);
});

test('draw.io fillOpacity=100 is the default and is not stored as an override', () => {
  const st = parseStyle('rounded=1;fillColor=#dae8fc;fillOpacity=100');
  const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>` +
    `<mxCell id="c" value="V" style="rounded=1;fillColor=#dae8fc;fillOpacity=100" vertex="1" parent="1">` +
    `<mxGeometry x="0" y="0" width="100" height="60" as="geometry"/></mxCell></root></mxGraphModel>`;
  assert.equal(st.fillopacity, '100');
  const back = drawioXmlToDiagram(xml);
  assert.equal(back.ok, true, back.ok ? '' : back.error);
  const n = Object.values(back.diagram.nodes)[0];
  assert.equal(n.style?.fillOpacity, undefined);
});

// ───────────────────────────────────────────── 7. the dark canvas
test('the dark-canvas remap still sees the fill, which is why the alpha is separate', () => {
  // `parseColor` is hex-3/hex-6/rgb() only. Had the alpha gone into the fill
  // string, every semi-transparent shape would have dropped out of the remap.
  const d = doc([{ style: { fill: '#EAF2F9', fillOpacity: 0.3 } }]);
  const merged = { ...d.theme.node.process, ...d.nodes.n0.style };
  const parsed = parseColor(merged.fill);
  assert.ok(parsed, 'a semi-transparent fill is still a colour the remap can read');
  assert.ok(parsed.l >= 0.72, 'and it is still on the light side of the dim threshold');
  // an 8-digit hex, the design that was rejected, is invisible to the remap
  assert.equal(parseColor('#EAF2F94D'), null);
  // and "no fill" is correctly left alone
  assert.equal(parseColor('none'), null);
  assert.equal(parseColor('transparent'), null);
});

// ───────────────────────────────────────────── 8. the rest of the colour engine
test('the colour engine judges a faded fill on the colour it actually paints', () => {
  // `effectiveFill` is what the lint, the palette extractor and the strategy
  // planner all read. It already composited `opacity`; a fill that is faded
  // only in its interior has to composite the same way or the lint reports
  // contrast against a colour nobody can see.
  assert.equal(effectiveFill({ fill: '#000000', fillOpacity: 0.5 }, '#FFFFFF'), '#808080');
  assert.equal(effectiveFill({ fill: '#000000', fillOpacity: 0.5, opacity: 0.5 }, '#FFFFFF'), '#BFBFBF');
  assert.equal(effectiveFill({ fill: NO_FILL }, '#FFFFFF'), undefined, 'no fill is no colour to judge');
});

test('the lint stops accusing a faded shape of a contrast failure it does not have', () => {
  // white ink on a full-strength navy is fine; the same navy at 10% is not,
  // and it is *that* the lint must see
  const d = doc([{ style: { fill: '#0B2F52', fillOpacity: 0.1, color: '#FFFFFF' }, text: 'Faded' }]);
  const seen = effectiveFill({ ...d.theme.node.process, ...d.nodes.n0.style }, d.theme.canvasBg);
  assert.ok(contrast('#FFFFFF', seen) < AA, `10% navy reads as ${seen}`);
  const found = lintDocument(d).filter((f) => f.kind === 'contrast' && f.nodeIds.includes('n0'));
  assert.equal(found.length, 1, 'the faded shape is reported');
  assert.ok(found[0].measured < AA);
});
