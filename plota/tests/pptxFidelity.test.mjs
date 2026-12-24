// PowerPoint fidelity: one test per failure class the fidelity harness found
// (tools/pptx-fidelity), on the synthetic stress templates of tests/fixtures/pptxSynth.mjs,
// plus decks built on them end to end and the per-template agent skill.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SYNTH, buildPptx, sp, para, themeXml, txStyles, makeZip } from './fixtures/pptxSynth.mjs';
import { convertPptx } from '../src/present/pptx/convert.ts';
import { templateOf, chooseLayout, templateTypeScale } from '../src/present/pptx/template.ts';
import { templateSkillFiles, layoutMap, exampleSpec } from '../src/present/pptx/skill.ts';
import { fontWidthFactor, fontAscent } from '../src/present/pptx/fontMetrics.ts';
import { layoutParagraphs, readParagraphs, baseParaStyle, bodyStyle, DEFAULT_RUN } from '../src/present/pptx/text.ts';
import { resolveColor } from '../src/present/pptx/color.ts';
import { parse } from '../src/present/pptx/xml.ts';
import { buildDeck } from '../src/present/deck.ts';
import { deckToHtml } from '../src/present/deckHtml.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { jsonToDiagramFile, diagramFileToJson } from '../src/io/serialize.ts';

const NOW = Date.UTC(2026, 11, 14, 12);
const cache = new Map();
const conv = async (name) => {
  if (!cache.has(name)) cache.set(name, await convertPptx(SYNTH[name](), { fileName: `${name}.pptx`, now: NOW }));
  return cache.get(name);
};
const page = (c, id) => c.file.pages.find((p) => p.id === id).doc;
const nodes = (c, id) => page(c, id).order.map((i) => page(c, id).nodes[i]);
const texts = (c, id) => nodes(c, id).filter((n) => (n.text ?? '').trim());

test('every synthetic stress template converts: masters, layouts, samples, no shape left as a box', async () => {
  for (const name of Object.keys(SYNTH)) {
    const c = await conv(name);
    assert.ok(c.file.pages.length >= 2, name);
    assert.ok(!c.notes.some((n) => /bounding box|could not be converted/.test(n)), `${name}: ${c.notes.join('; ')}`);
    for (const p of c.file.pages) assert.match(docToSvg(p.doc, { watermark: false }), /<svg[\s\S]*data-node-id/, `${name} ${p.id} renders`);
  }
  const m = await conv('masters');
  assert.deepEqual([...new Set(m.template.layouts.filter((l) => !l.source).map((l) => l.master))], [1, 2], 'both masters keep their layouts');
  const potx = await conv('custom');
  assert.equal(potx.template.samples.length, 0, 'a .potx has layouts only');
  assert.ok(potx.template.layouts.length >= 2);
});

test('numbering restarts per scheme and level (1. 2. then a)), not continuing a bullet count', async () => {
  const c = await conv('classic43');
  const t = texts(c, 'S02').map((n) => n.text);
  assert.ok(t.includes('1.') && t.includes('2.'), JSON.stringify(t));
  assert.ok(t.includes('a)'), 'the lettered sub-list starts at a)');
  assert.ok(!t.includes('3.'));
});

test('a date field shows the day the deck is opened, in its format', async () => {
  const c = await conv('classic43');
  assert.ok(texts(c, 'S02').some((n) => n.text === '12/14/2026'), texts(c, 'S02').map((n) => n.text).join('|'));
});

test('tint and shade mix in linear light; lumMod/lumOff in HSL', () => {
  const cc = { scheme: { dk1: '#000000', lt1: '#FFFFFF' }, map: { tx1: 'dk1', bg1: 'lt1' } };
  const c = (x) => resolveColor(parse(x).c[0], cc).c;
  assert.equal(c('<a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr>'), '#898989');
  assert.equal(c('<a:schemeClr val="tx1"><a:lumMod val="75000"/><a:lumOff val="25000"/></a:schemeClr>'), '#404040');
});

test('a group\'s scale never thickens outlines (PowerPoint keeps line weights absolute)', async () => {
  const c = await conv('designed');
  const card = nodes(c, 'S02').find((n) => n.meta?.pptx === 'Card 1');
  assert.ok(card, 'the card outline is drawn');
  const sw = card.style.strokeWidth ?? Number(/stroke-width="([\d.]+)"/.exec(decodeURIComponent(page(c, 'S02').meta.assets[card.image?.assetId]?.src ?? ''))?.[1]);
  // 4.5 pt at 1280 px across 20 in = 4 px
  assert.ok(Math.abs(sw - 4) < 0.6, `stroke ${sw}`);
});

test('pictures keep their transparency in the export, on the node group as on the canvas', async () => {
  const c = await conv('designed');
  const faded = nodes(c, 'S05').find((n) => n.meta?.pptx === 'Backdrop');
  assert.equal(faded.style.opacity, 0.35);
  const svg = docToSvg(page(c, 'S05'), { watermark: false });
  assert.match(svg, new RegExp(`data-node-id="${faded.id}" data-kind="image" opacity="0.35"`));
});

test('a mirrored picture is drawn mirrored, upright', async () => {
  const c = await conv('shapes');
  const n = nodes(c, 'S03').find((x) => x.meta?.pptx === 'Mirrored photo');
  assert.equal(n.kind, 'image');
  assert.ok(!n.rotation, 'no 180° turn');
  const src = page(c, 'S03').meta.assets[n.image.assetId].src;
  assert.match(Buffer.from(src.split(',')[1], 'base64').toString('utf8'), /scale\(-1 1\)/);
});

test('a paragraph takes the style of most of its text; a bold lead-in stays bold markup', async () => {
  const c = await conv('classic43');
  const n = texts(c, 'S02').find((x) => /Mixed/.test(x.text));
  assert.notEqual(n.style.color, '#E36414', 'the orange word does not colour the sentence');
  assert.match(n.text, /\*\*bold\*\*/);
});

test('outer shadows are drawn (native shapes take the soft shadow)', async () => {
  const c = await conv('shapes');
  const card = nodes(c, 'S02').find((n) => n.meta?.pptx === 'Shadowed');
  assert.ok(card.style.shadow === true || /feDropShadow/.test(decodeURIComponent(page(c, 'S02').meta.assets[card.image?.assetId]?.src ?? '')));
});

test('the preset catalogue covers callouts, solids, symbols and flowchart shapes', async () => {
  const c = await conv('shapes');
  const known = nodes(c, 'S01').filter((n) => n.kind === 'image' && n.meta?.role === 'graphic').map((n) => n.meta.pptx);
  for (const p of ['cloudCallout', 'can', 'cube', 'heart', 'lightningBolt', 'moon', 'flowChartDocument', 'wedgeRoundRectCallout']) assert.ok(known.includes(p), p);
});

test('text wraps where the template font would, and sits on the template font\'s baseline', () => {
  assert.ok(fontWidthFactor('Poppins') > fontWidthFactor('Arial') && fontWidthFactor('Arial') > fontWidthFactor('Calibri'));
  assert.ok(fontWidthFactor('Arial Narrow') < 0.9 && fontWidthFactor('Courier New') > 1.2 && fontWidthFactor('Unknown Condensed') < 0.9);
  assert.equal(fontAscent('Poppins'), 1.05);
  const body = (font) => parse(`<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2400"><a:latin typeface="${font}"/></a:rPr><a:t>The quick brown fox jumps over the lazy dog again and again</a:t></a:r></a:p></p:txBody>`).c[0];
  const lines = (font) => {
    const paras = readParagraphs(body(font), [], baseParaStyle(DEFAULT_RUN), { scheme: {}, map: {} }, { major: 'Arial', minor: 'Arial' });
    const out = layoutParagraphs(paras, bodyStyle([]), { x: 0, y: 0, w: 420, h: 400 }, { k: 1280 / 12192000 });
    return { h: out.holders[0], need: out.need };
  };
  const wide = lines('Poppins'); const narrow = lines('Arial Narrow');
  assert.ok(wide.h.w < narrow.h.w, 'a wide face wraps at a narrower renderer width');
  assert.ok(wide.need >= narrow.need, 'and needs as many lines or more');
  assert.ok(wide.h.ink && wide.h.ink.w <= 420, 'the lint measures the box the text sets in');
  // a 130 % line puts the first baseline 1.3 × the ascent down
  const p130 = readParagraphs(parse('<p:txBody><a:bodyPr/><a:p><a:pPr><a:lnSpc><a:spcPct val="130000"/></a:lnSpc></a:pPr><a:r><a:rPr sz="7200"><a:latin typeface="Poppins"/></a:rPr><a:t>01</a:t></a:r></a:p></p:txBody>').c[0], [], baseParaStyle(DEFAULT_RUN), { scheme: {}, map: {} }, { major: 'Arial', minor: 'Arial' });
  const h = layoutParagraphs(p130, { ...bodyStyle([]), tIns: 0, lIns: 0 }, { x: 0, y: 0, w: 600, h: 400 }, { k: 1280 / 12192000 }).holders[0];
  const size = h.size;
  assert.ok(Math.abs(h.y + 0.96 * size - 1.3 * 1.05 * size) < 0.5, `baseline at ${h.y + 0.96 * size}, expected ${1.3 * 1.05 * size}`);
});

test('text off the slide stays where PowerPoint puts it (not pulled onto the slide)', async () => {
  const W = 12192000; const H = 6858000;
  const bytes = buildPptx({ cx: W, cy: H, masters: [{ theme: themeXml(), txStyles: txStyles(), shapes: [], layouts: [{ name: 'Blank', shapes: [] }] }], slides: [{ layout: [0, 0], shapes: [
    sp({ name: 'Off', txBox: true, box: [W + 100000, H * 0.1, W * 0.2, H * 0.1], text: [para('outside the slide')] }),
    sp({ name: 'Edge', txBox: true, box: [W * 0.9, H * 0.5, W * 0.3, H * 0.1], text: [para('crosses the edge')] }),
  ] }] });
  const c = await convertPptx(bytes);
  const t = texts(c, 'S01');
  assert.ok(!t.some((n) => n.text === 'outside the slide'), 'a box beyond the slide is not shown');
  const edge = t.find((n) => n.text === 'crosses the edge');
  assert.ok(edge.x - 60 > 1280 * 0.89, `kept at its own x (${edge.x - 60})`);
});

test('a template designed on its slides: the slides become layouts with slots, kinds and a brand colour', async () => {
  const c = await conv('designed');
  const sl = c.template.layouts.filter((l) => l.source === 'slide');
  const kind = (pid) => sl.find((l) => l.pageId === pid)?.kind;
  assert.equal(kind('S01'), 'cover');
  assert.equal(kind('S02'), 'agenda');
  assert.equal(kind('S03'), 'section');
  assert.equal(kind('S05'), 'statement');
  assert.equal(kind('S06'), 'closing');
  assert.equal(sl.find((l) => l.pageId === 'S01').placeholders.find((p) => p.type === 'title').prompt, 'Business Meeting Agenda');
  assert.equal(c.template.fidelity.slideLayouts, sl.length);
  const acc = parseInt(c.template.theme.accents.accent.slice(1), 16);
  assert.ok(((acc >> 8) & 255) > 1.5 * Math.max(acc >> 16, acc & 255), `the slides' green leads the palette (${c.template.theme.accents.accent})`);
  assert.ok(c.template.notes.some((n) => /the slides' own colour/.test(n)));
  const t = c.template;
  assert.equal(chooseLayout(t, { layout: 'cover', title: 'x' }).layout?.pageId, 'S01', 'designed slides beat blank masters');
  assert.notEqual(chooseLayout(t, { layout: 'agenda', items: ['a', 'b', 'c', 'd', 'e'] }).layout?.pageId, 'S02', 'five items do not fit four numbered cards: the content layout takes them');
});

test('a deck on a designed template: slots filled, unused agenda cards removed, chrome without content, lint clean', async () => {
  const c = await conv('designed');
  const res = buildDeck({
    meta: { title: 'Review', footer: 'Acme' }, slides: [
      { layout: 'cover', title: 'Annual review', subtitle: 'Results and plans' },
      { layout: 'agenda', items: ['Results', 'Plans', 'Budget'] },
      { layout: 'section', number: 2, title: 'Plans' },
      { layout: 'kpis', title: 'Three numbers', items: [{ value: '12%', label: 'Growth' }, { value: '4', label: 'Regions' }, { value: '99%', label: 'Uptime' }] },
      { layout: 'quote', quote: 'Ship small, ship often.', author: 'Team' },
      { layout: 'closing', title: 'Thank you', cta: 'Questions?' },
    ],
  }, { template: c.file });
  assert.equal(res.issues.filter((i) => i.severity === 'error').length, 0, res.issues.map((i) => i.message).join('; '));
  assert.deepEqual(res.layouts.map((l) => l.split(' · ')[0]), ['Slide 1', 'Slide 2', 'Slide 3', res.layouts[3].split(' · ')[0], 'Slide 5', 'Slide 6']);
  const tx = (i) => Object.values(res.file.pages[i].doc.nodes).map((n) => n.text).filter(Boolean);
  assert.ok(tx(0).includes('Annual review') && !tx(0).includes('Business Meeting Agenda'));
  assert.ok(tx(1).includes('Results') && tx(1).includes('03') && !tx(1).includes('04'), 'three entries, the fourth card gone');
  assert.ok(!Object.values(res.file.pages[1].doc.nodes).some((n) => n.meta?.pptx === 'Card 4'), 'its outline too');
  assert.ok(tx(2).includes('02') && tx(2).includes('Plans'));
  assert.match(res.layouts[3], /engine kpis/);
  assert.ok(tx(4).some((t) => /Ship small/.test(t)));
});

test('engine slides on a template set their type from the template\'s body size and fill its content area', async () => {
  const c = await conv('designed');
  const lt = templateOf(c.file);
  const chrome = chooseLayout(lt.template, { layout: 'kpis', title: 'x', items: [] }).chrome;
  const ts = templateTypeScale(lt, chrome);
  assert.ok(ts > 1 && ts <= 1.5, `a 24 pt body raises the engine's type (${ts})`);
  const spec = {
    slides: [
      { layout: 'kpis', title: 'Three numbers', items: [{ value: '12%', label: 'Growth', note: 'Year on year' }, { value: '4', label: 'Regions' }, { value: '99%', label: 'Uptime' }], takeaway: 'Growth held steady.' },
      { layout: 'cards', title: 'Three cards', items: [{ title: 'Alpha', body: 'One short line.' }, { title: 'Beta', body: 'Another line.' }, { title: 'Gamma', body: 'A third.' }] },
      { layout: 'table', title: 'A table', header: ['A', 'B'], rows: [['1', '2'], ['3', '4']] },
    ],
  };
  const res = buildDeck(spec, { template: c.file });
  const plain = buildDeck(spec);
  assert.equal(res.issues.filter((i) => i.severity === 'error').length, 0, res.issues.map((i) => i.message).join('; '));
  const size = (file, page, text) => Object.values(file.pages[page].doc.nodes).find((n) => n.text === text)?.style?.fontSize;
  // the engine's own themes set the value as large as the tile allows (optical fill), never under 44 px
  assert.ok(size(plain.file, 0, '12%') >= 44, `KPI value on the engine theme (${size(plain.file, 0, '12%')})`);
  assert.ok(size(res.file, 0, '12%') >= 44 && size(res.file, 0, 'Growth') > size(plain.file, 0, 'Growth'), 'KPI value stays large and the label grows on the template');
  assert.ok(size(res.file, 1, 'Alpha') > size(plain.file, 1, 'Alpha'), 'card titles grow');
  assert.ok(size(res.file, 2, 'A') > size(plain.file, 2, 'A'), 'table text grows');
  // the takeaway bar sits at the foot of the content area, the tiles above it
  const nodes = Object.values(res.file.pages[0].doc.nodes);
  const bar = nodes.find((n) => n.text === 'Growth held steady.');
  const tile = nodes.find((n) => n.text === '12%');
  assert.ok(bar.y > tile.y + tile.h && bar.y + bar.h > 560 + 60, `takeaway low on the slide (${bar.y})`);
});

test('decks on every synthetic template build lint-clean from the skill\'s own example, and export', async () => {
  for (const name of Object.keys(SYNTH)) {
    const c = await conv(name);
    const spec = exampleSpec(c.template);
    const res = buildDeck(spec, { template: c.file });
    assert.equal(res.issues.filter((i) => i.severity === 'error').length, 0, `${name}: ${res.issues.filter((i) => i.severity === 'error').map((i) => `${i.page} ${i.message} ${i.text}`).join('; ')}`);
    assert.match(deckToHtml(res.file), /<section class="slide"/);
    const back = jsonToDiagramFile(diagramFileToJson(res.file));
    assert.ok(back.ok && back.file.pages.length === res.file.pages.length, `${name}: the deck round-trips as a Plota document`);
  }
});

test('the per-template skill: front matter, decision table, capacities, fidelity, worked example', async () => {
  const c = await conv('classic43');
  const f = templateSkillFiles(c.template);
  assert.deepEqual(Object.keys(f).sort(), ['SKILL.md', 'example.deck.json', 'references/brand.md', 'references/fidelity.md', 'references/layouts.md']);
  assert.match(f['SKILL.md'], /^---\nname: [a-z0-9-]+-deck\ndescription: Build .+ Use whenever .+\n---\n/);
  assert.match(f['SKILL.md'], /npx -y @plota\/cli deck talk\.json --template \.\/template\.diagram\.json/);
  assert.match(f['SKILL.md'], /```json plota:create_presentation/);
  assert.match(f['SKILL.md'], /\| `cover` \| Open the deck \| \*\*Title Slide\*\* \|/);
  assert.match(f['SKILL.md'], /OVERFLOW/);
  assert.match(f['references/layouts.md'], /about \d+ chars × \d+ line/);
  assert.match(f['references/fidelity.md'], /pages were reproduced/);
  assert.match(f['references/brand.md'], /`primary`/);
  const json = /```json plota:create_presentation\n([\s\S]+?)\n```/.exec(f['SKILL.md'])[1].replace('"<this folder>/template.diagram.json"', '"x"');
  assert.doesNotThrow(() => JSON.parse(json), 'the MCP call is valid JSON');
  const map = layoutMap(c.template);
  assert.equal(map.length, 26);
  assert.equal(map.find((m) => m.spec === 'section').used, 'Section Header');
});

test('unreadable files fail with problem — cause — fix, and damaged parts never crash', async () => {
  const bad = async (bytes, re) => {
    await assert.rejects(convertPptx(bytes, { fileName: 'deck.pptx' }), (e) => re.test(e.message) && e.message.split(' — ').length === 3);
  };
  await bad(new Uint8Array(), /is empty/);
  await bad(new TextEncoder().encode('%PDF-1.7'), /is a PDF/);
  const ole = new Uint8Array(4096); ole.set([0xD0, 0xCF, 0x11, 0xE0]);
  await bad(ole, /legacy PowerPoint 97-2003/);
  ole.set(new TextEncoder().encode('E\0n\0c\0r\0y\0p\0t\0i\0o\0n\0I\0n\0f\0o\0'), 1000);
  await bad(ole, /password-protected/);
  await bad(makeZip({ 'word/document.xml': '<w/>' }), /is a Word document/);
  await bad(new TextEncoder().encode('hello'), /not a PowerPoint file/);
  // a truncated layout part is skipped with a note, the rest converts
  const { openZip } = await import('../src/io/zipRead.ts');
  const zip = openZip(SYNTH.masters());
  const files = {};
  for (const e of zip.entries) files[e.name] = await zip.read(e.name);
  files['ppt/slideLayouts/slideLayout2.xml'] = new TextDecoder().decode(files['ppt/slideLayouts/slideLayout2.xml']).slice(0, 120);
  const c = await convertPptx(makeZip(files));
  assert.ok(c.notes.some((n) => /slideLayout2\.xml is damaged/.test(n)), c.notes.join('; '));
  assert.ok(c.file.pages.length > 5);
});

test('a 120-slide deck converts quickly', async () => {
  const W = 12192000; const H = 6858000;
  const slides = Array.from({ length: 120 }, (_, i) => ({ layout: [0, 0], shapes: [sp({ name: 'T', txBox: true, box: [W * 0.1, H * 0.1, W * 0.6, H * 0.2], text: [para(`Slide ${i + 1} with a title that wraps`)] }), sp({ name: 'Box', prst: 'roundRect', box: [W * 0.1, H * 0.4, W * 0.3, H * 0.3], fill: '2266AA' })] }));
  const bytes = buildPptx({ cx: W, cy: H, masters: [{ theme: themeXml(), txStyles: txStyles(), shapes: [], layouts: [{ name: 'Blank', shapes: [] }] }], slides });
  const t0 = performance.now();
  const c = await convertPptx(bytes);
  assert.equal(c.file.pages.length, 121);
  assert.ok(performance.now() - t0 < 8000, `${Math.round(performance.now() - t0)} ms`);
  assert.ok(templateOf(c.file));
});
