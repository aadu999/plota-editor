// A chart's inks are chosen against what it is drawn on, and the canvas paints that ground.
//
// Reported: a dark-themed document showed light chart text on a white sheet while editing
// (exports were right: they paint `theme.canvasBg`). The canvas sheet now paints the theme's
// page colour (`canvas/Canvas.tsx`); a chart inside a filled frame takes its inks against the
// frame, as a see-through label does, identically on the canvas and in every export.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { chartMarkup, ensureChartsReady } from '../src/chart/render.ts';
import { chartDoc } from '../src/chart/doc.ts';
import { themeById } from '../src/style/themes.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { luminance } from '../src/colour/space.ts';

const SPEC = { type: 'bar', categories: ['Q1', 'Q2', 'Q3'], series: [{ name: '2025', data: [3, 5, 4] }] };
const textInks = (svg) => [...svg.matchAll(/<text[^>]*fill="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1]);

test('a chart on a dark page draws light text; on a light frame inside it, dark text — canvas and export alike', async () => {
  const dark = themeById('neon-noir');
  assert.ok(dark && luminance(dark.canvasBg) < 0.1);
  const doc = chartDoc(SPEC, { theme: dark, title: 'Revenue' });
  await ensureChartsReady(doc);
  const chart = Object.values(doc.nodes).find((n) => n.kind === 'chart');

  const onPage = textInks(chartMarkup(chart, doc.theme, dark.canvasBg).svg);
  assert.ok(onPage.length && onPage.every((c) => luminance(c) > 0.3), `light inks on the dark page: ${onPage}`);
  // the same as with no ground given (the page is the default)
  assert.deepEqual(textInks(chartMarkup(chart, doc.theme).svg), onPage);

  // put the chart in a light frame: its inks turn dark, and the export agrees
  doc.nodes.frame = { id: 'frame', kind: 'group', x: chart.x - 20, y: chart.y - 40, w: chart.w + 40, h: chart.h + 60, text: 'Frame', style: { fill: '#E8F1FB' }, layer: chart.layer };
  chart.parent = 'frame';
  doc.order = ['frame', ...(doc.order ?? Object.keys(doc.nodes)).filter((k) => k !== 'frame')];
  const onFrame = textInks(chartMarkup(chart, doc.theme, '#E8F1FB').svg);
  assert.ok(onFrame.length && onFrame.every((c) => luminance(c) < 0.3), `dark inks on the light frame: ${onFrame}`);
  const exported = docToSvg(doc);
  const part = exported.slice(exported.indexOf('data-chart'));
  assert.ok(textInks(part).some((c) => onFrame.includes(c)), 'the export draws the chart with the frame\'s inks');
});

test('the canvas sheet is painted with the theme\'s page colour, as exports paint it', () => {
  const src = readFileSync(new URL('../src/canvas/Canvas.tsx', import.meta.url), 'utf8');
  assert.match(src, /const sheet = isHex\(bg\) \? bg : '#FFFFFF'/);
  assert.match(src, /fill=\{sheet\}/);
  assert.doesNotMatch(src, /width=\{doc\.width\} height=\{doc\.height\}\s*fill="#fff"/);
});
