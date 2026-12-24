// Plota → PowerPoint (`present/pptx/write`): the package, native text, tables, charts, pictures,
// notes, the template round trip and the CLI.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { openZip } from '../src/io/zipRead.ts';
import { buildDeck, convertPptx } from '../src/present/index.ts';
import { exportPptx } from '../src/present/pptx/write/index.ts';
import { analyseSvg, parsePath } from '../src/present/pptx/write/svg.ts';
import { masters, PHOTO } from './fixtures/pptxSynth.mjs';
import { runCli } from '../src/cli/index.ts';
import { stringifyWithAssets } from '../src/io/assetStore.ts';
import { interTtf, withFsType } from './fixtures/eotSynth.mjs';
import { unwrapEmbeddedFont } from '../src/present/pptx/embeddedFont.ts';

const tmp = mkdtempSync(join(tmpdir(), 'plota-pptxw-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const SHOWCASE = JSON.parse(readFileSync(new URL('../src/present/showcase.json', import.meta.url), 'utf8'));
const NOW = new Date(Date.UTC(2026, 0, 1));

/** Well-formed: every tag closes in order, no stray `&`. */
function wellFormed(xml, name) {
  const stack = [];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g;
  let m;
  while ((m = re.exec(xml))) {
    if (!m[2]) continue;
    if (m[1]) assert.equal(stack.pop(), m[2], `${name}: </${m[2]}> closes the wrong element`);
    else if (!m[4]) stack.push(m[2]);
  }
  assert.equal(stack.length, 0, `${name}: unclosed ${stack.join(' > ')}`);
  assert.doesNotMatch(xml.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, ''), /&/, `${name}: a bare &`);
}

async function unpack(bytes) {
  const zip = openZip(bytes);
  const out = {};
  for (const e of zip.entries) out[e.name] = /\.(xml|rels)$/.test(e.name) ? await zip.text(e.name) : await zip.read(e.name);
  return out;
}

test('the showcase deck becomes a complete, well-formed package', async () => {
  const deck = buildDeck(SHOWCASE);
  const { bytes, report } = await exportPptx(deck.file, { now: NOW });
  assert.equal(report.slides, SHOWCASE.slides.length);
  assert.equal(report.dropped.length, 0, report.dropped.join('; '));
  const parts = await unpack(bytes);
  assert.equal(Object.keys(parts)[0], '[Content_Types].xml', 'content types come first');
  for (const p of ['_rels/.rels', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml', 'docProps/core.xml', 'docProps/app.xml', 'ppt/presProps.xml', 'ppt/tableStyles.xml']) {
    assert.ok(parts[p], `${p} is present`);
  }
  for (const [name, body] of Object.entries(parts)) if (typeof body === 'string') wellFormed(body, name);
  // every part is typed, every relationship target exists
  const types = parts['[Content_Types].xml'];
  for (const name of Object.keys(parts)) {
    if (name === '[Content_Types].xml') continue;
    const ext = name.split('.').pop();
    assert.ok(types.includes(`PartName="/${name}"`) || types.includes(`Extension="${ext}"`), `${name} has a content type`);
  }
  for (const [name, body] of Object.entries(parts)) {
    if (!name.endsWith('.rels')) continue;
    const dir = name.replace(/_rels\/[^/]*\.rels$/, '');
    for (const m of body.matchAll(/Target="([^"]+)"(?! TargetMode)/g)) {
      const parts2 = (dir + m[1]).split('/');
      const out = [];
      for (const s of parts2) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
      assert.ok(parts[out.join('/')], `${name} → ${m[1]} exists`);
    }
  }
  assert.match(parts['ppt/presentation.xml'], /<p:sldSz cx="12192000" cy="6858000"\/>/);
  assert.equal((parts['ppt/presentation.xml'].match(/<p:sldId /g) ?? []).length, SHOWCASE.slides.length);
  // the theme carries the deck theme's fonts
  assert.match(parts['ppt/theme/theme1.xml'], /<a:majorFont><a:latin typeface="[^"]+"/);
});

test('text, tables, charts and connectors are native', async () => {
  const { bytes, report } = await exportPptx(buildDeck(SHOWCASE).file, { now: NOW });
  const parts = await unpack(bytes);
  const slides = Object.entries(parts).filter(([n]) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map(([, b]) => b).join('');
  // the cover title is a run of text, not a picture
  assert.match(slides, /<a:t>Plota platform overview<\/a:t>/);
  assert.match(slides, /<a:rPr lang="en-US" sz="\d+" b="1"/, 'bold runs with a size');
  assert.match(slides, /<a:lnSpc><a:spcPts val="\d+"\/><\/a:lnSpc>/, 'exact line pitch');
  assert.ok(report.native.text > 100);
  // the table layout is an a:tbl with its header and rows
  assert.ok(report.native.tables >= 1, 'a native table');
  assert.match(slides, /<a:tbl><a:tblPr/);
  // charts: chart parts with their data and an embedded workbook
  assert.ok(report.native.charts >= 3);
  const charts = Object.keys(parts).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n));
  assert.ok(charts.length >= 3);
  assert.ok(charts.some((n) => /<c:barChart>/.test(parts[n])) && charts.some((n) => /<c:lineChart>/.test(parts[n])));
  assert.ok(charts.every((n) => /<c:numCache>/.test(parts[n]) && /<c:externalData r:id="rId1">/.test(parts[n])), 'cached values and a workbook');
  assert.ok(Object.keys(parts).some((n) => /^ppt\/embeddings\/.*\.xlsx$/.test(n)));
  const wb = openZip(parts[Object.keys(parts).find((n) => n.endsWith('.xlsx'))]);
  assert.match(await wb.text('xl/worksheets/sheet1.xml'), /<sheetData><row r="1">/);
  // connectors with arrowheads; icons as editable vector shapes
  assert.ok(report.native.connectors > 5);
  assert.match(slides, /<a:tailEnd type="triangle"/);
  assert.ok(report.native.vectors > 10, 'icons became vector shapes');
});

test('pictures, crops, speaker notes and links', async () => {
  const photo = `data:image/png;base64,${Buffer.from(PHOTO).toString('base64')}`;
  const deck = buildDeck({ slides: [
    { layout: 'image', title: 'A photo', image: photo, caption: 'A caption with a [link](https://example.com)', notes: 'Say hello.\nThen move on.' },
    { layout: 'bullets', title: 'Points', points: ['**Bold** lead-in, then plain', 'Two'] },
  ] });
  const { bytes, report } = await exportPptx(deck.file, { now: NOW });
  const parts = await unpack(bytes);
  assert.ok(report.native.pictures >= 1);
  assert.ok(Object.keys(parts).some((n) => /^ppt\/media\/image\d+\.png$/.test(n)), 'the photo is embedded');
  assert.match(parts['ppt/slides/slide1.xml'], /<p:pic>.*<a:blip r:embed="rId\d+"/s);
  assert.equal(report.notes, 1);
  assert.match(parts['ppt/notesSlides/notesSlide1.xml'], /<a:t>Say hello\.<\/a:t>.*<a:t>Then move on\.<\/a:t>/s);
  assert.match(parts['ppt/presentation.xml'], /<p:notesMasterIdLst>/);
});

test('label markup becomes runs: bold, italic, links', async () => {
  const doc = {
    id: 'd', version: 1, title: 'Markup', width: 800, height: 400, order: ['a'], edges: {}, layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    nodes: { a: { id: 'a', kind: 'process', x: 100, y: 100, w: 300, h: 120, text: '**Bold** and *it* [docs](https://example.com)', body: 'second line' } },
  };
  const { bytes } = await exportPptx(doc, { now: NOW });
  const parts = await unpack(bytes);
  const s = parts['ppt/slides/slide1.xml'];
  assert.match(s, /<a:rPr[^>]*b="1"[^>]*>.*?<a:t>Bold<\/a:t>/s);
  assert.match(s, /<a:rPr[^>]*i="1"[^>]*>.*?<a:t>it<\/a:t>/s);
  assert.match(s, /<a:hlinkClick r:id="rId\d+"\/>.*?<a:t>docs<\/a:t>/s);
  assert.match(parts['ppt/slides/_rels/slide1.xml.rels'], /Target="https:\/\/example.com" TargetMode="External"/);
  assert.match(s, /<a:t>second line<\/a:t>/, 'the body is its own paragraph');
  assert.match(s, /prst="roundRect"/, 'a rounded process box is a rounded rectangle');
});

test('SVG pictures: plain paths become shapes, a wrapped picture keeps its crop', () => {
  const v = analyseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" color="#112233"><path d="M2 2h20v20H2z"/><circle cx="12" cy="12" r="4" fill="#fff"/></svg>');
  assert.equal(v.kind, 'vector');
  assert.equal(v.shapes.length, 2);
  assert.equal(v.shapes[0].fill.hex, '112233');
  const p = analyseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><image href="data:image/png;base64,AAAA" x="-10" y="0" width="200" height="50" preserveAspectRatio="none"/></svg>');
  assert.equal(p.kind, 'picture');
  assert.equal(Math.round(p.pic.crop.l * 100), 5);
  assert.equal(Math.round(p.pic.crop.r * 100), 45);
  assert.equal(analyseSvg('<svg xmlns="http://www.w3.org/2000/svg"><text>hi</text></svg>').kind, 'other');
  // arcs and relative commands turn into absolute cubic segments
  const cmds = parsePath('M0 0a5 5 0 0 1 10 0l0 10z');
  assert.deepEqual(cmds.map((c) => c.k).join(''), 'MCCLZ');
});

test('template round trip: the template\'s own masters, layouts and placeholders, and back', async () => {
  const conv = await convertPptx(masters(), { fileName: 'masters.pptx', now: 0 });
  assert.ok(conv.template.ooxml, 'the import keeps the masters, layouts and theme');
  assert.ok(Object.keys(conv.template.ooxml.layouts).length >= 2);
  const deck = buildDeck({ slides: [
    { layout: 'cover', title: 'Round trip', subtitle: 'On the real layouts' },
    { layout: 'bullets', title: 'Points', points: ['One', 'Two'] },
    { layout: 'kpis', title: 'Numbers', items: [{ value: '12', label: 'Teams' }] },
  ] }, { template: conv.file });
  assert.ok(deck.file.pages.some((p) => p.doc.meta?.pptxLayout), 'pages remember their layout');
  // the deck file alone is enough (the template travels in its meta), even parsed raw with its asset store
  const { bytes, report } = await exportPptx(JSON.parse(stringifyWithAssets(deck.file)), { now: NOW });
  assert.equal(report.masters, 'template');
  assert.ok(report.native.placeholders >= 3);
  const parts = await unpack(bytes);
  for (const [name, body] of Object.entries(parts)) if (typeof body === 'string') wellFormed(body, name);
  assert.ok(parts['ppt/slideMasters/slideMaster2.xml'], 'both masters come along');
  assert.match(parts['ppt/slides/slide1.xml'], /<p:ph type="ctrTitle"\/>.*<a:t>Round trip<\/a:t>/s);
  assert.match(parts['ppt/slides/_rels/slide1.xml.rels'], /slideLayouts\/slideLayout\d+\.xml/);
  // a layout graphic is drawn by the layout, not copied onto the slide
  assert.doesNotMatch(parts['ppt/slides/slide1.xml'], /<p:pic>/);
  // and the exported file imports again as a template with the same layouts
  const again = await convertPptx(bytes, { fileName: 'again.pptx', now: 0 });
  assert.equal(again.template.layouts.filter((l) => l.source !== 'slide').length, conv.template.layouts.filter((l) => l.source !== 'slide').length);
  assert.equal(again.template.samples.length, 3);
});

test('a plain multi-page document: one slide per page, content fitted', async () => {
  const r = await runCli(['render', '-', '-o', join(tmp, 'flow.pptx')], 'flowchart LR\n A[Start] --> B{Ok?}\n B -->|yes| C[(DB)]\n');
  assert.equal(r.code, 0, r.stderr);
  const parts = await unpack(readFileSync(join(tmp, 'flow.pptx')));
  const s = parts['ppt/slides/slide1.xml'];
  assert.match(s, /<a:t>Start<\/a:t>/);
  assert.match(s, /prst="diamond"/, 'a decision is a diamond');
  assert.match(s, /<a:custGeom>/, 'a cylinder is traced');
});

test('CLI: deck -o x.pptx and render x.diagram.json -o x.pptx', async () => {
  const spec = join(tmp, 'talk.json');
  writeFileSync(spec, JSON.stringify({ slides: SHOWCASE.slides.slice(0, 4) }));
  const out = join(tmp, 'talk.pptx');
  const r = await runCli(['deck', spec, '-o', out]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /pptx: 4 slide\(s\)/);
  assert.ok(existsSync(out) && readFileSync(out).subarray(0, 2).toString() === 'PK');
  const json = join(tmp, 'talk.diagram.json');
  assert.equal((await runCli(['deck', spec, '-o', json])).code, 0);
  const out2 = join(tmp, 'again.pptx');
  const r2 = await runCli(['render', json, '-o', out2]);
  assert.equal(r2.code, 0, r2.stderr);
  const parts = await unpack(readFileSync(out2));
  assert.equal(Object.keys(parts).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length, 4);
});

test('the document\'s own fonts are embedded back (EOT), restricted ones never', async () => {
  const ttf = interTtf(400);
  const font = (bytes, family, weight = 400) => ({ family, weight, style: 'normal', src: `data:font/ttf;base64,${Buffer.from(bytes).toString('base64')}`, embedding: 'installable' });
  const doc = {
    id: 'd', version: 1, title: 'Fonts', width: 800, height: 400, order: ['a'], edges: {}, layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    nodes: { a: { id: 'a', kind: 'process', x: 100, y: 100, w: 300, h: 120, text: 'Brand face', style: { fontFamily: 'Inter Display' } } },
    meta: { fonts: [font(ttf, 'Inter Display'), font(ttf, 'Inter Display', 700), font(withFsType(ttf, 0x0002), 'Locked Face')] },
  };
  const { bytes, report } = await exportPptx(doc, { now: NOW });
  assert.deepEqual(report.fonts, ['Inter Display', 'Inter Display bold']);
  const parts = await unpack(bytes);
  assert.match(parts['ppt/presentation.xml'], /embedTrueTypeFonts="1"/);
  assert.match(parts['ppt/presentation.xml'], /<p:embeddedFontLst><p:embeddedFont><p:font typeface="Inter Display"\/><p:regular r:id="rId\d+"\/><p:bold r:id="rId\d+"\/><\/p:embeddedFont><\/p:embeddedFontLst>/);
  assert.doesNotMatch(parts['ppt/presentation.xml'], /Locked Face/);
  assert.match(parts['[Content_Types].xml'], /Extension="fntdata" ContentType="application\/x-fontdata"/);
  const back = unwrapEmbeddedFont(parts['ppt/fonts/font1.fntdata'], 'ppt/fonts/font1.fntdata');
  assert.equal(back.source, 'eot');
  assert.equal(back.family, 'Inter Display');
  assert.deepEqual(Buffer.from(back.ttf).equals(Buffer.from(ttf)), true, 'the face comes back byte for byte');
});
