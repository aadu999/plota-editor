// QUALITY-6: one face, measured and drawn alike. The bundled Inter Display
// faces are what `interMetrics` measures; every renderer draws in them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';

import { textWidth, faceWeight, charAdvance } from '../src/style/interMetrics.ts';
import { INTER_WOFF2 } from '../src/style/interFontData.ts';
import { INTER_TTF_GZ } from '../src/style/interFontRaster.ts';
import { fontFacesFor, weightsIn, namesPlainInter } from '../src/style/interFont.ts';
import { installRasterFonts } from '../src/cli/rasterFonts.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';

/** Advance widths straight out of a TrueType file's hmtx, per code point. */
function sfntAdvances(buf) {
  const u16 = (o) => buf.readUInt16BE(o), u32 = (o) => buf.readUInt32BE(o);
  const tables = {};
  for (let i = 0, n = u16(4); i < n; i++) tables[buf.toString('latin1', 12 + i * 16, 16 + i * 16)] = u32(20 + i * 16);
  const upem = u16(tables.head + 18), nh = u16(tables.hhea + 34);
  // cmap format 4
  const cm = tables.cmap; let sub = 0;
  for (let i = 0, n = u16(cm + 2); i < n; i++) { const off = u32(cm + 8 + i * 8); if (u16(cm + off) === 4) { sub = cm + off; break; } }
  const segX2 = u16(sub + 6), ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ros = deltas + segX2;
  const glyph = (c) => {
    for (let s = 0; s < segX2 / 2; s++) {
      if (u16(ends + s * 2) < c) continue;
      if (u16(starts + s * 2) > c) return 0;
      const ro = u16(ros + s * 2), d = u16(deltas + s * 2);
      if (!ro) return (c + d) & 0xffff;
      const g = u16(ros + s * 2 + ro + (c - u16(starts + s * 2)) * 2);
      return g ? (g + d) & 0xffff : 0;
    }
    return 0;
  };
  return (ch) => { const g = glyph(ch.codePointAt(0)); return u16(tables.hmtx + 4 * Math.min(g, nh - 1)) / upem; };
}

test('the measure is the bundled face, weight by weight (400/500/600/700)', () => {
  for (const w of [400, 500, 600, 700]) {
    const adv = sfntAdvances(gunzipSync(Buffer.from(INTER_TTF_GZ[w], 'base64')));
    for (let c = 32; c <= 126; c++) {
      const ch = String.fromCharCode(c);
      assert.ok(Math.abs(adv(ch) - charAdvance(ch, w)) < 0.002, `${w} '${ch}': font ${adv(ch)} vs table ${charAdvance(ch, w)}`);
    }
    for (const ch of '—–·→×≤≥’“”') assert.ok(Math.abs(adv(ch) - charAdvance(ch, w)) < 0.002, `${w} '${ch}'`);
    assert.ok(INTER_WOFF2[w].length > 5000, 'woff2 face present');
  }
  // 500 and 600 are their own faces, not 400 and 700 (they were, before)
  assert.notEqual(textWidth('Order Service', 13, 500), textWidth('Order Service', 13, 400));
  assert.notEqual(textWidth('Order Service', 13, 600), textWidth('Order Service', 13, 700));
  // CSS matching: 450 → 500, 650 → 700, 800 → 700; the old flag still works
  assert.deepEqual([300, 400, 450, 500, 550, 600, 650, 800, true, false].map(faceWeight), [400, 400, 500, 500, 600, 600, 700, 700, 700, 400]);
});

test('an exported SVG carries the faces it uses, offline, and asks for unhinted layout', () => {
  const { doc } = mermaidToDoc('flowchart LR\n  A[Order Service] -->|places| B[(Orders DB)]');
  const plain = docToSvg(doc);
  assert.doesNotMatch(plain, /@font-face|googleapis/, 'the app path stays lean');
  const svg = docToSvg(doc, { embedFonts: true });
  assert.doesNotMatch(svg, /googleapis|@import|https?:\/\/fonts/, 'no font request');
  const faces = [...svg.matchAll(/@font-face\{font-family:'([^']+)';[^}]*font-weight:(\d+)/g)].map((m) => `${m[1]} ${m[2]}`);
  const want = [...new Set([...weightsIn(svg)].map(faceWeight))].sort().map((w) => `Inter Display ${w}`);
  assert.deepEqual(faces.sort(), want, 'one face per weight drawn, no more');
  assert.ok(faces.includes('Inter Display 500'), 'shape labels are 500');
  assert.match(svg, /<svg [^>]*text-rendering="geometricPrecision"/);
  assert.match(svg, /data:font\/woff2;base64,/);
  // plain `Inter` in a stack gets the faces under that name too, but not as the fallback after Inter Display
  assert.equal(namesPlainInter("font:500 13px 'Inter Display', Inter, sans-serif"), false);
  assert.equal(namesPlainInter('font-family="Inter, system-ui, sans-serif"'), true);
  assert.match(fontFacesFor('font-family="Inter, sans-serif"'), /font-family:'Inter';/);
});

test('the CLI rasteriser draws in the bundled face (fontconfig), at the measured width', async (t) => {
  installRasterFonts();
  let sharp;
  try { sharp = createRequire(import.meta.url)('sharp'); } catch { t.skip('sharp not installed'); return; }
  const txt = 'Payment Gateway WWW iii';
  for (const w of [500, 600]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="60"><rect width="600" height="60" fill="#fff"/>` +
      `<text x="10" y="40" font-family="'Inter Display', sans-serif" font-weight="${w}" font-size="20">${txt}</text></svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).raw().toBuffer({ resolveWithObject: true });
    let lo = info.width, hi = 0;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * info.channels] < 128) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    }
    const want = textWidth(txt, 20, w);
    // ink, not advance: side bearings of the first/last glyph make it a little narrower
    assert.ok(Math.abs((hi - lo + 1) - want) / want < 0.025, `${w}: ink ${hi - lo + 1} px vs measured ${want.toFixed(1)} px`);
  }
});
