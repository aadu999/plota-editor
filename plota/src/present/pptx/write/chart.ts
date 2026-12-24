/**
 * A Plota chart (`ChartSpec`) → a native PowerPoint chart part (`c:chartSpace`)
 * with its data in an embedded workbook, so the chart stays a chart: it can be
 * restyled, retyped and its numbers edited in PowerPoint, Keynote, Google
 * Slides and LibreOffice.
 *
 * Mapped: bar / column (clustered, stacked, horizontal, highlighted
 * categories), line, area, combo (bars + lines, second axis), pie, donut,
 * scatter, radar and waterfall (a stacked column with an invisible base).
 * Heatmap, treemap, sankey, sunburst, candlestick, gauge and funnel have no
 * PowerPoint chart that keeps their meaning: `chartXml` returns undefined and
 * the caller places a picture of the chart instead.
 */
import type { ChartSeries, ChartSpec, ChartType } from '../../../chart/types.ts';
import { chartTable, chartPoints, toNum } from '../../../chart/data.ts';
import { chartTypeOf } from '../../../chart/format.ts';
import { chartEnv, chartPalette } from '../../../chart/compile.ts';
import type { Theme } from '../../../engine/types';
import { type Cell, cellRef, workbook } from './xlsx.ts';
import { esc, NS, parseColor, XML_HEAD } from './xml.ts';
import { firstFamily } from './text.ts';

export const NATIVE_CHARTS: ReadonlySet<ChartType> = new Set(['bar', 'line', 'area', 'combo', 'pie', 'donut', 'scatter', 'radar', 'waterfall']);

export interface ChartPart { xml: string; xlsx: Uint8Array }

const hexOf = (c: string | undefined, d: string): string => parseColor(c)?.hex ?? d;
const solid = (hex: string): string => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;

function numFmt(unit: string | undefined): string {
  if (!unit) return 'General';
  if (/^[$€£¥₹]$/.test(unit)) return `"${unit}"#,##0.##`;
  return `#,##0.##"${unit.replace(/"/g, '')}"`;
}

function txPr(sizePt: number, hex: string, font: string | undefined, bold = false): string {
  const f = font ? `<a:latin typeface="${esc(font)}"/><a:cs typeface="${esc(font)}"/>` : '';
  return `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${Math.round(sizePt * 100)}" b="${bold ? 1 : 0}">${solid(hex)}${f}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
}

function strCache(f: string, vals: string[]): string {
  return `<c:strRef><c:f>${esc(f)}</c:f><c:strCache><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`;
}

function numCache(f: string, vals: (number | null)[], fmt: string): string {
  return `<c:numRef><c:f>${esc(f)}</c:f><c:numCache><c:formatCode>${esc(fmt)}</c:formatCode><c:ptCount val="${vals.length}"/>${vals.map((v, i) => (v === null || !Number.isFinite(v) ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join('')}</c:numCache></c:numRef>`;
}

interface Look { ink: string; mute: string; grid: string; font?: string; size: number; palette: string[]; fmt: string }

function dLbls(l: Look, show: boolean, pos?: string, extra = ''): string {
  if (!show) return '<c:dLbls><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>';
  return `<c:dLbls><c:numFmt formatCode="${esc(l.fmt)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(l.size, l.mute, l.font, true)}${pos ? `<c:dLblPos val="${pos}"/>` : ''}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>${extra}</c:dLbls>`;
}

function axes(l: Look, o: { catId: number; valId: number; horizontal?: boolean; valPos?: 'l' | 'r'; second?: boolean; scatter?: boolean; deleteCat?: boolean }): string {
  const lines = `<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>`;
  const grid = `<c:majorGridlines><c:spPr><a:ln w="6350">${solid(l.grid)}</a:ln></c:spPr></c:majorGridlines>`;
  const catPos = o.horizontal ? 'l' : 'b';
  const valPos = o.valPos ?? (o.horizontal ? 'b' : 'l');
  const cat = o.scatter
    ? `<c:valAx><c:axId val="${o.catId}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${grid}<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${lines}${txPr(l.size, l.mute, l.font)}<c:crossAx val="${o.valId}"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>`
    : `<c:catAx><c:axId val="${o.catId}"/><c:scaling><c:orientation val="${o.horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="${o.deleteCat ? 1 : 0}"/><c:axPos val="${catPos}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="${o.second ? 'none' : 'nextTo'}"/><c:spPr><a:ln w="6350">${o.second ? '<a:noFill/>' : solid(l.grid)}</a:ln></c:spPr>${txPr(l.size, l.mute, l.font)}<c:crossAx val="${o.valId}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
  const val = `<c:valAx><c:axId val="${o.valId}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${valPos}"/>${o.second ? '' : grid}<c:numFmt formatCode="${esc(l.fmt)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${lines}${txPr(l.size, l.mute, l.font)}<c:crossAx val="${o.catId}"/><c:crosses val="${o.second || o.horizontal ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
  return cat + val;
}

/** The workbook table: header row, then one row per category. */
function table(cats: string[], series: ChartSeries[], catName = ''): Cell[][] {
  return [[catName, ...series.map((s, i) => s.name ?? `Series ${i + 1}`)], ...cats.map((c, r) => [c, ...series.map((s) => s.values[r] ?? null)])];
}

function ser(i: number, s: ChartSeries, cats: string[], l: Look, inner: { spPr: string; before?: string; after?: string; dlbls?: string; noCat?: boolean }): string {
  const n = cats.length;
  const name = s.name ?? `Series ${i + 1}`;
  return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx>${strCache(`Sheet1!${cellRef(i + 1, 0)}`, [name])}</c:tx>${inner.spPr}${inner.before ?? ''}${inner.dlbls ?? ''}`
    + `${inner.noCat ? '' : `<c:cat>${strCache(`Sheet1!${cellRef(0, 1)}:${cellRef(0, n)}`, cats)}</c:cat>`}`
    + `<c:val>${numCache(`Sheet1!${cellRef(i + 1, 1)}:${cellRef(i + 1, n)}`, cats.map((_, j) => s.values[j] ?? null), l.fmt)}</c:val>${inner.after ?? ''}</c:ser>`;
}

const fillSp = (hex: string): string => `<c:spPr>${solid(hex)}<a:ln><a:noFill/></a:ln></c:spPr>`;
const lineSp = (hex: string, wPt = 2.25): string => `<c:spPr><a:ln w="${Math.round(wPt * 12700)}" cap="rnd">${solid(hex)}<a:round/></a:ln></c:spPr>`;
const marker = (hex: string, show: boolean, bg: string): string => (show
  ? `<c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${solid(hex)}<a:ln w="19050">${solid(bg)}</a:ln></c:spPr></c:marker>`
  : '<c:marker><c:symbol val="none"/></c:marker>');

/**
 * The chart part for a spec, or undefined when the type has no faithful
 * PowerPoint chart. `w`/`h` are the frame size in px (label sizes follow
 * Plota's own scaling); `ptPerPx` turns px into points.
 */
export async function chartXml(spec: ChartSpec, theme: Theme | undefined, w: number, h: number, ptPerPx: number, compress = true): Promise<ChartPart | undefined> {
  const type = chartTypeOf(spec);
  if (!NATIVE_CHARTS.has(type)) return undefined;
  if (spec.option && Object.keys(spec.option).some((k) => k === 'series')) return undefined;
  const env = chartEnv(theme, w, h);
  const bg = hexOf(spec.colors?.background, parseColor(env.bg)?.hex ?? 'FFFFFF');
  const palette = chartPalette(spec, { ...env, bg: `#${bg}` }).map((c) => hexOf(c, '2563EB'));
  const s = Math.max(0.9, Math.min(1.5, Math.min(w / 520, h / 320))) * (spec.fontScale ?? 1);
  const l: Look = {
    ink: hexOf(spec.colors?.text, hexOf(env.ink, '0B1F3A')), mute: hexOf(spec.colors?.axis, hexOf(env.mute, '5B6B80')),
    grid: hexOf(spec.colors?.grid, hexOf(env.grid, 'E2E8F0')), font: firstFamily(spec.font ?? env.font),
    size: Math.max(6, 11 * s * ptPerPx), palette, fmt: numFmt(spec.unit),
  };
  const color = (i: number, own?: string): string => hexOf(own, palette[i % palette.length] ?? '2563EB');
  const t = chartTable(spec.data);
  let plot = '';
  let rows: Cell[][] = [];
  let legendDefault = false;
  const nSeries = t.series.length;

  if (type === 'pie' || type === 'donut') {
    const s0 = t.series[0] ?? { values: [] };
    const cats = t.cats.slice(0, s0.values.length || t.cats.length);
    rows = table(cats, [s0], t.catName);
    const pts = cats.map((_, j) => `<c:dPt><c:idx val="${j}"/><c:bubble3D val="0"/><c:spPr>${solid(color(j))}<a:ln w="19050">${solid(bg)}</a:ln></c:spPr></c:dPt>`).join('');
    const showLbl = spec.labels !== false;
    const lbl = showLbl
      ? `<c:dLbls><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(l.size, l.ink, l.font, true)}<c:dLblPos val="${type === 'pie' ? 'bestFit' : 'outEnd'}"/><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="1"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/><c:separator>\n</c:separator><c:showLeaderLines val="1"/></c:dLbls>`
      : dLbls(l, false);
    // a doughnut's labels cannot sit outside; inside is the only position
    const lbl2 = type === 'donut' ? lbl.replace(/<c:dLblPos val="outEnd"\/>/, '') : lbl;
    const one = ser(0, s0, cats, l, { spPr: '', before: pts, dlbls: lbl2 });
    plot = type === 'pie'
      ? `<c:pieChart><c:varyColors val="1"/>${one}<c:firstSliceAng val="0"/></c:pieChart>`
      : `<c:doughnutChart><c:varyColors val="1"/>${one}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`;
    legendDefault = spec.labels === false;
  } else if (type === 'scatter') {
    const pts = chartPoints(spec.data);
    const groups = new Map<string, { x: number; y: number }[]>();
    for (const p of pts) {
      const g = p.group ?? '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push({ x: p.x, y: p.y });
    }
    const list = [...groups.entries()];
    rows = [['x', ...list.map(([g], i) => g || `Series ${i + 1}`)]];
    let r = 1;
    const sers = list.map(([g, ps], i) => {
      const r0 = r;
      for (const p of ps) { const row: Cell[] = [p.x]; row[i + 1] = p.y; rows.push(row); r++; }
      const xs = ps.map((p) => p.x); const ys = ps.map((p) => p.y);
      const name = g || `Series ${i + 1}`;
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx>${strCache(`Sheet1!${cellRef(i + 1, 0)}`, [name])}</c:tx><c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr>${marker(color(i), true, bg)}${dLbls(l, false)}`
        + `<c:xVal>${numCache(`Sheet1!${cellRef(0, r0)}:${cellRef(0, r - 1)}`, xs, 'General')}</c:xVal><c:yVal>${numCache(`Sheet1!${cellRef(i + 1, r0)}:${cellRef(i + 1, r - 1)}`, ys, l.fmt)}</c:yVal><c:smooth val="0"/></c:ser>`;
    }).join('');
    plot = `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${sers}<c:axId val="1001"/><c:axId val="1002"/></c:scatterChart>${axes(l, { catId: 1001, valId: 1002, scatter: true })}`;
    legendDefault = list.length > 1;
  } else if (type === 'radar') {
    rows = table(t.cats, t.series, t.catName);
    const sers = t.series.map((x, i) => ser(i, x, t.cats, l, { spPr: lineSp(color(i, x.color)), before: marker(color(i, x.color), true, bg), dlbls: dLbls(l, false) })).join('');
    plot = `<c:radarChart><c:radarStyle val="marker"/><c:varyColors val="0"/>${sers}<c:axId val="1001"/><c:axId val="1002"/></c:radarChart>${axes(l, { catId: 1001, valId: 1002 })}`;
    legendDefault = nSeries > 1;
  } else if (type === 'waterfall') {
    // a column per step on an invisible base: the running total before it
    const s0 = t.series[0] ?? { values: [] };
    const base: (number | null)[] = []; const up: (number | null)[] = []; const down: (number | null)[] = [];
    let cum = 0;
    s0.values.forEach((v) => {
      const x = v ?? 0;
      const lo = x >= 0 ? cum : cum + x;
      base.push(lo); up.push(x >= 0 ? x : null); down.push(x < 0 ? -x : null);
      cum += x;
    });
    const series: ChartSeries[] = [{ name: 'Base', values: base }, { name: 'Increase', values: up }, { name: 'Decrease', values: down }];
    rows = table(t.cats, series, t.catName);
    const red = hexOf(spec.colors?.neutral, 'E11D48');
    const sers = series.map((x, i) => ser(i, x, t.cats, l, {
      spPr: i === 0 ? '<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>' : fillSp(i === 1 ? color(0) : red),
      before: '<c:invertIfNegative val="0"/>', dlbls: dLbls(l, i > 0 && spec.labels !== false, 'inEnd'),
    })).join('');
    plot = `<c:barChart><c:barDir val="col"/><c:grouping val="stacked"/><c:varyColors val="0"/>${sers}<c:gapWidth val="60"/><c:overlap val="100"/><c:axId val="1001"/><c:axId val="1002"/></c:barChart>${axes(l, { catId: 1001, valId: 1002 })}`;
  } else {
    // bar / line / area / combo
    const mode = type as 'bar' | 'line' | 'area' | 'combo';
    rows = table(t.cats, t.series, t.catName);
    const horizontal = spec.horizontal === true && (mode === 'bar' || mode === 'combo');
    const stacked = spec.stacked === true;
    const many = nSeries * t.cats.length;
    const showLabels = spec.labels ?? (mode === 'bar' ? !stacked && many <= 24 : nSeries === 1 && t.cats.length <= 12);
    const maxOf = (x: ChartSeries): number => Math.max(0, ...x.values.map((v) => Math.abs(v ?? 0)));
    const autoRight = mode === 'combo' && nSeries >= 2 && !t.series.some((x) => x.axis)
      && (() => { const a = maxOf(t.series[0]); const b = maxOf(t.series[nSeries - 1]); return a > 0 && b > 0 && (a / b > 6 || b / a > 6); })();
    const right = t.series.map((x, i) => x.axis === 'right' || (autoRight && i === nSeries - 1));
    const dual = right.some(Boolean);
    const kindOf = (x: ChartSeries, i: number): 'bar' | 'line' | 'area' => (mode === 'combo' ? (x.type ?? (i === 0 || (!dual && i < nSeries - 1) ? 'bar' : 'line')) : mode);
    const hl = new Set(spec.data.highlight ?? []);
    const neutral = hexOf(spec.colors?.neutral, 'A3AEBD');
    const groups: Record<string, { i: number; x: ChartSeries }[]> = { bar: [], line: [], area: [], line2: [], bar2: [] };
    t.series.forEach((x, i) => {
      const k = kindOf(x, i);
      const key = k === 'area' ? 'area' : right[i] ? `${k}2` : k;
      groups[key].push({ i, x });
    });
    const pts = t.cats.length;
    const barSer = (g: { i: number; x: ChartSeries }[]): string => g.map(({ i, x }) => {
      const dp = hl.size && nSeries === 1
        ? t.cats.map((c, j) => `<c:dPt><c:idx val="${j}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/>${fillSp(hl.has(c) ? color(i, x.color) : neutral)}</c:dPt>`).join('') : '';
      return ser(i, x, t.cats, l, { spPr: fillSp(color(i, x.color)), before: `<c:invertIfNegative val="0"/>${dp}`, dlbls: dLbls(l, !!showLabels, horizontal || !stacked ? 'outEnd' : 'ctr') });
    }).join('');
    const lineSer = (g: { i: number; x: ChartSeries }[]): string => g.map(({ i, x }) => ser(i, x, t.cats, l, {
      spPr: lineSp(color(i, x.color), Math.max(1.5, 2.6 * s * 0.75)), before: marker(color(i, x.color), pts <= 16, bg),
      dlbls: dLbls(l, !!showLabels && mode !== 'combo', 't'), after: `<c:smooth val="${spec.smooth === false ? 0 : 1}"/>`,
    })).join('');
    const areaSer = (g: { i: number; x: ChartSeries }[]): string => g.map(({ i, x }) => ser(i, x, t.cats, l, {
      spPr: `<c:spPr><a:solidFill><a:srgbClr val="${color(i, x.color)}"><a:alpha val="30000"/></a:srgbClr></a:solidFill><a:ln w="${Math.round(2 * 12700)}">${solid(color(i, x.color))}</a:ln></c:spPr>`,
      dlbls: dLbls(l, false),
    })).join('');
    const grouping = stacked ? 'stacked' : 'standard';
    let body = '';
    if (groups.bar.length) body += `<c:barChart><c:barDir val="${horizontal ? 'bar' : 'col'}"/><c:grouping val="${stacked ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>${barSer(groups.bar)}<c:gapWidth val="${nSeries > 1 ? 40 : 60}"/>${stacked ? '<c:overlap val="100"/>' : '<c:overlap val="-12"/>'}<c:axId val="1001"/><c:axId val="1002"/></c:barChart>`;
    if (groups.area.length) body += `<c:areaChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${areaSer(groups.area)}<c:axId val="1001"/><c:axId val="1002"/></c:areaChart>`;
    if (groups.line.length) body += `<c:lineChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${lineSer(groups.line)}<c:marker val="1"/><c:axId val="1001"/><c:axId val="1002"/></c:lineChart>`;
    if (groups.bar2.length || groups.line2.length) {
      if (groups.bar2.length) body += `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${barSer(groups.bar2)}<c:gapWidth val="60"/><c:axId val="1003"/><c:axId val="1004"/></c:barChart>`;
      if (groups.line2.length) body += `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${lineSer(groups.line2)}<c:marker val="1"/><c:axId val="1003"/><c:axId val="1004"/></c:lineChart>`;
    }
    plot = body + axes(l, { catId: 1001, valId: 1002, horizontal })
      + (groups.bar2.length || groups.line2.length ? axes(l, { catId: 1003, valId: 1004, valPos: 'r', second: true, deleteCat: true }) : '');
    legendDefault = nSeries > 1;
  }

  const title = spec.title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${Math.round(15.5 * s * ptPerPx * 100)}" b="1">${solid(l.ink)}${l.font ? `<a:latin typeface="${esc(l.font)}"/>` : ''}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="${Math.round(15.5 * s * ptPerPx * 100)}" b="1">${solid(l.ink)}${l.font ? `<a:latin typeface="${esc(l.font)}"/>` : ''}</a:rPr><a:t>${esc(spec.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    : '<c:autoTitleDeleted val="1"/>';
  const want = spec.legend === false ? false : typeof spec.legend === 'string' ? spec.legend : spec.legend === true || legendDefault ? ((type === 'pie' || type === 'donut' || type === 'radar') && w > h * 1.5 ? 'right' : 'top') : false;
  const legend = want
    ? `<c:legend><c:legendPos val="${want === 'right' ? 'r' : want === 'bottom' ? 'b' : 't'}"/><c:overlay val="0"/>${txPr(11.5 * s * ptPerPx, l.mute, l.font)}</c:legend>` : '';
  const xml = `${XML_HEAD}<c:chartSpace xmlns:c="${NS.c}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"><c:date1904 val="0"/><c:lang val="en-US"/><c:roundedCorners val="0"/>`
    + `<c:chart>${title}<c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>`
    + `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(l.size, l.mute, l.font)}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
  void toNum;
  return { xml, xlsx: await workbook(rows, { compress }) };
}
