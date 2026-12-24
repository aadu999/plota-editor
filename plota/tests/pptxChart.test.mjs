// PowerPoint charts (src/present/pptx/chart.ts): the chart XML's own legend, labels, formats, axes and colours.
import assert from 'node:assert/strict';
import test from 'node:test';
import { drawChart, formatNumber, axisScale, autoColor } from '../src/present/pptx/chart.ts';
import { Writer } from '../src/present/pptx/draw.ts';
import { Page } from '../src/present/page.ts';
import { THEMES } from '../src/present/themes.ts';
import { parse } from '../src/present/pptx/xml.ts';
import { PAGE_BORDER } from '../src/present/workarounds.ts';

const NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const SCHEME = { dk1: '#000000', lt1: '#FFFFFF', dk2: '#1F2A44', lt2: '#E7E6E6', accent1: '#112233', accent2: '#445566', accent3: '#778899', accent4: '#AA0000', accent5: '#00AA00', accent6: '#0000AA' };
const MAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };

const cache = (vals, code = 'General') => `<c:numRef><c:numCache><c:formatCode>${code}</c:formatCode><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef>`;
const cats = (names) => `<c:cat><c:strRef><c:strCache><c:ptCount val="${names.length}"/>${names.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>`;
const ser = (i, name, vals, extra = '', code) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${name}</c:v></c:pt></c:strCache></c:strRef></c:tx>${extra}${cats(['North', 'South', 'East', 'West'])}<c:val>${cache(vals, code)}</c:val></c:ser>`;
const space = (plot, chartExtra = '') => `<c:chartSpace ${NS}><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${plot}</c:plotArea>${chartExtra}</c:chart></c:chartSpace>`;
const axes = (cat = '', val = '') => `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${cat}<c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>${val}<c:crossAx val="1"/></c:valAx>`;

const FRAME = { x: 100, y: 100, w: 800, h: 450 };

function draw(xml, frame = FRAME) {
  const pg = new Page({ theme: THEMES.aero, pageNo: 1, issues: [] }, 'chart', false);
  const w = new Writer(pg);
  const notes = new Set();
  const first = pg.order.length;
  drawChart(parse(xml), frame, w, { cc: { scheme: SCHEME, map: MAP }, fonts: { major: 'Arial', minor: 'Arial' }, k: 1 / 9525, notes, name: 'Chart 1' });
  // in slide coordinates (the page adds its border)
  const nodes = pg.order.slice(first).map((id) => ({ ...pg.nodes[id], x: pg.nodes[id].x - PAGE_BORDER, y: pg.nodes[id].y - PAGE_BORDER }));
  const svg = (n) => decodeURIComponent(pg.assets[n.image.assetId ?? n.image.src.slice(6)]?.src ?? n.image.src);
  return { nodes, svg, texts: nodes.filter((n) => textOf(n) !== ''), rects: nodes.filter((n) => textOf(n) === '' && n.meta?.role === 'chart' && !n.image), notes };
}
const textOf = (n) => String(n.text ?? '').replace(/<[^>]+>/g, '');
const find = (texts, s) => texts.find((t) => textOf(t) === s);

test('number formats follow the format code', () => {
  assert.equal(formatNumber(4.4000000000000004, 'General'), '4.4');
  assert.equal(formatNumber(0.256, '0%'), '26%');
  assert.equal(formatNumber(0.256, '0.0%'), '25.6%');
  assert.equal(formatNumber(1234567.891, '#,##0'), '1,234,568');
  assert.equal(formatNumber(1234.5, '#,##0.00'), '1,234.50');
  assert.equal(formatNumber(1234.5, '"$"#,##0'), '$1,235');
  assert.equal(formatNumber(-1234.5, '"$"#,##0;("$"#,##0)'), '($1,235)');
  assert.equal(formatNumber(12, '[$€-40C]#,##0'), '€12');
  assert.equal(formatNumber(12, '#,##0 "k€"'), '12 k€');
  assert.equal(formatNumber(0.5, '0.##'), '0.5');
  assert.equal(formatNumber(2500000, '#,##0.0,,"M"'), '2.5M');
  assert.equal(formatNumber(-3, '0'), '-3');
});

test('the value axis scales as Office does, and fixed bounds win', () => {
  assert.deepEqual(axisScale(1.8, 5), { min: 0, max: 6, step: 1 });
  assert.deepEqual(axisScale(0, 105), { min: 0, max: 120, step: 20 });
  assert.deepEqual(axisScale(-20, 80), { min: -40, max: 100, step: 20 });
  assert.deepEqual(axisScale(0, 50, { min: 10, max: 60, major: 25 }), { min: 10, max: 60, step: 25 });
});

test('automatic series colours cycle the accents, then shade them', () => {
  assert.equal(autoColor(SCHEME, 0), '#112233');
  assert.equal(autoColor(SCHEME, 5), '#0000AA');
  assert.equal(autoColor(SCHEME, 6), '#0A141F'); // accent1 at 60 %
});

test('bars: gap width and overlap size the bars as PowerPoint does; outEnd labels sit above them', () => {
  const lbl = '<c:dLbls><c:dLblPos val="outEnd"/><c:showVal val="1"/></c:dLbls>';
  const xml = space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'A', [4.3, 2.5, 3.5, 4.5], `<c:spPr><a:solidFill><a:schemeClr val="accent4"/></a:solidFill></c:spPr>${lbl}`)}${ser(1, 'B', [2.4, 4.4, 1.8, 2.8], lbl)}${ser(2, 'C', [2, 2, 3, 5], lbl)}<c:gapWidth val="105"/><c:overlap val="-24"/></c:barChart>${axes('<c:tickLblPos val="none"/>')}`);
  const { rects, texts } = draw(xml);
  const bars = rects.filter((r) => r.kind === 'rect' && r.h > 5 && r.w < 100);
  assert.equal(bars.length, 12);
  const slot = (bars[3].x - bars[0].x);
  const barW = bars[0].w;
  // slot = 3 bars + 2 × 0.24 bar gaps + 1.05 bar gap
  assert.ok(Math.abs(slot / barW - (3 + 0.48 + 1.05)) < 0.05, `slot ${slot} / bar ${barW}`);
  // overlap −24 %: a gap of 0.24 bar between neighbours
  assert.ok(Math.abs((bars[1].x - bars[0].x - barW) / barW - 0.24) < 0.02);
  // the series' scheme colour went through the theme; the second series took the automatic accent2
  assert.match(JSON.stringify(bars[0].style), /#AA0000/i);
  assert.match(JSON.stringify(bars[1].style), /#445566/i);
  const l = find(texts, '4.3');
  assert.ok(l, 'value label shown');
  assert.ok(l.y + l.h <= bars[0].y + 2, 'outEnd: above the bar');
  // the deleted tick labels (tickLblPos none) are not drawn
  assert.ok(!find(texts, 'North'));
});

test('bar label positions: ctr in the middle, inBase near the base, inEnd inside the top', () => {
  for (const [pos, check] of [
    ['ctr', (l, b) => Math.abs(l.y + l.h / 2 - (b.y + b.h / 2)) < 4],
    ['inEnd', (l, b) => l.y >= b.y - 1 && l.y + l.h < b.y + b.h / 2],
    ['inBase', (l, b) => l.y > b.y + b.h / 2 && l.y + l.h <= b.y + b.h + 1],
  ]) {
    const xml = space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'A', [11, 22, 33, 44], `<c:dLbls><c:dLblPos val="${pos}"/><c:showVal val="1"/></c:dLbls>`)}</c:barChart>${axes()}`);
    const { rects, texts } = draw(xml);
    const bar = rects.filter((r) => r.kind === 'rect' && r.h > 5 && r.w < 200).sort((a, b) => b.h - a.h)[0];
    const l = find(texts, '44');
    assert.ok(l && check(l, bar), `${pos}: label ${JSON.stringify([l?.y, l?.h])} bar ${JSON.stringify([bar.y, bar.h])}`);
  }
});

test('legend: position bottom, right and top-right; overlay keeps the plot; deleted entries are left out', () => {
  const body = `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'Alpha', [1, 2, 3, 4])}${ser(1, 'Beta', [2, 3, 4, 5])}</c:barChart>${axes()}`;
  const legend = (pos, extra = '') => `<c:legend><c:legendPos val="${pos}"/>${extra}<c:overlay val="0"/></c:legend>`;
  const b = draw(space(body, legend('b')));
  const la = find(b.texts, 'Alpha'); const lb = find(b.texts, 'Beta');
  assert.ok(la.y > FRAME.y + FRAME.h * 0.85 && Math.abs(la.y - lb.y) < 1, 'bottom: one row under the plot');
  const r = draw(space(body, legend('r')));
  const ra = find(r.texts, 'Alpha'); const rb = find(r.texts, 'Beta');
  assert.ok(ra.x > FRAME.x + FRAME.w * 0.75 && rb.y > ra.y, 'right: a column at the right');
  const tr = draw(space(body, legend('tr')));
  assert.ok(find(tr.texts, 'Alpha').y < FRAME.y + 40, 'top right: at the top');
  // overlay: the plot keeps its full width
  const widest = (d) => Math.max(...d.rects.filter((x) => x.kind === 'rect' && x.h > 20).map((x) => x.x + x.w));
  const over = draw(space(body, `<c:legend><c:legendPos val="r"/><c:overlay val="1"/></c:legend>`));
  assert.ok(widest(over) > widest(r) + 20);
  const del = draw(space(body, legend('b', '<c:legendEntry><c:idx val="1"/><c:delete val="1"/></c:legendEntry>')));
  assert.ok(find(del.texts, 'Alpha') && !find(del.texts, 'Beta'));
});

test('axes: fixed min / max / major unit, number format, titles, gridlines and deleted axes', () => {
  const val = '<c:majorGridlines/><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Revenue</a:t></a:r></a:p></c:rich></c:tx></c:title><c:numFmt formatCode="&quot;$&quot;#,##0" sourceLinked="0"/><c:majorUnit val="250"/>';
  const xml = space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'A', [100, 400, 300, 700])}</c:barChart>`
    + axes('<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Region</a:t></a:r></a:p></c:rich></c:tx></c:title>', val).replace('<c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>', '<c:orientation val="minMax"/><c:max val="1000"/><c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>'));
  const { texts, nodes } = draw(xml);
  for (const t of ['$0', '$250', '$500', '$750', '$1,000']) assert.ok(find(texts, t), `tick ${t}`);
  assert.ok(find(texts, 'Region') && find(texts, 'Revenue'));
  assert.equal(find(texts, 'Revenue').rotation, -90);
  assert.ok(find(texts, 'North'));
  // 5 gridlines
  const lines = nodes.filter((n) => n.kind === 'rect' && !textOf(n) && n.h <= 1.5 && n.w > 100);
  assert.ok(lines.length >= 5);
  const gone = draw(space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'A', [1, 2, 3, 4])}</c:barChart>${axes().replace(/<c:delete val="0"\/>/g, '<c:delete val="1"/>')}`));
  assert.ok(!find(gone.texts, 'North') && !find(gone.texts, '0'));
});

test('data labels: number format from the cache (source linked) and the label\'s own; category and series names', () => {
  const linked = draw(space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'A', [0.25, 0.5, 0.125, 1], '<c:dLbls><c:showVal val="1"/></c:dLbls>', '0%')}</c:barChart>${axes()}`));
  assert.ok(find(linked.texts, '25%') && find(linked.texts, '13%'));
  const own = draw(space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'A', [1234, 2, 3, 4], '<c:dLbls><c:numFmt formatCode="#,##0.0" sourceLinked="0"/><c:showVal val="1"/><c:showCatName val="1"/><c:separator>: </c:separator></c:dLbls>')}</c:barChart>${axes()}`));
  assert.ok(find(own.texts, 'North: 1,234.0'));
});

test('horizontal bars put the first category at the bottom', () => {
  const xml = space(`<c:barChart><c:barDir val="bar"/><c:grouping val="clustered"/>${ser(0, 'A', [1, 2, 3, 4])}</c:barChart>${axes()}`);
  const { texts } = draw(xml);
  assert.ok(find(texts, 'North').y > find(texts, 'West').y);
});

test('line charts: label positions t / b / r and markers', () => {
  for (const pos of ['t', 'b', 'r']) {
    const xml = space(`<c:lineChart><c:grouping val="standard"/>${ser(0, 'A', [1.5, 2.5, 3.5, 4.5], `<c:marker><c:symbol val="circle"/><c:size val="7"/></c:marker><c:dLbls><c:dLblPos val="${pos}"/><c:showVal val="1"/></c:dLbls>`)}<c:marker val="1"/></c:lineChart>${axes()}`);
    const { texts, nodes } = draw(xml);
    const dots = nodes.filter((n) => n.kind === 'ellipse' || n.kind === 'circle');
    assert.equal(dots.length, 4, 'markers');
    const dot = dots[3]; const l = find(texts, '4.5');
    const cy = dot.y + dot.h / 2; const cx = dot.x + dot.w / 2;
    if (pos === 't') assert.ok(l.y + l.h <= cy);
    if (pos === 'b') assert.ok(l.y >= cy);
    if (pos === 'r') assert.ok(l.x >= cx);
  }
});

test('pie and doughnut: varyColors, theme colours per point, percentages, outside labels', () => {
  const pts = '<c:dPt><c:idx val="0"/><c:spPr><a:solidFill><a:schemeClr val="accent6"/></a:solidFill></c:spPr></c:dPt>';
  const xml = space(`<c:pieChart><c:varyColors val="1"/>${ser(0, 'Share', [50, 25, 15, 10], `${pts}<c:dLbls><c:dLblPos val="outEnd"/><c:showPercent val="1"/></c:dLbls>`)}<c:firstSliceAng val="0"/></c:pieChart>`, '<c:legend><c:legendPos val="r"/></c:legend>');
  const { texts, nodes, svg } = draw(xml);
  const svgs = nodes.filter((n) => n.image);
  assert.ok(svgs.length >= 1);
  const src = svg(svgs[0]);
  assert.match(src, /#0000AA/i, 'the point colour');
  assert.match(src, /#445566/i, 'varyColors: the second slice takes accent2');
  for (const t of ['50%', '25%', '15%', '10%']) assert.ok(find(texts, t), t);
  // the legend lists the categories
  assert.ok(find(texts, 'North') && find(texts, 'West'));
});
