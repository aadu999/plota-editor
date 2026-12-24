// Presentation polish: builds (spec, plan, deck, PowerPoint click builds), flow
// stepping in the connector's own style, morph between any two slides, new
// connectors that ride with their ends, the deck's save-timings link, touch
// and fullscreen in the deck.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeck } from '../src/present/deck.ts';
import { deckToHtml } from '../src/present/deckHtml.ts';
import { buildPlan, normalizeBuild, buildHidden, MAX_BUILDS } from '../src/present/motion/build.ts';
import { matchSlides, slideDesc, pairDescs, PAIR_JS } from '../src/present/motion/match.ts';
import { MOTION_RUNTIME } from '../src/present/motion/runtime.ts';
import { flowStepMarks, stepMarkWidth, FLOW_STEP_CSS, shapeLabel } from '../src/style/edgeFlow.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { exportPptx } from '../src/present/pptx/write/index.ts';
import { openZip } from '../src/io/zipRead.ts';

const ARCH = {
  layout: 'architecture', title: 'The platform', zones: [{ at: [0, 0, 6, 6], label: 'Edge' }, { at: [6, 0, 6, 6], label: 'Core' }],
  nodes: [{ id: 'u', at: [0, 1, 2, 1], title: 'User' }, { id: 'g', at: [3, 1, 2, 1], title: 'Gateway', marker: 1 },
    { id: 's', at: [7, 1, 2, 1], title: 'Service' }, { id: 'd', at: [7, 4, 2, 1], title: 'Database' }],
  links: [{ from: 'u', to: 'g', label: 'https' }, { from: 'g', to: 's' }, { from: 's', to: 'd', sides: 'sn' }],
};
const CHART = { layout: 'chart', title: 'Reads', chart: { type: 'bar', data: { categories: ['a', 'b'], series: [{ name: 'Before', values: [3, 4] }, { name: 'After', values: [1, 2] }, { name: 'Goal', values: [1, 1] }] } }, insight: { title: 'Half', body: 'Halved.' } };
const labels = (doc, g) => g.nodes.map((id) => shapeLabel(doc, id)).filter(Boolean);

test('build: spec values normalise; the slide keeps present.build and it survives a save', () => {
  assert.deepEqual(normalizeBuild(true), { effect: 'fade' });
  assert.deepEqual(normalizeBuild('zoom'), { effect: 'zoom' });
  assert.deepEqual(normalizeBuild({ effect: 'fly', by: 'all' }), { effect: 'fly', by: 'all' });
  assert.equal(normalizeBuild('spin'), undefined);
  const doc = buildDeck({ slides: [{ layout: 'bullets', title: 'Why', points: ['One', 'Two', 'Three'], build: 'fly' }] }).file.pages[0].doc;
  assert.deepEqual(doc.present.build, { effect: 'fly' });
  const back = jsonToDoc(docToJson(doc));
  assert.deepEqual(back.doc.present.build, { effect: 'fly' });
});

test('build plan: bullets one by one, cards one by one (takeaway last), zones card by card, table rows, edges with their later end', () => {
  const r = buildDeck({ slides: [
    { layout: 'bullets', title: 'Why', points: ['One thing', 'Another', 'Third'], build: true },
    { layout: 'cards', title: 'Cards', items: [{ title: 'A', body: 'a', icon: 'bolt' }, { title: 'B', body: 'b' }, { title: 'C', body: 'c' }], takeaway: 'So what', build: 'zoom' },
    { ...ARCH, build: true },
    { layout: 'table', title: 'T', header: ['a', 'b'], rows: [['1', '2'], ['3', '4']], build: true },
    { ...ARCH, build: { by: 'all' } },
  ] });
  const [bul, cards, arch, table, all] = r.file.pages.map((p) => p.doc);
  const pb = buildPlan(bul);
  assert.deepEqual(pb.groups.map((g) => labels(bul, g)[0]), ['One thing', 'Another', 'Third']);
  assert.ok(pb.groups.every((g) => g.nodes.length === 2), 'each point with its dot');
  assert.ok(!pb.groups.flatMap((g) => g.nodes).some((id) => shapeLabel(bul, id) === 'Why'), 'the title is chrome');
  const pc = buildPlan(cards);
  assert.equal(pc.effect, 'zoom');
  // a card group holds its title, whatever order the layout draws title and body in
  assert.deepEqual(pc.groups.map((g) => labels(cards, g).find((l) => /^(A|B|C|So what)$/.test(l))), ['A', 'B', 'C', 'So what']);
  const pa = buildPlan(arch);
  assert.deepEqual(pa.groups.map((g) => labels(arch, g).filter((l) => /^(User|Gateway|Service|Database)$/.test(l))[0]), ['User', 'Gateway', 'Service', 'Database']);
  assert.ok(labels(arch, pa.groups[0]).includes('EDGE'), 'a zone arrives with its first card');
  assert.ok(labels(arch, pa.groups[1]).includes('1'), 'a marker rides with its card');
  assert.deepEqual(pa.groups.map((g) => g.edges.length), [0, 1, 1, 1], 'a connector arrives with its later end');
  assert.equal(buildPlan(table).groups.length, 3, 'header and two rows');
  assert.equal(buildPlan(all).groups.length, 1);
  const hid = buildHidden(pa, 1);
  assert.equal(hid.nodes.length, pa.groups[2].nodes.length + pa.groups[3].nodes.length);
  assert.ok(MAX_BUILDS <= 12);
});

test('build on a chart slide: the chart tells its series through its story; PowerPoint builds by series', async () => {
  const r = buildDeck({ slides: [{ ...CHART, build: true }] });
  const doc = r.file.pages[0].doc;
  const chart = Object.values(doc.nodes).find((n) => n.kind === 'chart');
  assert.equal(chart.chart.animation.story, 'series');
  const { bytes } = await exportPptx(r.file);
  const x = await openZip(bytes).text('ppt/slides/slide1.xml');
  assert.match(x, /<a:chart seriesIdx="-3" categoryIdx="-3" bldStep="gridLegend"\/>/);
  assert.match(x, /<a:chart seriesIdx="2" categoryIdx="-3" bldStep="series"\/>/);
  assert.match(x, /<p:bldSub><a:bldChart bld="series"\/><\/p:bldSub>/);
  // chart group, insight group, then series 2 and 3: four clicks
  assert.equal((x.match(/<p:cond delay="indefinite"\/><\/p:stCondLst>/g) ?? []).length, 4);
});

test('PowerPoint click builds: one click per group, the effect PowerPoint names, every target a shape on the slide', async () => {
  for (const [effect, preset] of [['fade', '10'], ['fly', '2'], ['zoom', '53'], ['appear', '1']]) {
    const r = buildDeck({ slides: [{ layout: 'cards', title: 'C', items: [{ title: 'A', body: 'a' }, { title: 'B', body: 'b' }, { title: 'C', body: 'c' }], build: effect }] });
    const { bytes } = await exportPptx(r.file);
    const x = await openZip(bytes).text('ppt/slides/slide1.xml');
    const clicks = (x.match(/<p:cond delay="indefinite"\/><\/p:stCondLst>/g) ?? []).length;
    assert.equal(clicks, 3, `${effect}: three cards, three clicks`);
    assert.equal((x.match(/nodeType="clickEffect"/g) ?? []).length, 3);
    assert.ok((x.match(/nodeType="withEffect"/g) ?? []).length >= 3, 'a card\'s text arrives with it');
    assert.ok(new RegExp(`presetID="${preset}" presetClass="entr"`).test(x), effect);
    const ids = new Set([...x.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]));
    for (const [, id] of x.matchAll(/spid="(\d+)"/g)) assert.ok(ids.has(id), `target ${id} exists`);
    assert.match(x, /<p:bldP spid="\d+" grpId="0" animBg="1"\/>/);
    if (effect === 'fly') assert.match(x, /<p:attrName>ppt_y<\/p:attrName>[\s\S]*?1\+#ppt_h\/2/);
    if (effect === 'zoom') assert.match(x, /<p:attrName>ppt_w<\/p:attrName>/);
    // the timing sits after the transition, as the schema orders them
    assert.ok(x.indexOf('<p:timing>') > x.indexOf('</p:clrMapOvr>'));
  }
  // a slide without builds keeps its timing as it was
  const plain = buildDeck({ slides: [{ layout: 'cards', title: 'C', items: [{ title: 'A' }, { title: 'B' }] }] });
  const x = await openZip((await exportPptx(plain.file)).bytes).text('ppt/slides/slide1.xml');
  assert.ok(!x.includes('<p:timing>'));
});

test('flow stepped by hand keeps the connector\'s own style: comet runs, dash marches, pulse glows, packets travel', () => {
  const cls = (st) => flowStepMarks(st, true).marks.map((m) => m.cls).join(' ');
  assert.match(cls('comet'), /dg-step-trail.*dg-step-head/);
  assert.match(cls('dash'), /dg-step-dash/);
  assert.doesNotMatch(cls('dash'), /dg-step-head/);
  assert.match(cls('pulse'), /dg-step-pulse/);
  assert.match(cls('packets'), /dg-step-pkt/);
  assert.equal(flowStepMarks('comet', true).ripple, true);
  assert.equal(flowStepMarks('dash', true).ripple, false);
  // a told step keeps only its wire: the step's hue for a comet, the connector's colour otherwise
  assert.deepEqual(flowStepMarks('dash', false).marks.map((m) => [m.cls, m.ink]), [['dg-step-wire', 'edge']]);
  assert.deepEqual(flowStepMarks('comet', false).marks.map((m) => [m.cls, m.ink]), [['dg-step-wire', 'hue']]);
  assert.equal(stepMarkWidth({ add: 0, mul: 2.3, min: 4.5 }, 1), 4.5);
  for (const k of ['dg-step-dash', 'dg-step-pulse', 'dg-step-pkt']) assert.match(FLOW_STEP_CSS, new RegExp(`\\.${k}\\{`));
  // the deck carries the slide's style and the marks
  const r = buildDeck({ slides: [{ ...ARCH, flow: 'click' }] });
  const doc = r.file.pages[0].doc;
  doc.flow = 'dash';
  const html = deckToHtml(r.file);
  const deck = JSON.parse(/id="plota-deck">([^<]*)</.exec(html)[1]);
  assert.equal(deck.slides[0].fstyle, 'dash');
  assert.ok(deck.marks.dash1.m.some((m) => m.cls === 'dg-step-dash'));
});

test('morph pairs any two slides: the deck\'s own pairing equals the presenter\'s, adjacent or not', () => {
  const DETAIL = { layout: 'architecture', title: 'Inside', transition: 'morph', zones: [{ at: [0, 0, 12, 6], label: 'Core' }],
    nodes: [{ id: 's', at: [1, 1, 4, 2], title: 'Service' }, { id: 'd', at: [7, 3, 4, 2], title: 'Database' }, { id: 'c', at: [7, 0, 4, 2], title: 'Cache' }],
    links: [{ from: 's', to: 'd' }, { from: 's', to: 'c' }] };
  const r = buildDeck({ slides: [ARCH, { layout: 'statement', statement: 'Between' }, DETAIL] });
  const [a, , c] = r.file.pages.map((p) => p.doc);
  const m = matchSlides(a, c);
  assert.ok(m.nodes.some(([x, y]) => shapeLabel(a, x) === 'Database' && shapeLabel(c, y) === 'Database'));
  // the new connector Service → Cache knows its ends, so it rides with them
  const sc = Object.keys(m.ends).find((id) => !m.edges.some(([, y]) => y === id));
  assert.ok(sc && m.ends[sc].every(Boolean));
  assert.ok(m.groundA.length && m.groundB.length, 'the slide frame is ground, painted once');
  const runtime = new Function(`${PAIR_JS}\nreturn plotaPair;`)();
  assert.deepEqual(runtime(slideDesc(a), slideDesc(c)), pairDescs(slideDesc(a), slideDesc(c)));
  const html = deckToHtml(r.file);
  assert.doesNotMatch(html, /type==='morph'&&!adj/, 'no fade for a jump');
  assert.match(html, /pairsFor\(from,n\)/);
});

test('the motion runtime: composited layers, builds dropped from the clones, new connectors draw on with their ends', () => {
  assert.doesNotThrow(() => new Function(MOTION_RUNTIME));
  assert.match(MOTION_RUNTIME, /will-change:transform,opacity/);
  assert.match(MOTION_RUNTIME, /groundOnly\(GB,gb\)/);
  assert.match(MOTION_RUNTIME, /function drop\(c,ids\)/);
  assert.match(MOTION_RUNTIME, /setAttribute\('pathLength','1'\)/);
  assert.match(MOTION_RUNTIME, /endMove\(mf,P\[0\],k\)/);
});

test('the HTML deck: builds, touch (swipe, tap zones, no pinch), full screen, save timings to the editor when opened from it', () => {
  const r = buildDeck({ slides: [{ ...ARCH, build: 'fly', flow: 'click' }, CHART] });
  const plain = deckToHtml(r.file);
  const d0 = JSON.parse(/id="plota-deck">([^<]*)</.exec(plain)[1]);
  assert.equal(d0.slides[0].build.effect, 'fly');
  assert.equal(d0.slides[0].build.groups.length, 4);
  assert.ok(d0.slides[0].build.groups.every((g) => g.o.length === 2));
  assert.equal(d0.link, undefined);
  assert.equal(d0.slides[0].id, undefined);
  for (const k of ['touchstart', 'touchend', 'gesturestart', 'touch-action:pan-x pan-y', 'id="fs"', 'pb-hide', '@keyframes pb-fly', 'orientation:portrait']) assert.ok(plain.includes(k), k);
  const linked = deckToHtml(r.file, { link: 'abc' });
  const d1 = JSON.parse(/id="plota-deck">([^<]*)</.exec(linked)[1]);
  assert.equal(d1.link, 'abc');
  assert.deepEqual(d1.slides.map((x) => x.id), r.file.pages.map((p) => p.id));
  assert.match(linked, /plota-deck-timings/);
  assert.match(linked, /Save timings to the editor/);
  assert.match(linked, /Download a timed copy/);
});
