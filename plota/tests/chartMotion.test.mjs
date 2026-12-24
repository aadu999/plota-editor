/**
 * Charts, second generation: design presets, annotations, the new types
 * (lollipop, slope, bullet, kpi), 100% stacks, empty data, motion (entry,
 * stagger, story frames) in the compiler, the animated server-side render, the
 * HTML page / deck runtimes, the PowerPoint entrance, the CLI flags, the chart
 * catalogue the Charts panel draws from, and the spec validator.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHART_TYPES, CHART_PRESETS } from '../src/chart/types.ts';
import { normalizeChartSpec, cleanAnimation, cleanAnnotations, resolveChartType } from '../src/chart/data.ts';
import { compileChart, chartEnv, chartPalette, chartStorySteps, chartTiming } from '../src/chart/compile.ts';
import { loadCharts, renderChart, chartMotionFrames } from '../src/chart/render.ts';
import { chartDoc } from '../src/chart/doc.ts';
import { CHART_SAMPLES, CHART_PURPOSES, TYPE_LABEL, PRESET_LABEL } from '../src/chart/catalog.ts';
import { THEME } from '../src/engine/theme.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { docToHtml } from '../src/io/htmlViewer.ts';
import { deckToHtml } from '../src/present/deckHtml.ts';
import { exportPptx } from '../src/present/pptx/write/index.ts';
import { openZip } from '../src/io/zipRead.ts';
import { runCli } from '../src/cli/index.ts';
import { validatePlan, applyPlanTo } from '../src/ai/ops.ts';

const env = chartEnv(THEME, 520, 320);
const dark = chartEnv({ ...THEME, canvasBg: '#0F1722' }, 520, 320);
const S = CHART_SAMPLES;

test('catalogue: every type has a label and a sample; the gallery groups name only real types', () => {
  for (const t of CHART_TYPES) {
    assert.ok(TYPE_LABEL[t], t);
    assert.equal(S[t].type, t);
  }
  for (const p of CHART_PRESETS) assert.ok(PRESET_LABEL[p].hint);
  const listed = new Set(CHART_PURPOSES.flatMap((g) => g.items.map((i) => i.type)));
  assert.equal(listed.size, CHART_TYPES.length, 'the gallery shows every type');
});

test('every type × preset compiles, in light and dark, still and moving', () => {
  for (const t of CHART_TYPES) {
    for (const preset of CHART_PRESETS) {
      for (const e of [env, dark]) {
        const still = compileChart({ ...S[t], preset }, e);
        assert.equal(still.animation, false, `${t}/${preset} still`);
        const moving = compileChart({ ...S[t], preset }, e, undefined, {});
        assert.equal(moving.animation, true, `${t}/${preset} moving`);
        assert.ok((moving.series ?? []).length > 0, `${t}/${preset} draws series`);
      }
    }
  }
});

test('presets change the look: bold gradients and shadows, editorial greys, minimal drops the grid', () => {
  const bar = (preset) => compileChart({ ...S.bar, preset }, env);
  assert.equal(typeof bar('bold').series[0].data[0].itemStyle.color, 'object', 'bold bars are gradients');
  assert.ok(bar('bold').series[0].data[0].itemStyle.shadowBlur > 0, 'bold bars cast a soft shadow');
  assert.equal(typeof bar('clean').series[0].data[0].itemStyle.color, 'string', 'clean bars are flat');
  assert.equal(bar('minimal').yAxis.splitLine.show, false, 'minimal: no grid');
  assert.equal(bar('minimal').yAxis.axisLabel.show, false, 'minimal: no value axis labels');
  const ed = compileChart({ ...S.line, preset: 'editorial' }, env);
  assert.notEqual(ed.series[0].color, ed.series[1].color);
  assert.ok(ed.series[0].endLabel?.show && !ed.legend, 'editorial names lines at their ends instead of a legend');
  assert.ok(bar('bold').title[0].textStyle.fontSize > bar('clean').title[0].textStyle.fontSize, 'bold title is bigger');
});

test('highlight: categories on one series, a named series on many', () => {
  const one = compileChart({ type: 'bar', data: { categories: ['a', 'b'], values: [1, 2], highlight: ['b'] } }, env);
  assert.notEqual(one.series[0].data[0].itemStyle.color, one.series[0].data[1].itemStyle.color);
  const many = compileChart({ ...S.bar, data: { ...S.bar.data, highlight: ['2026'] } }, env);
  const neutral = many.series[0].color;
  assert.notEqual(many.series[1].color, neutral, 'the named series keeps its colour');
  const plain = compileChart(S.bar, env);
  assert.notEqual(plain.series[0].color, neutral, 'without highlight both series are coloured');
});

test('annotations: target line, average, max pin, callout and band land on the right series', () => {
  const o = compileChart({
    ...S.bar,
    annotations: [
      { kind: 'target', value: 50, label: 'Plan' }, { kind: 'average' }, { kind: 'max' },
      { kind: 'callout', at: 'APAC', series: '2026', label: 'Fastest' }, { kind: 'band', value: 40, to: 60, label: 'Goal' },
    ],
  }, env);
  const s0 = o.series[0];
  const s1 = o.series[1];
  assert.equal(s0.markLine.data[0].yAxis, 50);
  assert.equal(s0.markLine.data[0].label.formatter, 'Plan');
  assert.equal(s0.markLine.data[1].type, 'average');
  assert.deepEqual(s0.markPoint.data[0].coord, ['Americas', 58], 'max of the first series');
  assert.deepEqual(s1.markPoint.data[0].coord, ['APAC', 44], 'callout on the named series');
  assert.equal(s1.markPoint.data[0].label.formatter, 'Fastest');
  assert.equal(s0.markArea.data[0][0].yAxis, 40);
  // horizontal bars swap the axes
  const h = compileChart({ ...S.bar, horizontal: true, annotations: [{ kind: 'target', value: 50 }] }, env);
  assert.equal(h.series[0].markLine.data[0].xAxis, 50);
  // the validator repairs and bounds them
  assert.deepEqual(cleanAnnotations([{ kind: 'goal', value: '80' }, { kind: 'nonsense' }, { kind: 'target' }, { type: 'peak' }]), [{ kind: 'target', value: 80 }, { kind: 'max' }]);
});

test('new types and variants: lollipop, slope, bullet, kpi, 100% stacks, empty data', () => {
  const lol = compileChart(S.lollipop, env);
  assert.deepEqual(lol.series.map((s) => s.type), ['bar', 'scatter']);
  const slope = compileChart(S.slope, env);
  assert.equal(slope.series.length, 4, 'one line per item');
  assert.deepEqual(slope.xAxis.data, ['2025', '2026']);
  const bullet = compileChart(S.bullet, env);
  assert.deepEqual(bullet.series.map((s) => s.type), ['bar', 'bar', 'bar', 'bar', 'scatter'], 'three bands, the actual, the target');
  const kpi = compileChart(S.kpi, env);
  assert.ok(kpi.title.some((t) => t.text === '$241k'), 'the headline is the last value');
  assert.ok(kpi.title.some((t) => /▲ 6\.6%/.test(t.text)), 'the change against the previous value');
  const pct = compileChart({ ...S.bar, stacked: 'percent' }, env);
  assert.equal(pct.yAxis.max, 100);
  assert.equal(pct.series[0].data[0].value + pct.series[1].data[0].value, 100);
  const empty = compileChart({ type: 'bar', title: 'T', data: {} }, env);
  assert.ok(empty.title.some((t) => t.text === 'No data yet'), 'an empty chart says so');
  assert.equal(resolveChartType('dumbbell'), 'slope');
  assert.equal(resolveChartType('sparkline'), 'kpi');
});

test('palettes: vivid has its own dark steps; brand neighbours stay apart', () => {
  assert.notDeepEqual(chartPalette({ palette: 'vivid' }, env), chartPalette({ palette: 'vivid' }, dark));
  assert.equal(chartPalette({ palette: 'brand' }, env)[5], '#F97316', 'orange no longer sits next to lime');
});

test('motion: duration, easing, stagger by point and by series, delay, fade', () => {
  const o = compileChart({ ...S.bar, animation: { duration: 'slow', easing: 'spring', delay: 200 } }, env, undefined, {});
  assert.equal(o.animationDuration, 1400);
  assert.match(o.animationEasing, /^cubic-bezier/);
  assert.equal(o.series[0].animationDelay(0), 200);
  assert.ok(o.series[0].animationDelay(3) > o.series[0].animationDelay(1), 'points stagger');
  const bySeries = compileChart({ ...S.bar, animation: { stagger: 'series' } }, env, undefined, {});
  assert.ok(bySeries.series[1].animationDelay > bySeries.series[0].animationDelay);
  const pie = compileChart({ ...S.donut, animation: { entry: 'sweep' } }, env, undefined, {});
  assert.equal(pie.series[0].animationType, 'expansion');
  const still = compileChart({ ...S.bar, animation: false }, env, undefined, {});
  assert.equal(still.animation, false, 'animation:false is still even where motion plays');
  assert.equal(chartTiming({ ...S.line }).duration, 1100, 'lines draw a touch slower');
  assert.deepEqual(cleanAnimation({ entry: 'grow', duration: 99999, story: true, bogus: 1 }), { entry: 'grow', duration: 6000, story: 'series' });
  assert.equal(cleanAnimation('none'), false);
});

test('story frames: steps, fixed axes, earlier steps still, captions as the subtitle', () => {
  const spec = { ...S.bar, animation: { story: 'series', captions: ['First', 'Second'] } };
  assert.equal(chartStorySteps(spec), 2);
  assert.equal(chartStorySteps({ ...S.bar, animation: { story: 'points' } }), 4);
  assert.equal(chartStorySteps(S.bar), 1);
  const f0 = compileChart(spec, env, undefined, { frame: 0 });
  const f1 = compileChart(spec, env, undefined, { frame: 1 });
  assert.ok(f0.series[1].data.every((d) => d.value === null), 'step 1 hides the second series');
  assert.equal(f0.yAxis.max, f1.yAxis.max, 'the axis is fixed across steps');
  assert.equal(f1.series[0].animation, false, 'the step already shown holds still');
  assert.notEqual(f1.series[1].animation, false, 'the new step enters');
  assert.equal(f0.title[0].subtext, 'First');
  assert.equal(f1.title[0].subtext, 'Second');
  const pinned = { ...spec, annotations: [{ kind: 'callout', at: 'APAC', series: '2026', label: 'x' }, { kind: 'target', value: 50 }] };
  assert.equal(compileChart(pinned, env, undefined, { frame: 0 }).series[1].markPoint, undefined, 'no pin on a series not shown yet');
  assert.ok(compileChart(pinned, env, undefined, { frame: 1 }).series[1].markPoint, 'the pin arrives with its series');
  assert.ok(compileChart(pinned, env, undefined, { frame: 0 }).series[0].markLine, 'a target line is there from the start');
  const pts = compileChart({ ...S.bar, animation: { story: 'points' } }, env, undefined, { frame: 1 });
  assert.equal(pts.series[0].animationDuration(1), chartTiming(S.bar).duration);
  assert.equal(pts.series[0].animationDuration(0), 0);
  assert.equal(pts.series[0].data[2].value, null);
});

test('animated SSR: keyframes for every type, bars grow by their own CSS, static stays clean', async () => {
  await loadCharts();
  for (const t of CHART_TYPES) {
    const r = renderChart(S[t], env, `m-${t}`, undefined, {});
    assert.equal(r.error, undefined, `${t}: ${r.error}`);
    assert.ok(!/zr\d+-/.test(r.svg), `${t}: ids made unique`);
    assert.ok(!/:hover/.test(r.svg), `${t}: no hover CSS`);
    assert.ok(!/ecmeta_/.test(r.svg), `${t}: no ECharts metadata`);
  }
  const bar = renderChart(S.bar, env, 'mb', undefined, {});
  assert.match(bar.svg, /@keyframes mb-growv/);
  assert.equal((bar.svg.match(/animation:mb-growv/g) ?? []).length, 8, 'every bar grows, no legend icon does');
  const line = renderChart(S.line, env, 'ml', undefined, {});
  assert.match(line.svg, /@keyframes ml-ani-\d+/, 'lines draw with ECharts keyframes');
  const fade = renderChart({ ...S.bar, animation: { entry: 'fade' } }, env, 'mf', undefined, {});
  assert.match(fade.svg, /<g class="mf-in">/);
  const still = renderChart(S.bar, env, 'ms');
  assert.ok(!/<style|@keyframes|class="/.test(still.svg), 'a still render has no CSS');
});

test('exports: SVG still, HTML page and deck animated with story frames', async () => {
  await loadCharts();
  const spec = { ...S.bar, animation: { story: 'series' } };
  const doc = chartDoc(spec);
  const svg = docToSvg(doc, { embedFonts: false });
  assert.ok(!/@keyframes|data-motion/.test(svg), 'an SVG file is the final frame');
  const moving = docToSvg(doc, { embedFonts: false, animateCharts: true });
  assert.match(moving, /data-motion="" data-story="2"/);
  assert.equal((moving.match(/data-frame="/g) ?? []).length, 2);
  assert.match(moving, /<g data-frame="0" style="display:none">/, 'without a runtime the whole chart (last frame) shows');
  assert.equal(chartMotionFrames(doc.nodes.chart, THEME).length, 2);
  const html = docToHtml(doc, moving, { title: 'x' });
  assert.match(html, /classList\.add\('js'\)/);
  assert.match(html, /IntersectionObserver/);
  assert.match(html, /prefers-reduced-motion/);
  const still = chartDoc({ ...S.bar, animation: false });
  assert.ok(!/data-motion/.test(docToSvg(still, { animateCharts: true, embedFonts: false })), 'animation:false stays still');
  const deck = deckToHtml({ title: 'd', pages: [{ id: 'p1', name: 'One', doc }, { id: 'p2', name: 'Two', doc: chartDoc(S.line) }] });
  assert.match(deck, /s1ch-chart-/);
  assert.match(deck, /s2ch-chart-/, 'chart class names are scoped per slide');
  assert.match(deck, /function step\(\)/);
});

test('PowerPoint: an animated chart gets an entrance effect, a still one does not', async () => {
  await loadCharts();
  const page = (id, spec) => ({ id, name: id, doc: { ...chartDoc(spec), id } });
  const { bytes } = await exportPptx({ title: 'd', pages: [page('a', { ...S.bar, animation: { duration: 'fast' } }), page('b', S.bar), page('c', { ...S.donut, animation: {} })] });
  const zip = openZip(bytes);
  const a = await zip.text('ppt/slides/slide1.xml');
  const b = await zip.text('ppt/slides/slide2.xml');
  const c = await zip.text('ppt/slides/slide3.xml');
  assert.match(a, /<p:timing>.*presetClass="entr".*filter="wipe\(up\)".*<p:cTn id="\d+" dur="520"\/>.*<p:bldGraphic spid="\d+" grpId="0"><p:bldAsOne\/>/);
  const spid = /<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="(\d+)"/.exec(a)?.[1];
  assert.ok(spid && a.includes(`<p:spTgt spid="${spid}"/>`), 'the effect targets the chart frame');
  assert.ok(a.indexOf('</p:clrMapOvr><p:timing>') > 0, 'timing follows the colour map');
  assert.ok(!b.includes('<p:timing>'), 'no animation set: no effect');
  assert.match(c, /filter="wheel\(1\)"/, 'a donut turns in');
});

test('ops: add_chart and update_node carry preset, annotations and animation', () => {
  const doc = chartDoc(S.bar);
  const plan = validatePlan(doc, [{ op: 'add_chart', args: { id: 'k', chart: { ...S.kpi, preset: 'minimal', annotations: [{ kind: 'max' }], animation: { story: 'points' } } } },
    { op: 'update_node', args: { id: 'chart', chart: { preset: 'bold', animation: false } } }]);
  assert.ok(plan.ok, JSON.stringify(plan.errors));
  const r = applyPlanTo(doc, plan.ops);
  const k = doc.nodes[r.idMap.k];
  assert.equal(k.chart.preset, 'minimal');
  assert.deepEqual(k.chart.animation, { story: 'points' });
  assert.equal(doc.nodes.chart.chart.preset, 'bold');
  assert.equal(doc.nodes.chart.chart.animation, false);
  assert.equal(doc.nodes.chart.chart.data.series.length, 2, 'data kept');
  const n = normalizeChartSpec({ data: {}, stacked: '100%', preset: 'BOLD', animation: 'fade' });
  assert.deepEqual([n.stacked, n.preset, n.animation], ['percent', 'bold', { entry: 'fade' }]);
});

test('CLI: preset, annotation and motion flags; .html animates, .svg is still', async () => {
  await loadCharts();
  const dir = mkdtempSync(join(tmpdir(), 'plota-chartcli-'));
  try {
    const csv = join(dir, 'r.csv');
    (await import('node:fs')).writeFileSync(csv, 'Region,2025,2026\nEMEA,42,51\nAPAC,31,44\n');
    const html = join(dir, 'r.html');
    const r = await runCli(['chart', csv, '--preset', 'bold', '--target', '60:Plan', '--mark', 'max', '--callout', 'APAC=Fastest', '--story', 'series', '--easing', 'spring', '-o', html]);
    assert.equal(r.code, 0, r.stderr);
    const page = readFileSync(html, 'utf8');
    assert.match(page, /data-story="2"/);
    assert.match(page, /@keyframes/);
    const out = join(dir, 'r.svg');
    assert.equal((await runCli(['chart', csv, '--percent', '--highlight', '2026', '-o', out])).code, 0);
    assert.ok(!/@keyframes/.test(readFileSync(out, 'utf8')));
    assert.equal((await runCli(['chart', csv, '--preset', 'loud'])).code, 2, 'an unknown preset is a usage error');
    assert.equal((await runCli(['chart', csv, '--target', 'lots'])).code, 2);
    const json = join(dir, 'r.json');
    assert.equal((await runCli(['chart', csv, '--still', '-o', json])).code, 0);
    assert.equal(JSON.parse(readFileSync(json, 'utf8')).nodes.chart.chart.animation, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
