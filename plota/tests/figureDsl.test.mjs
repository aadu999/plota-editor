/**
 * `mode: figure` — the A9 document dialect of the DSL.
 *
 * Covers the vocabulary (keywords, containers, accents, tables), the page
 * stacker's spacing against the printed page, and the round trip.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { codeToDoc, docToCode, formatCode, parse } from '../src/dsl/index.ts';
import {
  FIGURE_CONTAINERS, FIGURE_WORDS, bannerHeight, calloutHeight, cardHeight, figGapBefore,
  figureNodeStyle, layoutFigure, noteHeight, rowSlots,
} from '../src/dsl/figure.ts';
import { splitCells, tableModelFrom } from '../src/dsl/figureBuild.ts';
import { FIG, FIG_ACCENTS } from '../src/stencils/figkit.ts';

const FIG01 = `mode: figure
title: Production Architecture Context
kicker: Plota Production Security & Device Lifecycle  /  Figure 1
badge: C2 — CONFIDENTIAL
note: Four stacked planes. Trust and operations controls apply across the full lifecycle, not only at manufacturing.

plane edge "EDGE  /  Plota" [accent: blue, tag: "Aircraft-installed device"] {
  card sensors "Sensors & Interfaces" [body: "CAN HS, sensor inputs, cabin equipment telemetry acquisition"]
  card boot "Secure Boot + RootFS" [body: "HABv4 chain of trust, dm-verity, SELinux enforced policy"]
}
chevron
plane cloud "CLOUD  /  CIIC  /  AWS" [accent: violet, tag: "System of record"] {
  card apigw "API GW + Lambda" [body: "Manufacturing API and Provisioning API, state transitions"]
  card ddb "DynamoDB Registry" [body: "Plota_Devices, plotaID primary key, lifecycle state"]
}
callouts {
  callout terms "Terminology correction" [accent: blue, body: "The Configuration App performs provisioning. **MobG is limited to data transfer.**"]
  callout trustb "Trust boundary" [accent: amber, body: "Device trust starts at the edge but is only **completed** in the cloud."]
}
`;

const byKind = (doc, kind) => Object.values(doc.nodes).filter((n) => n.kind === kind);

// ───────────────────────────────────────────── vocabulary
test('the figure dialect is only live when the source asks for it', () => {
  assert.equal(parse(FIG01).dialect, 'figure');
  assert.equal(parse('dialect: figure\ncard a "A"\n').dialect, 'figure');
  // a flowchart is still free to call a shape `card`
  const plain = codeToDoc('mode: flowchart\ncard "Card"\ncard > b\n');
  assert.equal(plain.program.dialect, undefined);
  assert.ok(plain.doc.nodes.card, 'a flowchart shape named `card` was swallowed by the dialect');
  assert.notEqual(plain.doc.nodes.card.kind, 'figCard');
});

test('every figure word resolves to a kit kind', () => {
  for (const [word, kind] of Object.entries(FIGURE_WORDS)) {
    const { doc } = codeToDoc(`mode: figure\n${word} thing "Thing"\n`);
    const n = doc.nodes.thing;
    assert.ok(n, `\`${word}\` produced no shape`);
    assert.equal(n.kind, kind, `\`${word}\` built a ${n.kind}`);
  }
  for (const word of Object.keys(FIGURE_CONTAINERS)) {
    const { doc, diagnostics } = codeToDoc(`mode: figure\n${word} box {\n  card a "A"\n}\n`);
    assert.deepEqual(diagnostics.filter((d) => d.severity === 'error'), [],
      `\`${word} { }\` did not parse`);
    assert.ok(doc.nodes.box, `\`${word}\` produced no container`);
    assert.equal(doc.nodes.a.parent, 'box', `\`${word}\` did not adopt its children`);
  }
});

test('a bare keyword needs no identifier', () => {
  const { doc, diagnostics } = codeToDoc('mode: figure\nchevron\nchevron\n');
  assert.deepEqual(diagnostics.filter((d) => d.severity === 'error'), []);
  const chevrons = byKind(doc, 'figChevron');
  assert.equal(chevrons.length, 2);
  for (const c of chevrons) assert.equal(c.text, '', 'a chevron must not invent a caption');
});

test('accents recolour a whole primitive', () => {
  const plane = figureNodeStyle('figPlane', 'amber');
  assert.equal(plane.fill, FIG_ACCENTS.amber.bg);
  assert.equal(plane.stroke, FIG_ACCENTS.amber.border);
  assert.equal(plane.color, FIG_ACCENTS.amber.ink);
  const callout = figureNodeStyle('figCallout', 'red');
  assert.equal(callout.color, FIG_ACCENTS.red.ink);
  assert.equal(callout.bodyColor, FIG_ACCENTS.red.body);
  // an unknown accent falls back rather than producing undefined colours
  assert.equal(figureNodeStyle('figPlane', 'chartreuse').fill, FIG_ACCENTS.blue.bg);
  const chip = figureNodeStyle('figChip', undefined, { tone: 'out' });
  assert.equal(chip.fill, '#FEE2E2');
});

test('a callout heading is set in the small caps the document uses', () => {
  const { doc } = codeToDoc(FIG01);
  assert.equal(doc.nodes.terms.text, 'TERMINOLOGY CORRECTION');
  assert.match(doc.nodes.terms.body, /\*\*MobG is limited to data transfer\.\*\*/);
});

test('a plane carries its tag and accent as metadata the kit can draw', () => {
  const { doc } = codeToDoc(FIG01);
  const plane = doc.nodes.edge;
  assert.equal(plane.kind, 'figPlane');
  assert.equal(plane.meta.figTag, 'Aircraft-installed device');
  assert.equal(plane.meta.figAccent, 'blue');
  assert.equal(plane.style.color, FIG_ACCENTS.blue.ink);
});

test('a table block is read as rows of cells', () => {
  const src = `mode: figure
table gates [colw: "0.2 0.5 0.3"] {
  Gate | Pass condition | Failure disposition
  BOM / configuration | Consumed parts match the release. | Stop unit or lot.
  Workmanship | Inspection and all tests pass. | Rework or scrap.
}
`;
  const { doc, diagnostics } = codeToDoc(src);
  assert.deepEqual(diagnostics.filter((d) => d.severity === 'error'), []);
  const t = doc.nodes.gates.meta.figTable;
  assert.equal(doc.nodes.gates.kind, 'figTable');
  assert.equal(t.cols, 3);
  assert.deepEqual(t.header, ['Gate', 'Pass condition', 'Failure disposition']);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][2], 'Stop unit or lot.');
  assert.ok(Math.abs(t.colW[1] - 0.5) < 1e-9, 'column widths were not normalised');
  assert.deepEqual(splitCells(' a | b '), ['a', 'b']);
  assert.equal(tableModelFrom({ attrs: [], fields: [] }), undefined);
});

// ───────────────────────────────────────────── the stacker
test('block heights follow the printed page', () => {
  // a plane card: 1-line title + 2-line body in a 230.25 px column
  const h = cardHeight('Sensors & Interfaces',
    'CAN HS, sensor inputs, cabin equipment telemetry acquisition', 230.25);
  assert.ok(Math.abs(h - 69.19) < 0.02, `card height ${h}`);
  const b = bannerHeight('Production Architecture Context');
  assert.ok(Math.abs(b - 105.19) < 0.02, `banner height ${b}`);
  const n = noteHeight('Four stacked planes. Trust and operations controls apply across the '
    + 'full lifecycle, not only at manufacturing.');
  assert.ok(Math.abs(n - 28.75) < 0.02, `note height ${n}`);
  const c = calloutHeight('TRUST BOUNDARY',
    'Device trust starts at the edge but is only completed through field context and cloud '
    + 'validation. The cloud registry remains the system of record.', 485);
  assert.ok(c > 60 && c < 120, `callout height ${c}`);
});

test('the gaps between blocks are the document gaps', () => {
  assert.equal(figGapBefore(null, 'figPlane', false), 0);
  assert.equal(figGapBefore('figBanner', 'figPlane', false), 0);   // body padding is added once
  assert.equal(figGapBefore('figPlane', 'figChevron', false), 7);
  assert.equal(figGapBefore('figChevron', 'figPlane', false), 7);
  assert.equal(figGapBefore('figPlane', 'figPlane', false), 11);
  assert.equal(figGapBefore('figPlane', 'figCallout', false), 16);
  assert.equal(figGapBefore('figCallout', 'figNote', false), 18);
  assert.equal(figGapBefore('figPlane', 'figTable', true), 9);     // straight after a section label
});

test('rowSlots spreads a row across the text column', () => {
  const even = rowSlots(34, 982, 2, 12);
  assert.equal(even.length, 2);
  assert.equal(even[0].w, 485);
  assert.equal(even[1].x, 531);
  const fracs = rowSlots(0, 100, 2, 0, [1, 3]);
  assert.equal(fracs[0].w, 25);
  assert.equal(fracs[1].w, 75);
});

test('the whole of Figure 1 lands where the printed page does', () => {
  const { doc, diagnostics } = codeToDoc(`mode: figure
title: Production Architecture Context
kicker: Plota Production Security & Device Lifecycle  /  Figure 1
note: Four stacked planes. Trust and operations controls apply across the full lifecycle, not only at manufacturing.

plane edge "EDGE  /  Plota" [accent: blue, tag: "Aircraft-installed device"] {
  card a "Sensors & Interfaces" [body: "CAN HS, sensor inputs, cabin equipment telemetry acquisition"]
  card b "Secure Boot + RootFS" [body: "HABv4 chain of trust, dm-verity, SELinux enforced policy"]
  card c "Local Buffer + Filtering" [body: "Flight-mode persistence, integrity checks, configured filter rules"]
  card d "AP / Local Identity" [body: "Soft-AP provisioning mode, local identity readout, recovery path"]
}
`);
  assert.deepEqual(diagnostics.filter((x) => x.severity === 'error'), []);
  assert.equal(doc.width, FIG.PAGE_W);
  const banner = doc.nodes.__banner;
  assert.ok(banner, 'no banner was synthesised');
  assert.equal(banner.x, 0);
  assert.equal(banner.y, 0);
  assert.ok(Math.abs(banner.h - 105.19) < 0.02, `banner height ${banner.h}`);
  assert.equal(banner.meta.figKicker, 'Plota Production Security & Device Lifecycle  /  Figure 1');
  // a classification badge is the author's to write: none is invented
  assert.equal(banner.meta.figBadge, undefined);

  const plane = doc.nodes.edge;
  assert.ok(Math.abs(plane.y - 131.19) < 0.02, `plane y ${plane.y}`);
  assert.equal(plane.x, 34);
  assert.equal(plane.w, 982);
  assert.ok(Math.abs(plane.h - 128.19) < 0.05, `plane height ${plane.h}`);

  const card = doc.nodes.a;
  assert.ok(Math.abs(card.x - 51) < 0.02, `card x ${card.x}`);
  assert.ok(Math.abs(card.y - 173.19) < 0.02, `card y ${card.y}`);
  assert.ok(Math.abs(card.w - 230.25) < 0.02, `card w ${card.w}`);
  assert.equal(card.parent, 'edge');
  for (const id of ['b', 'c', 'd']) {
    assert.equal(doc.nodes[id].h, card.h, 'cards in a row must share a height');
  }

  const note = doc.nodes.__note;
  assert.ok(note, 'no footnote was synthesised');
  assert.equal(note.kind, 'figNote');
  assert.equal(note.x, 34);
  assert.equal(note.w, 982);
  // the banner and footnote are nodes, so the exporter's own chrome stays off
  assert.equal(doc.banner, false);
  assert.equal(doc.exportOptions.includeHeader, false);
  assert.equal(doc.exportOptions.includeFooter, false);
});

test('layoutFigure never produces a non-finite coordinate', () => {
  const node = (id, kind, extra = {}) =>
    ({ id, kind, x: 0, y: 0, w: 0, h: 0, text: 'x', styleKey: kind, ...extra });
  const plane = node('p', 'figPlane');
  const kids = [node('k1', 'figCard'), node('k2', 'figCard')];
  const h = layoutFigure([
    { node: node('bn', 'figBanner', { text: 'Title' }), children: [], kind: 'leaf' },
    { node: plane, children: kids, kind: 'plane' },
    { node: node('ch', 'figChevron', { text: '' }), children: [], kind: 'leaf' },
    { node: node('row', 'group'), children: [node('c1', 'figCallout'), node('c2', 'figCallout')], kind: 'row' },
  ]);
  assert.ok(Number.isFinite(h) && h > 200, `page height ${h}`);
  for (const n of [plane, ...kids]) {
    for (const k of ['x', 'y', 'w', 'h']) assert.ok(Number.isFinite(n[k]), `${n.id}.${k}`);
    assert.ok(n.w > 0 && n.h > 0, `${n.id} has no size`);
  }
});

// ───────────────────────────────────────────── round trip
test('a figure round-trips through the generator', () => {
  const { doc } = codeToDoc(FIG01);
  const back = docToCode(doc);
  assert.match(back, /^title: Production Architecture Context$/m);
  assert.match(back, /^mode: figure$/m);
  assert.match(back, /^kicker: Plota Production Security/m);
  assert.match(back, /^note: Four stacked planes\./m);
  assert.match(back, /^plane edge "EDGE {2}\/ {2}Plota" \[accent: blue, tag: "Aircraft-installed device"\] \{$/m);
  assert.match(back, /^ {2}card sensors "Sensors & Interfaces" \[body:/m);
  assert.match(back, /^chevron chevron_\d+$/m);
  assert.match(back, /^ {2}callout terms "TERMINOLOGY CORRECTION"/m);
  // the container's own word survives the round trip — `callouts`, not the
  // `row` family it belongs to — because the word is what carries the
  // column count, the gap and the packing
  assert.match(back, /^callouts callouts_\d+ \{$/m);
  assert.ok(!/\[at: /.test(back), 'the figure stacker solves positions — nothing should be pinned');

  // rebuilding from the generated source gives the same page
  const again = codeToDoc(back).doc;
  assert.equal(again.width, doc.width);
  assert.ok(Math.abs(again.height - doc.height) < 0.02, `height drifted ${doc.height} → ${again.height}`);
  for (const id of ['edge', 'sensors', 'cloud', 'terms', 'trustb']) {
    for (const k of ['x', 'y', 'w', 'h']) {
      assert.ok(Math.abs(again.nodes[id][k] - doc.nodes[id][k]) < 0.02,
        `${id}.${k} drifted ${doc.nodes[id][k]} → ${again.nodes[id][k]}`);
    }
    assert.equal(again.nodes[id].kind, doc.nodes[id].kind);
    assert.equal(again.nodes[id].text, doc.nodes[id].text);
  }
  // and formatting is idempotent, like every other mode
  assert.equal(formatCode(formatCode(FIG01)), formatCode(FIG01));
});
