/**
 * Data charts (`src/chart`): the spec → ECharts option compiler for every
 * type, server-side rendering to SVG in node, validation and round-trip
 * through the document loader, the SVG export, the shared `add_chart` op,
 * CSV paste and the deck `chart` / `dashboard` layouts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { CHART_TYPES } from '../src/chart/types.ts';
import {
  normalizeChartSpec, sanitizeOption, chartFromCsv, looksLikeChartData, suggestChartType, chartTable, resolveChartType,
  chartDataToCsv, rowsFromCsv,
} from '../src/chart/data.ts';
import { compileChart, chartEnv, chartPalette, formatValue, mergeOption } from '../src/chart/compile.ts';
import { loadCharts, renderChart, chartMarkup, ensureChartsReady, chartsReady, cleanSsrSvg } from '../src/chart/render.ts';
import { chartDoc } from '../src/chart/doc.ts';
import { THEME } from '../src/engine/theme.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { docToJson, jsonToDoc } from '../src/io/serialize.ts';
import { validatePlan, applyPlanTo, OP_NAMES } from '../src/ai/ops.ts';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { clipboardDiagramPayload } from '../src/io/sniffDiagram.ts';
import { buildDeck } from '../src/present/deck.ts';
import { docToHtml } from '../src/io/htmlViewer.ts';
import { docToDrawio } from '../src/io/exportDrawio.ts';

const SPECS = {
  bar: { data: { categories: ['A', 'B', 'C'], series: [{ name: 'x', values: [3, 5, 2] }, { name: 'y', values: [4, 1, 6] }] } },
  line: { data: { categories: ['Jan', 'Feb', 'Mar'], values: [10, 12, 9] } },
  area: { stacked: true, data: { categories: ['Mon', 'Tue'], series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [3, 4] }] } },
  pie: { data: { categories: ['a', 'b', 'c'], values: [50, 30, 20] } },
  donut: { unit: '$', data: { categories: ['a', 'b'], values: [700, 300] } },
  scatter: { data: { points: [[1, 2], [3, 4, 10], [5, 1, 3]] } },
  radar: { data: { categories: ['Cost', 'Speed', 'Scale'], series: [{ name: 'A', values: [80, 60, 70] }] } },
  funnel: { data: { categories: ['Visit', 'Signup', 'Pay'], values: [1000, 300, 90] } },
  gauge: { unit: '%', data: { value: 72 } },
  heatmap: { data: { rows: [['', 'Mon', 'Tue'], ['9am', 1, 2], ['12pm', 3, 4]] } },
  treemap: { data: { rows: [['Org', 'Team', 'GB'], ['Eng', 'Web', 4], ['Eng', 'Data', 6], ['Ops', 'SRE', 3]] } },
  sankey: { data: { links: [{ source: 'a', target: 'b', value: 3 }, { source: 'b', target: 'c', value: 2 }] } },
  sunburst: { data: { tree: [{ name: 'x', children: [{ name: 'y', value: 3 }, { name: 'z', value: 1 }] }] } },
  candlestick: { data: { rows: [['Date', 'Open', 'Close', 'Low', 'High'], ['d1', 10, 12, 8, 14], ['d2', 12, 9, 7, 13]] } },
  waterfall: { data: { categories: ['Start', 'Up', 'Down', 'Total'], values: [100, 20, -15, null] } },
  combo: { data: { categories: ['a', 'b', 'c'], series: [{ name: 'Orders', values: [1200, 1500, 1700] }, { name: 'Rate', values: [2.1, 2.5, 2.9] }] } },
  lollipop: { data: { categories: ['a', 'b', 'c'], values: [5, 3, 1] } },
  slope: { data: { rows: [['Region', '2025', '2026'], ['US', 180, 120], ['EU', 140, 165]] } },
  bullet: { data: { rows: [['Measure', 'Actual', 'Target'], ['Revenue', 92, 85], ['Margin', 71, 75]] } },
  kpi: { unit: '$', data: { values: [10, 12, 15, 14, 18] } },
};

const env = chartEnv(THEME, 520, 320);
const seriesTypes = (o) => (o.series ?? []).map((s) => s.type);

test('every chart type has a test spec', () => {
  assert.deepEqual(Object.keys(SPECS).sort(), [...CHART_TYPES].sort());
});

for (const type of CHART_TYPES) {
  test(`compile: ${type}`, () => {
    const o = compileChart({ type, ...SPECS[type] }, env, 'Title');
    assert.equal(o.animation, false);
    assert.ok(Array.isArray(o.color) && o.color.length >= 3, 'palette');
    assert.equal(o.title[0].text, 'Title');
    // the same spec in motion: an entry with a duration, no change to what is drawn
    const m = compileChart({ type, ...SPECS[type] }, env, 'Title', {});
    assert.equal(m.animation, true, `${type} moves`);
    assert.ok(m.animationDuration >= 0);
    assert.deepEqual(seriesTypes(m), seriesTypes(o));
    const want = { area: 'line', donut: 'pie', waterfall: 'bar', combo: 'bar', lollipop: 'scatter', slope: 'line', bullet: 'bar', kpi: 'line' }[type] ?? type;
    assert.ok(seriesTypes(o).includes(want), `${type} → ${seriesTypes(o)}`);
  });
}

test('compile details: rounded bars, labels, stacking, horizontal, highlight, dual axis, donut total, waterfall', () => {
  const bar = compileChart({ type: 'bar', ...SPECS.bar }, env);
  assert.deepEqual(bar.series[0].itemStyle.borderRadius.slice(2), [0, 0]);
  assert.equal(bar.series[0].label.show, true);
  assert.equal(bar.legend !== undefined, true, 'two series → legend');
  const one = compileChart({ type: 'line', ...SPECS.line }, env);
  assert.equal(one.legend, undefined, 'one series → no legend');
  const st = compileChart({ type: 'bar', stacked: true, ...SPECS.bar }, env);
  assert.ok(st.series.every((s) => s.stack === 'total'));
  const hz = compileChart({ type: 'bar', horizontal: true, ...SPECS.bar }, env);
  assert.equal(hz.yAxis.type, 'category');
  assert.equal(hz.xAxis.type, 'value');
  const hl = compileChart({ type: 'bar', data: { categories: ['a', 'b'], values: [1, 2], highlight: ['b'] } }, env);
  assert.notEqual(hl.series[0].data[0].itemStyle.color, hl.series[0].data[1].itemStyle.color);
  const combo = compileChart({ type: 'combo', ...SPECS.combo }, env);
  assert.equal(combo.yAxis.length, 2, 'scales 500× apart → second axis');
  assert.equal(combo.series[1].type, 'line');
  assert.equal(combo.series[1].yAxisIndex, 1);
  const donut = compileChart({ type: 'donut', ...SPECS.donut }, env);
  assert.equal(donut.title.at(-1).text, '$1,000');
  const wf = compileChart({ type: 'waterfall', ...SPECS.waterfall }, env);
  assert.deepEqual(wf.series[0].data, [0, 100, 105, 0]);
  assert.deepEqual(wf.series[1].data.map((d) => d.value), [100, 20, 15, 105]);
});

test('palette: theme colours without near-duplicates, named and literal palettes', () => {
  const p = chartPalette({}, env);
  assert.ok(!p.includes('#0E4C6B'), 'TEAL is a near-duplicate of BLUE');
  assert.equal(chartPalette({ palette: ['#ff0000'] }, env)[0], '#ff0000');
  assert.equal(chartPalette({ palette: 'spectrum' }, env)[0], '#06B6D4');
  assert.equal(chartPalette({ palette: 'mono' }, env).length, 6);
});

test('numbers: grouping, compact, currency prefix, unit suffix', () => {
  assert.equal(formatValue(1234), '1,234');
  assert.equal(formatValue(1234567, '', true), '1.2M');
  assert.equal(formatValue(42, '$'), '$42');
  assert.equal(formatValue(-42, '$'), '−$42');
  assert.equal(formatValue(12.5, '%'), '12.5%');
  assert.equal(formatValue(30, 'ms'), '30 ms');
});

test('the raw option override is sanitised and merged', () => {
  const clean = sanitizeOption({
    a: 1, f: () => 1, __proto__x: 2, nested: { link: 'https://x', ok: 'y', bad: 'javascript:alert(1)' },
    graphic: [{}], symbol: 'image://http://evil/x.png', ['__proto__']: { polluted: true },
  });
  assert.equal(clean.a, 1);
  assert.equal(clean.f, undefined);
  assert.equal(clean.nested.link, undefined);
  assert.equal(clean.nested.bad, undefined);
  assert.equal(clean.graphic, undefined);
  assert.equal(clean.symbol, undefined);
  assert.equal({}.polluted, undefined);
  const merged = mergeOption({ series: [{ type: 'bar', label: { show: true } }], grid: { left: 1 } }, { series: [{ label: { show: false } }], grid: { top: 3 } });
  assert.deepEqual(merged, { series: [{ type: 'bar', label: { show: false } }], grid: { left: 1, top: 3 } });
  const o = compileChart({ type: 'bar', ...SPECS.bar, option: { yAxis: { min: 0, max: 10 } } }, env);
  assert.equal(o.yAxis.max, 10);
});

test('data: rows with a header, CSV sniffing, type suggestion, aliases, CSV round trip', () => {
  const t = chartTable({ rows: [['Region', '2025', '2026'], ['EMEA', '42', '51'], ['APAC', '$31', '44']] });
  assert.deepEqual(t.cats, ['EMEA', 'APAC']);
  assert.deepEqual(t.series.map((s) => s.name), ['2025', '2026']);
  assert.deepEqual(t.series[0].values, [42, 31]);
  assert.ok(looksLikeChartData('Month,Sales\nJan,12\nFeb,15\n'));
  assert.ok(looksLikeChartData('Month\tSales\tCost\nJan\t12\t3\nFeb\t15\t4'));
  assert.ok(!looksLikeChartData('graph TD\nA-->B'));
  assert.ok(!looksLikeChartData('just a sentence, with a comma'));
  assert.equal(suggestChartType({ rows: [['Month', 'Sales'], ['Jan', 1], ['Feb', 2], ['Mar', 3], ['Apr', 4], ['May', 5]] }), 'line');
  assert.equal(suggestChartType({ categories: ['a', 'b', 'c'], values: [50, 30, 20] }), 'donut');
  assert.equal(suggestChartType({ links: [{ source: 'a', target: 'b', value: 1 }] }), 'sankey');
  assert.equal(resolveChartType('Doughnut'), 'donut');
  assert.equal(resolveChartType('column'), 'bar');
  const spec = chartFromCsv('Month,Sales\nJan,12\nFeb,15');
  assert.deepEqual(rowsFromCsv(chartDataToCsv(spec.data)), spec.data.rows);
});

test('SSR: echarts renders a clean SVG fragment for every type', async () => {
  await loadCharts();
  assert.ok(chartsReady());
  for (const type of CHART_TYPES) {
    const r = renderChart({ type, ...SPECS[type] }, env, `t-${type}`, 'Title');
    assert.equal(r.ready, true, type);
    assert.equal(r.error, undefined, `${type}: ${r.error}`);
    assert.ok(r.svg.length > 200, type);
    assert.ok(!r.svg.includes('<svg'), `${type}: a fragment, not a document`);
    assert.ok(!/<style|class="|zr\d+-/.test(r.svg), `${type}: no ECharts classes, CSS or shared ids`);
    assert.ok(/<(path|rect|text)\b/.test(r.svg), type);
    // well-formed enough for an XML parser: every tag closed
    const opens = (r.svg.match(/<(path|text|g|rect|polyline|polygon|circle|defs|linearGradient|clipPath)\b[^>]*[^/]>/g) ?? []).length;
    const closes = (r.svg.match(/<\/(path|text|g|rect|polyline|polygon|circle|defs|linearGradient|clipPath)>/g) ?? []).length;
    assert.equal(opens, closes, `${type}: balanced tags`);
  }
});

test('SSR: text is escaped, ids are unique per node, renders are cached', async () => {
  await loadCharts();
  const r = renderChart({ type: 'bar', title: '<b>&"x', data: { categories: ['<i>'], values: [1] } }, env, 'n1');
  assert.ok(!r.svg.includes('<b>') && !r.svg.includes('<i>'));
  const g = renderChart({ type: 'area', ...SPECS.area }, env, 'nodeA');
  const g2 = renderChart({ type: 'area', ...SPECS.area }, env, 'nodeB');
  const idsA = [...g.svg.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(idsA.length > 0, 'area gradients carry ids');
  assert.ok(idsA.every((id) => id.startsWith('nodeA-')));
  assert.equal(g2.svg, g.svg.split('nodeA-').join('nodeB-'), 'same render, different prefix');
});

test('cleanSsrSvg strips the wrapper, CSS and classes', () => {
  const out = cleanSsrSvg('<svg width="10" height="10" viewBox="0 0 10 10">\n<rect width="10" height="10" x="0" y="0" fill="none"></rect>\n<path d="M0 0" class="zr3-cls-0" ecmeta_series_index="0" ecmeta_data_index="2" ecmeta_ssr_type="chart"></path><text dominant-baseline="central">a</text><style>.zr3-cls-0{}</style></svg>');
  assert.equal(out, '<path d="M0 0" data-si="0" data-di="2"></path><text dy="0.35em">a</text>');
});

test('serialize: a chart node round-trips and its spec is validated', () => {
  const doc = chartDoc({ type: 'bar', title: 'T', ...SPECS.bar, option: { grid: { top: 4 } } });
  const back = jsonToDoc(docToJson(doc));
  assert.ok(back.ok);
  assert.deepEqual(back.doc.nodes.chart.chart, doc.nodes.chart.chart);
  const evil = JSON.parse(docToJson(doc));
  evil.nodes.chart.chart.option = { f: 'ok', graphic: [{ type: 'image' }], series: [{ symbol: 'image://x' }] };
  evil.nodes.chart.chart.type = 'nonsense';
  const r = jsonToDoc(JSON.stringify(evil));
  assert.ok(r.ok);
  assert.equal(r.doc.nodes.chart.chart.type, undefined);
  assert.equal(r.doc.nodes.chart.chart.option.graphic, undefined);
  assert.deepEqual(r.doc.nodes.chart.chart.option.series, [{}]);
});

test('export: the SVG carries the chart, positioned on the node; draw.io carries a picture', async () => {
  await ensureChartsReady();
  const doc = chartDoc({ type: 'bar', title: 'Revenue', ...SPECS.bar });
  const svg = docToSvg(doc, { embedFonts: false });
  assert.match(svg, /data-kind="chart"/);
  assert.match(svg, /<g transform="translate\(16 16\)" data-chart="">/);
  assert.match(svg, /data-di="2"/);
  assert.ok(svg.includes('>Revenue<'));
  assert.ok(!svg.includes('Loading chart'));
  const html = docToHtml(doc, svg);
  assert.match(html, /id="plota-charts"/);
  assert.match(docToDrawio(doc), /image=data:image\/svg\+xml,/);
  assert.ok(chartMarkup(doc.nodes.chart, THEME).svg.includes('Revenue'));
});

test('ops: add_chart validates, places and declares; update_node patches the chart', () => {
  assert.ok(OP_NAMES.includes('add_chart'));
  const doc = chartDoc({ type: 'bar', ...SPECS.bar });
  doc.nodes = {}; doc.order = [];
  const v = validatePlan(doc, [
    { op: 'addChart', args: { id: 'c', chart: { type: 'doughnut', title: 'Share', data: { categories: ['a', 'b'], values: [1, 2] } } } },
    { op: 'update_node', args: { id: 'c', chart: { unit: '%' } } },
  ]);
  assert.ok(v.ok, JSON.stringify(v));
  const r = applyPlanTo(doc, v.ops, { newId: () => 'N1' });
  const n = doc.nodes.N1;
  assert.equal(n.kind, 'chart');
  assert.equal(n.chart.type, 'donut');
  assert.equal(n.chart.unit, '%');
  assert.deepEqual(n.chart.data.values, [1, 2], 'a patch without data keeps the data');
  assert.equal(n.text, 'Share');
  assert.deepEqual(r.addedNodes, ['N1']);
  const csv = validatePlan(doc, [{ op: 'add_chart', args: { chart: { csv: 'Month,Sales\nJan,1\nFeb,2' } } }]);
  assert.ok(csv.ok && csv.ops[0].args.chart.data.rows.length === 3);
  const none = validatePlan(doc, [{ op: 'add_chart', args: { chart: { type: 'bar' } } }]);
  assert.equal(none.ok, false);
});

test('paste: a CSV table becomes one chart node', async () => {
  const text = 'Region\t2025\t2026\nEMEA\t42\t51\nAPAC\t31\t44';
  assert.equal(clipboardDiagramPayload(text, '')?.kind, 'csv');
  const r = await importClipboardDiagram(text);
  assert.ok(r.ok);
  assert.equal(r.source, 'csv');
  const nodes = Object.values(r.diagram.nodes);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].kind, 'chart');
  assert.deepEqual(nodes[0].chart.data.rows[0], ['Region', '2025', '2026']);
});

test('deck: the chart layout draws a real chart (old and new specs), the dashboard lints clean', () => {
  const res = buildDeck({
    slides: [
      { layout: 'chart', title: 'Legacy bars', data: [{ label: 'a', value: 3, highlight: true, display: '3 ms' }, { label: 'b', value: 2 }], insight: { value: '3x', label: 'faster' } },
      { layout: 'chart', title: 'A line', takeaway: 'It went up', chart: { type: 'line', data: { categories: ['Q1', 'Q2', 'Q3'], values: [1, 2, 3] } } },
      {
        layout: 'dashboard', title: 'Health',
        kpis: [{ value: '99.9%', label: 'Uptime' }, { value: '120 ms', label: 'p95' }],
        charts: [
          { type: 'bar', title: 'Deploys', data: { categories: ['a', 'b'], values: [1, 2] } },
          { type: 'donut', title: 'Errors', data: { categories: ['4xx', '5xx'], values: [3, 1] } },
          { type: 'area', title: 'Traffic', data: { categories: ['M', 'T', 'W'], values: [3, 4, 5] } },
          { type: 'gauge', title: 'Budget', unit: '%', data: { value: 64 } },
        ],
      },
    ],
  });
  const errors = res.issues.filter((i) => i.severity === 'error');
  assert.deepEqual(errors, []);
  assert.deepEqual(res.issues.filter((i) => i.code === 'OVERFLOW' || i.code === 'OVERLAP' || i.code === 'SPEC'), []);
  const charts = res.file.pages.map((p) => Object.values(p.doc.nodes).filter((n) => n.kind === 'chart'));
  assert.equal(charts[0].length, 1);
  assert.deepEqual(charts[0][0].chart.data.highlight, ['a']);
  assert.deepEqual(charts[0][0].chart.data.labels, ['3 ms', '']);
  assert.equal(charts[1][0].chart.type, 'line');
  assert.equal(charts[2].length, 4);
  // painted in the deck theme
  assert.ok(Array.isArray(charts[2][0].chart.palette));
  assert.ok(charts[2][0].chart.colors.text);
  assert.throws(() => buildDeck({ slides: [{ layout: 'chart', title: 'x' }] }), /needs "chart"/);
});

test('cli: plota chart data.csv --type bar -o chart.svg (and .diagram.json, a JSON spec, bad input)', async () => {
  const { runCli } = await import('../src/cli/index.ts');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'plota-chart-cli-'));
  try {
    const csv = join(dir, 'sales.csv');
    writeFileSync(csv, 'Region,2025,2026\nEMEA,42,51\nAPAC,31,44\nAMER,50,55\n');
    const out = join(dir, 'chart.svg');
    const r = await runCli(['chart', csv, '--type', 'bar', '--title', 'APAC grew fastest', '--unit', '$', '-o', out]);
    assert.equal(r.code, 0, r.stderr);
    const svg = readFileSync(out, 'utf8');
    assert.ok(svg.startsWith('<svg') || svg.startsWith('<?xml'));
    assert.match(svg, /data-kind="chart"/);
    assert.ok(svg.includes('APAC grew fastest') && svg.includes('EMEA') && !svg.includes('Loading chart'));
    const json = join(dir, 'chart.diagram.json');
    assert.equal((await runCli(['chart', csv, '--palette', 'brand', '--size', '640x400', '-o', json])).code, 0);
    const n = Object.values(JSON.parse(readFileSync(json, 'utf8')).nodes ?? JSON.parse(readFileSync(json, 'utf8')).pages[0].doc.nodes).find((x) => x.kind === 'chart');
    assert.equal(n.chart.palette, 'brand');
    assert.equal(n.w, 640);
    const spec = join(dir, 'spec.json');
    writeFileSync(spec, JSON.stringify({ type: 'gauge', unit: '%', data: { value: 72 } }));
    const g = await runCli(['chart', spec, '-o', join(dir, 'g.svg')]);
    assert.equal(g.code, 0, g.stderr);
    assert.match(readFileSync(join(dir, 'g.svg'), 'utf8'), /72%/);
    assert.equal((await runCli(['chart', csv, '--type', 'nope'])).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bars with long category names go down the side unless horizontal is given', async () => {
  const { normalizeChartSpec } = await import('../src/chart/data.ts');
  const long = ['Authentication and single sign-on', 'Billing and invoices', 'Mobile app (iOS and Android)', 'Reporting and dashboards', 'Integrations marketplace', 'Data import and export'];
  const spec = (cats, extra = {}) => normalizeChartSpec({ type: 'bar', data: { categories: cats, series: [{ name: 'n', values: cats.map((_, i) => i + 1) }] }, ...extra });
  assert.equal(spec(long).horizontal, true);
  assert.equal(spec(['Q1', 'Q2', 'Q3', 'Q4']).horizontal, undefined, 'short names stay under their bars');
  assert.equal(spec(long, { horizontal: false }).horizontal, false, 'an explicit choice is kept');
  assert.equal(normalizeChartSpec({ type: 'line', data: { categories: long, series: [{ name: 'n', values: [1, 2, 3, 4, 5, 6] }] } }).horizontal, undefined, 'only bars');
});
