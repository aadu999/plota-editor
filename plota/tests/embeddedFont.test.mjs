// Embedded fonts in PowerPoint files: EOT / MicroType Express / ODTTF → TrueType (src/present/pptx/embeddedFont.ts, mtx.ts),
// measured with (fontMetrics.ts) and drawn with (style/docFonts.ts, exportSvg).
import assert from 'node:assert/strict';
import test from 'node:test';
import { interTtf, ttfToMtx, eot, glyphs, tables, withFsType, lzcompCompress } from './fixtures/eotSynth.mjs';
import { unwrapEmbeddedFont, sfntMetrics, embeddingOf } from '../src/present/pptx/embeddedFont.ts';
import { lzcompDecompress, mtxToTtf } from '../src/present/pptx/mtx.ts';
import { fontWidthFactor, fontAscent, registerEmbeddedMetrics } from '../src/present/pptx/fontMetrics.ts';
import { docFontsOf, docFontFaces } from '../src/style/docFonts.ts';
import { buildPptx, themeXml, sp, para } from './fixtures/pptxSynth.mjs';
import { convertPptx } from '../src/present/pptx/convert.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { diagramFileToJson, jsonToDiagramFile } from '../src/io/serialize.ts';
import { deckToHtml } from '../src/present/deckHtml.ts';
import { buildDeck } from '../src/present/deck.ts';

const TTF = interTtf(400);
const MTX = ttfToMtx(TTF);

test('LZCOMP round-trips literals, one-byte copies and long copies', () => {
  const text = new TextEncoder().encode('abababab xyzxyzxyz '.repeat(40) + 'the end');
  const big = new Uint8Array(70_000).map((_, i) => (i * 7 + (i >> 9)) & 255);
  for (const data of [new Uint8Array(0), new Uint8Array([1]), text, big]) {
    assert.deepEqual(lzcompDecompress(lzcompCompress(data)), data);
  }
});

test('a MicroType Express font decodes to the same glyphs and tables', () => {
  assert.ok(MTX.length < TTF.length, `MTX ${MTX.length} vs TTF ${TTF.length}`);
  const out = mtxToTtf(MTX);
  assert.deepEqual(glyphs(out), glyphs(TTF));
  const a = tables(out); const b = tables(TTF);
  for (const [tag, data] of b) {
    if (['glyf', 'loca', 'head', 'hdmx', 'VDMX', 'DSIG'].includes(tag)) continue;
    assert.deepEqual(a.get(tag), data, tag);
  }
  // the rebuilt font is a well-formed sfnt with the whole-font checksum PowerPoint and browsers check
  let sum = 0;
  for (let i = 0; i < out.length; i += 4) sum = (sum + (((out[i] << 24) | (out[i + 1] << 16) | (out[i + 2] << 8) | out[i + 3]) >>> 0)) >>> 0;
  assert.equal(sum, 0xb1b0afba);
});

test('EOT wrappers: compressed, XOR-obfuscated, plain; ODTTF; bare TrueType', () => {
  for (const [bytes, source] of [
    [eot(MTX), 'eot-mtx'], [eot(MTX, { xor: true }), 'eot-mtx'], [eot(TTF, { mtx: false }), 'eot'], [TTF, 'sfnt'],
  ]) {
    const u = unwrapEmbeddedFont(bytes, 'ppt/fonts/font1.fntdata');
    assert.equal(u.source, source);
    assert.ok(u.ttf, u.reason);
    assert.equal(u.family, 'Inter Display');
    assert.equal(u.embedding, 'installable');
    assert.deepEqual(glyphs(u.ttf).slice(0, 60), glyphs(TTF).slice(0, 60));
  }
  const guid = '{4F2A1C3B-9D8E-4A7B-B6C5-123456789ABC}';
  const key = guid.replace(/[{}-]/g, '').match(/../g).map((h) => parseInt(h, 16)).reverse();
  const odttf = TTF.slice();
  for (let i = 0; i < 32; i++) odttf[i] ^= key[i % 16];
  const u = unwrapEmbeddedFont(odttf, `word/fonts/${guid}.odttf`);
  assert.equal(u.source, 'odttf');
  assert.ok(u.ttf);
});

test('the embedding permission decides: installable and editable are used, preview is used for this document, restricted is not extracted', () => {
  assert.equal(embeddingOf(0), 'installable');
  assert.equal(embeddingOf(0x0008), 'editable');
  assert.equal(embeddingOf(0x0004), 'preview');
  assert.equal(embeddingOf(0x0002), 'restricted');
  const preview = unwrapEmbeddedFont(eot(ttfToMtx(withFsType(TTF, 0x0004)), { fsType: 4 }));
  assert.equal(preview.embedding, 'preview');
  assert.ok(preview.ttf);
  const restricted = unwrapEmbeddedFont(eot(ttfToMtx(withFsType(TTF, 0x0002)), { fsType: 2 }));
  assert.equal(restricted.embedding, 'restricted');
  assert.equal(restricted.ttf, undefined);
  assert.match(restricted.reason, /restricted/);
  // the header says restricted: not even decompressed
  const header = unwrapEmbeddedFont(eot(MTX, { fsType: 2 }));
  assert.equal(header.ttf, undefined);
});

test('a damaged font never throws: it comes back without data and with the reason', () => {
  const bad = eot(MTX.slice(0, 400));
  const u = unwrapEmbeddedFont(bad);
  assert.equal(u.ttf, undefined);
  assert.match(u.reason, /could not be decoded/);
  assert.match(unwrapEmbeddedFont(new Uint8Array([1, 2, 3])).reason, /not a font format/);
});

test('an embedded font is measured with its own advances and ascent', () => {
  const m = sfntMetrics(TTF);
  assert.ok(m);
  assert.ok(Math.abs(m.ascent - 0.969) < 0.03, String(m.ascent));
  registerEmbeddedMetrics('Synthetic Inter Copy', 'regular', m);
  // the same face as the one Plota wraps with measures (very nearly) 1
  const f = fontWidthFactor('Synthetic Inter Copy', 'The quick brown fox jumps over the lazy dog');
  assert.ok(Math.abs(f - 1) < 0.02, String(f));
  assert.equal(fontAscent('Synthetic Inter Copy'), Math.round(m.ascent * 1000) / 1000);
});

test('a converted file carries its embedded fonts: measured, drawn in every export, stored once', async () => {
  const W = 12192000; const H = 6858000;
  const slides = [0, 1, 2].map((i) => ({ layout: [0, 0], shapes: [sp({ txBox: true, box: [W * 0.1, H * 0.1, W * 0.6, H * 0.2], text: [para([{ t: `Slide ${i + 1} sets in the brand face`, rChildren: '<a:latin typeface="Brandface"/>' }])] })] }));
  const bytes = buildPptx({
    cx: W, cy: H, masters: [{ theme: themeXml(), shapes: [], layouts: [{ name: 'Blank', shapes: [] }] }], slides,
    fonts: [{ typeface: 'Brandface', regular: eot(MTX, { family: 'Brandface' }), bold: eot(ttfToMtx(interTtf(700)), { family: 'Brandface', weight: 700 }) }],
  });
  const conv = await convertPptx(bytes, { fileName: 'fonts.pptx' });
  assert.ok(conv.notes.some((n) => /embedded fonts decoded.*Brandface \(2 faces\)/.test(n)), conv.notes.join('\n'));
  const page = conv.file.pages.find((p) => p.id.startsWith('S'));
  assert.ok(Object.values(page.doc.nodes).some((n) => n.style?.fontFamily === 'Brandface'));
  const fonts = docFontsOf(page.doc);
  assert.deepEqual(fonts.map((f) => [f.family, f.weight, f.style]), [['Brandface', 400, 'normal'], ['Brandface', 700, 'normal']]);
  assert.ok(!conv.template.fidelity.fontsToInstall.includes('Brandface'));
  const svg = docToSvg(page.doc, { embedFonts: true });
  assert.match(svg, /@font-face\{font-family:'Brandface';font-style:normal;font-weight:400/);
  assert.match(deckToHtml(conv.file), /@font-face\{font-family:'Brandface'/);
  // every page lists the faces, the saved file holds each once
  const json = diagramFileToJson(conv.file);
  assert.equal(json.split(fonts[0].src).length - 1, 1);
  const back = jsonToDiagramFile(json);
  assert.equal(docFontsOf(back.file.pages.at(-1).doc)[1].src, fonts[1].src);
  // the saved template, read raw from disk (CLI/MCP), builds decks whose slides carry the faces
  const deck = buildDeck({ slides: [{ layout: 'cover', title: 'Hello' }, { layout: 'table', title: 'Numbers', header: ['A', 'B'], rows: [['1', '2']] }] }, { template: JSON.parse(json) });
  for (const p of deck.file.pages) assert.deepEqual(docFontsOf(p.doc).map((f) => f.family), ['Brandface', 'Brandface']);
});

test('document fonts are validated before they reach CSS', () => {
  const ok = 'data:font/ttf;base64,AAEAAA==';
  const doc = { meta: { fonts: [
    { family: 'Good', weight: 700, style: 'italic', src: ok },
    { family: "Bad'}body{x", src: ok },
    { family: 'Bad', src: 'data:text/css;base64,AAAA' },
    { family: 'Bad', src: 'https://example.com/f.ttf' },
  ] } };
  assert.deepEqual(docFontsOf(doc).map((f) => f.family), ['Good']);
  assert.equal(docFontFaces(doc, 'nothing here'), '');
  assert.match(docFontFaces(doc, "font-family:Good"), /font-style:italic;font-weight:700/);
});
