// Presentation motion: the flow plays in step order on deck slides (the bug
// where every connector of an architecture or sequence slide fired at once),
// morph matching, the content-aware tour, the HTML deck's runtime data and the
// PowerPoint transitions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeck } from '../src/present/deck.ts';
import { deckToHtml } from '../src/present/deckHtml.ts';
import { computeFlowStages, flowEnds, shapeLabel } from '../src/style/edgeFlow.ts';
import { matchSlides, morphNames } from '../src/present/motion/match.ts';
import { buildTour } from '../src/present/motion/tour.ts';
import { MOTION_RUNTIME } from '../src/present/motion/runtime.ts';
import { docToHtml } from '../src/io/htmlViewer.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { exportPptx } from '../src/present/pptx/write/index.ts';
import { openZip } from '../src/io/zipRead.ts';

const ARCH = {
  layout: 'architecture', title: 'The platform', zones: [{ at: [0, 0, 6, 6], label: 'Edge' }, { at: [6, 0, 6, 6], label: 'Core' }],
  nodes: [{ id: 'u', at: [0, 1, 2, 1], title: 'User' }, { id: 'g', at: [3, 1, 2, 1], title: 'Gateway' },
    { id: 's', at: [7, 1, 2, 1], title: 'Service' }, { id: 'd', at: [7, 4, 2, 1], title: 'Database' }],
  links: [{ from: 'u', to: 'g', label: 'https' }, { from: 'g', to: 's' }, { from: 's', to: 'd', sides: 'sn' }],
};
const SEQ = {
  layout: 'sequence', title: 'A request', participants: [{ name: 'Client' }, { name: 'API' }, { name: 'DB' }],
  messages: [{ from: 'Client', to: 'API', label: 'GET /orders' }, { from: 'API', to: 'DB', label: 'select' },
    { from: 'DB', to: 'API', label: 'rows', reply: true }, { from: 'API', to: 'API', label: 'cache' }, { from: 'API', to: 'Client', label: '200', reply: true }],
};
const DETAIL = {
  layout: 'architecture', title: 'Inside the core', transition: 'morph', zones: [{ at: [0, 0, 12, 6], label: 'Core' }],
  nodes: [{ id: 's', at: [1, 1, 4, 2], title: 'Service' }, { id: 'd', at: [7, 3, 4, 2], title: 'Database' }, { id: 'c', at: [7, 0, 4, 2], title: 'Cache' }],
  links: [{ from: 's', to: 'd' }, { from: 's', to: 'c' }],
};
const stagesOf = (doc) => { const p = computeFlowStages(doc); return Object.keys(doc.edges).map((id) => p.stages.get(id)); };

test('deck architecture, sequence and process slides play their flow step by step, not all at once', () => {
  const r = buildDeck({ slides: [ARCH, SEQ, { layout: 'process', title: 'P', steps: [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }] }] });
  const [arch, seq, proc] = r.file.pages.map((p) => p.doc);
  assert.deepEqual(stagesOf(arch), [0, 1, 2]);
  assert.deepEqual(stagesOf(seq), [0, 1, 2, 3, 4], 'message by message, the self-call in place');
  assert.deepEqual(stagesOf(proc), [0, 1]);
  // an arrow pinned to invisible anchors belongs to the card it sits on
  const e = Object.values(arch.edges)[0];
  const f = flowEnds(arch, e);
  assert.equal(shapeLabel(arch, f.from), 'User');
  assert.equal(shapeLabel(arch, f.to), 'Gateway');
  assert.ok(Object.values(seq.edges).every((x) => flowEnds(seq, x).row), 'every message is a row');
});

test('the interactive page and the exported SVG use the same ordered plan on a deck slide', () => {
  const doc = buildDeck({ slides: [{ ...ARCH, flow: true }] }).file.pages[0].doc;
  assert.equal(doc.flow, 'comet');
  const html = docToHtml(doc, docToSvg(doc, { embedFonts: false, animateFlow: false }), { title: 't' });
  const flow = JSON.parse(/id="plota-flow">([^<]*)</.exec(html)[1]);
  assert.deepEqual(flow.edges.map((x) => x.stage), [0, 1, 2]);
  assert.equal(flow.names[flow.edges[0].from], 'User', 'a card answers to its title');
  const svg = docToSvg(doc, { embedFonts: false });
  assert.match(svg, /dg-fs2-wire-2/, 'the export animates three steps');
});

test('click steps: the canvas helper and the deck agree on where each connector stands', async () => {
  const { flowStepState } = await import('../src/style/edgeFlow.ts');
  assert.deepEqual([0, 1, 2].map((s) => flowStepState(s, 1)), ['done', 'now', 'later']);
});

test('morph pairs shapes by words, by morph_id, never by a positional id', () => {
  const r = buildDeck({ slides: [ARCH, DETAIL] });
  const [a, b] = r.file.pages.map((p) => p.doc);
  const m = matchSlides(a, b);
  const label = (d, id) => shapeLabel(d, id);
  const pairs = m.nodes.map(([x, y]) => [label(a, x), label(b, y)]);
  for (const t of ['Service', 'Database']) assert.ok(pairs.some(([x, y]) => x === t && y === t), `${t} pairs`);
  assert.ok(!pairs.some(([x, y]) => x === 'User' || y === 'Cache'), 'only one slide has User / Cache');
  assert.ok(pairs.some(([x, y]) => x === 'The platform' && y === 'Inside the core'), 'the title morphs into the new title');
  assert.equal(m.edges.length, 1, 'Service → Database re-routes');
  // morph_id beats words
  const r2 = buildDeck({ slides: [
    { ...ARCH, nodes: ARCH.nodes.map((n) => (n.id === 'g' ? { ...n, morph_id: 'front' } : n)) },
    { ...DETAIL, nodes: [{ id: 'x', at: [1, 1, 4, 2], title: 'Load balancer', morph_id: 'front' }] , links: [] },
  ] });
  const [c, d] = r2.file.pages.map((p) => p.doc);
  const m2 = matchSlides(c, d);
  assert.ok(m2.nodes.some(([x, y]) => label(c, x) === 'Gateway' && label(d, y) === 'Load balancer'));
});

test('the tour: overview, each region in story order, the key path, back to the overview', () => {
  const doc = buildDeck({ slides: [ARCH] }).file.pages[0].doc;
  const t = buildTour(doc);
  assert.deepEqual(t.map((s) => s.kind), ['overview', 'region', 'region', 'path', 'path', 'path', 'overview']);
  assert.deepEqual(t.filter((s) => s.kind === 'region').map((s) => s.title), ['EDGE', 'CORE']);
  assert.match(t[0].caption, /2 parts: EDGE and CORE/);
  assert.match(t[1].caption, /Holds User and Gateway; talks to Service/);
  assert.equal(t[3].title, 'User → Gateway');
  assert.ok(t.every((s) => s.ms >= 2000));
  // the author's stops replace it
  doc.present = { tour: { stops: [{ focus: ['Gateway', 'Service'], caption: 'The hop that matters' }] } };
  const own = buildTour(doc);
  assert.equal(own.length, 1);
  assert.equal(own[0].caption, 'The hop that matters');
  assert.equal(own[0].edges.length, 1);
});

test('a flowchart with subgraphs tours its regions; the interactive page carries the tour', () => {
  const r = buildDeck({ slides: [{ layout: 'diagram', title: 'Orders', mermaid: 'flowchart LR\n subgraph Web\n A[User] --> B[API]\n end\n subgraph Data\n C[DB]\n D[Cache]\n end\n B --> C\n B --> D', tour: { autoplay: true } }] });
  const doc = r.file.pages[0].doc;
  assert.deepEqual(doc.present, { tour: { autoplay: true } });
  const t = buildTour(doc);
  assert.deepEqual(t.filter((s) => s.kind === 'region').map((s) => s.title), ['Web', 'Data']);
  const html = docToHtml(doc, docToSvg(doc, { embedFonts: false, animateFlow: false }), { title: 'x', embed: 'tour' });
  const tour = JSON.parse(/id="plota-tour">([^<]*)</.exec(html)[1]);
  assert.equal(tour.autoplay, true);
  assert.equal(tour.steps.length, t.length);
  assert.match(html, /id="guide"/);
  assert.match(html, /data-embed="tour"/);
});

test('slide fields: transition, advance, flow, tour, deck transition; serialised and cleaned', () => {
  const r = buildDeck({ transition: 'fade', slides: [{ ...ARCH, flow: 'click', advance: 12 }, DETAIL] });
  assert.equal(r.file.meta.presentation.transition, 'fade');
  const [a, b] = r.file.pages.map((p) => p.doc);
  assert.deepEqual(a.present, { advance: 12, flow: 'click' });
  assert.equal(b.present.transition, 'morph');
  const back = jsonToDoc(docToJson({ ...a, present: { ...a.present, transition: 'bogus', tour: { stops: [{ focus: ['x', 3] }] } } }));
  assert.ok(back.ok);
  assert.deepEqual(back.doc.present, { advance: 12, flow: 'click', tour: { stops: [{ focus: ['x'] }] } });
});

test('the HTML deck: motion runtime, morph pairs, flow on click, a tour, presenter modes; still one SVG per slide', () => {
  const r = buildDeck({ slides: [{ ...ARCH, flow: 'click', speaker_notes: 'Start at the user.' }, { ...DETAIL, flow: true }] });
  const html = deckToHtml(r.file);
  assert.equal((html.match(/<section class="slide"/g) ?? []).length, 2);
  assert.ok(html.includes(MOTION_RUNTIME.trim().slice(0, 60)));
  const deck = JSON.parse(/id="plota-deck">([^<]*)</.exec(html)[1]);
  const [one, two] = deck.slides;
  assert.equal(one.flow, 'click');
  assert.equal(one.last, 2);
  assert.deepEqual(Object.values(one.stages), [0, 1, 2]);
  assert.equal(one.notes, 'Start at the user.');
  assert.ok(one.tour.length > 3);
  assert.equal(two.transition, 'morph');
  // a morph deck carries each slide's description; the deck pairs any two slides with the shared rules
  assert.equal(deck.desc.length, 2);
  assert.match(html, /function plotaPair\(a,b\)/);
  // a slide told on click carries no looping flow; one that plays on its own does
  const [s1, s2] = html.split('<section class="slide"').slice(1);
  assert.ok(!/dg-flow-comet/.test(s1));
  assert.match(s2, /dg-flow-comet/);
  for (const id of ['con', 'grid', 'help', 'ink', 'kiosk', 'tourb', 'steps']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /function step\(\)/);
});

test('the motion runtime is plain ES2017 that parses', () => {
  assert.doesNotThrow(() => new Function(MOTION_RUNTIME));
  assert.match(MOTION_RUNTIME, /reduced\(\)\|\|type==='none'/);
});

test('PowerPoint: Morph as PowerPoint writes it, a fade fallback, !! names on both slides, advance', async () => {
  const r = buildDeck({ slides: [{ ...ARCH, advance: 9 }, DETAIL, { ...ARCH, transition: 'push' }] });
  const names = morphNames(r.file.pages.map((p) => p.doc), [false, true, false]);
  assert.ok(names[0].size >= 4 && names[1].size === names[0].size);
  const { bytes } = await exportPptx(r.file);
  const zip = openZip(bytes);
  const s1 = await zip.text('ppt/slides/slide1.xml');
  const s2 = await zip.text('ppt/slides/slide2.xml');
  const s3 = await zip.text('ppt/slides/slide3.xml');
  assert.match(s1, /<p:transition advTm="9000"\/>/);
  assert.match(s2, /<\/p:clrMapOvr><mc:AlternateContent[^>]*><mc:Choice xmlns:p159="[^"]+" Requires="p159"><p:transition[^>]*><p159:morph option="byObject"\/><\/p:transition><\/mc:Choice><mc:Fallback><p:transition spd="slow"><p:fade\/><\/p:transition><\/mc:Fallback><\/mc:AlternateContent>/);
  assert.match(s3, /<p:transition spd="med"><p:push\/><\/p:transition>/);
  const n1 = [...s1.matchAll(/name="(!![^"]+)"/g)].map((m) => m[1]);
  const n2 = [...s2.matchAll(/name="(!![^"]+)"/g)].map((m) => m[1]);
  assert.ok(n2.length >= 4);
  for (const n of n2) assert.ok(n1.includes(n), `${n} is on both slides`);
  assert.ok(n2.some((n) => /^!!Database \d+$/.test(n)));
  assert.equal(new Set(n2).size, n2.length, 'names are unique on a slide');
});
