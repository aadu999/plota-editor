// sheet.mjs <html-out> <head-dir> <head-label> [<base-dir> <base-label>]
//
// One self-contained HTML page: every diagram with its penalty and its top defects, markers
// on the drawing where they are, and — with a base — before and after side by side, sorted
// worst regression first, with a summary table per class. Also writes, next to the page,
// review.json (scores only, for scripts and CI) and summary.md (the class table, for commits).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { TERMS, PAGE_TERMS, DESIGN_TERMS, DESIGN_PAGE_TERMS, byClass } from './score.mjs';
import { CLASSES } from '../../tests/corpus/archetypes.mjs';

const [outHtml, headDir, headLabel, baseDir, baseLabel] = process.argv.slice(2);
const load = (dir) => (dir ? JSON.parse(readFileSync(`${dir}/report.json`, 'utf8')) : null);
const head = load(headDir), base = load(baseDir);
const hasBase = !!base;
const r2 = (v) => Math.round(v * 100) / 100;

// ── where each top defect is, in drawing coordinates
const tierOf = Object.fromEntries([...TERMS.map((t) => [t.key, t.w >= 5 ? 'a' : t.w >= 2 ? 'b' : 'c']), ...[...PAGE_TERMS, ...DESIGN_TERMS, ...DESIGN_PAGE_TERMS].map((t) => [t.key, 'c'])]);
function spot(it) {
  if (!it) return null;
  const R = (o) => (o && o.w != null ? { x: o.x, y: o.y, w: o.w, h: o.h } : null);
  if (it.p) return { x: it.p.x, y: it.p.y };
  if (it.at) {
    if (it.at.x != null && it.at.y != null) return { x: it.at.x, y: it.at.y };
    if (it.at.y != null && it.at.x0 != null) return { x: it.at.x0, y: it.at.y - 4, w: it.at.x1 - it.at.x0, h: 8 };
    if (it.at.x != null && it.at.y0 != null) return { x: it.at.x - 4, y: it.at.y0, w: 8, h: it.at.y1 - it.at.y0 };
  }
  if (it.x != null && it.y != null) return it.w != null ? R(it) : { x: it.x, y: it.y };
  return R(it.chip) ?? R(it.title) ?? R(it.glyph) ?? null;
}
function markers(row) {
  const out = [];
  // struck-text and which-line kinds always; untidy kinds only when in the top 3
  const parts = (row.score?.parts ?? []).slice(0, 6).filter((p, i) => tierOf[p.key] !== 'c' || i < 3);
  for (const p of parts) {
    const items = p.key === 'crossings' ? row.detect.crossings.at ?? [] : row.detect.defects?.[p.key] ?? [];
    for (const it of items.slice(0, 12)) { const s = spot(it); if (s) out.push({ ...s, t: tierOf[p.key] ?? 'c', k: p.label }); }
  }
  return out;
}

// ── rows, paired by id
const ids = [...new Set([...(head ?? []).map((r) => r.id), ...(base ?? []).map((r) => r.id)])];
const H = Object.fromEntries((head ?? []).map((r) => [r.id, r])), Bm = Object.fromEntries((base ?? []).map((r) => [r.id, r]));
const svgs = {};
// every export repeats the same theme <style>; keep each distinct block once (the page restores it)
const styles = [], styleIx = new Map();
const pack = (svg) => svg.replace(/<style>[\s\S]*?<\/style>/g, (m) => {
  if (!styleIx.has(m)) { styleIx.set(m, styles.length); styles.push(m); }
  return `@@STYLE${styleIx.get(m)}@@`;
});
const side = (r, tag, dir) => {
  if (!r) return null;
  if (r.error || !r.score) return { error: r.error ?? 'not scored' };
  svgs[`${tag}:${r.id}`] = pack(readFileSync(`${dir}/svg/${r.id}.svg`, 'utf8').replace(/^<\?xml[^>]*>/, ''));
  return {
    penalty: r.score.penalty, connector: r.score.connector, page: r.score.page, E: r.score.connectors,
    top: r.score.top.map((p) => ({ key: p.key, text: p.text, pts: p.pts, t: tierOf[p.key] ?? 'c' })),
    marks: markers(r), routed: r.routed, pageSize: r.page, ms: r.ms,
  };
};
const rows = ids.map((id) => {
  const h = H[id], b = Bm[id], any = h ?? b;
  const hs = side(h, 'h', headDir), bs = hasBase ? side(b, 'b', baseDir) : null;
  const delta = hs?.penalty != null && bs?.penalty != null ? r2(hs.penalty - bs.penalty) : null;
  return { id, cls: any.cls, kind: any.kind, note: any.note ?? '', head: hs, base: bs, delta };
});
const sortKey = (r) => (hasBase ? (r.delta ?? (r.head?.penalty ?? 0)) : (r.head?.penalty ?? 0));
rows.sort((a, b) => sortKey(b) - sortKey(a) || (b.head?.penalty ?? 0) - (a.head?.penalty ?? 0) || (a.id < b.id ? -1 : 1));

// ── class table
const EPS = 0.5; // a change under half a point is noise in the reading, not a regression
const scored = (side) => rows.filter((r) => r[side]?.penalty != null).map((r) => ({ id: r.id, cls: r.cls, score: { penalty: r[side].penalty } }));
const ORDER = ['corpus', 'template', ...Object.keys(CLASSES)];
const rank = (c) => (ORDER.includes(c) ? ORDER.indexOf(c) : ORDER.length);
const hC = byClass(scored('head')).sort((a, b) => rank(a.cls) - rank(b.cls)), bC = hasBase ? Object.fromEntries(byClass(scored('base')).map((c) => [c.cls, c])) : {};
const hAll = byClass(scored('head'), () => 'overall')[0], bAll = hasBase ? byClass(scored('base'), () => 'overall')[0] : null;
const classRows = [...hC.map((c) => ({ ...c, base: bC[c.cls] })), { ...hAll, cls: 'overall', base: bAll }].map((c) => {
  const rs = rows.filter((r) => (c.cls === 'overall' || r.cls === c.cls) && r.delta != null);
  return { ...c, better: rs.filter((r) => r.delta < -EPS).length, worse: rs.filter((r) => r.delta > EPS).length, delta: c.base ? r2(c.mean - c.base.mean) : null };
});

// ── side files
const outDir = dirname(outHtml);
writeFileSync(`${outDir}/review.json`, JSON.stringify({ head: headLabel, base: baseLabel ?? null, classes: classRows, rows: rows.map((r) => ({ id: r.id, cls: r.cls, head: r.head?.penalty ?? null, base: r.base?.penalty ?? null, delta: r.delta, top: r.head?.top?.map((p) => p.text) ?? [] })) }, null, 1));
const md = [
  hasBase ? `| class | n | ${baseLabel} mean | ${headLabel} mean | Δ mean | better | worse | worst at ${headLabel} |` : `| class | n | mean | median | worst |`,
  hasBase ? '|---|---:|---:|---:|---:|---:|---:|---|' : '|---|---:|---:|---:|---|',
  ...classRows.map((c) => (hasBase
    ? `| ${c.cls} | ${c.n} | ${c.base?.mean?.toFixed(2) ?? '—'} | ${c.mean.toFixed(2)} | ${c.delta == null ? '—' : (c.delta > 0 ? '+' : '') + c.delta.toFixed(2)} | ${c.better} | ${c.worse} | ${c.worst} (${c.worstPenalty}) |`
    : `| ${c.cls} | ${c.n} | ${c.mean.toFixed(2)} | ${c.median.toFixed(2)} | ${c.worst} (${c.worstPenalty}) |`)),
].join('\n');
writeFileSync(`${outDir}/summary.md`, md + '\n');
console.log(md);

// ── the page
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const json = (o) => JSON.stringify(o).replace(/<\//g, '<\\/').replace(/<!--/g, '<\\u0021--');
const weights = [...TERMS.map((t) => ({ label: t.label, w: t.w, why: t.why, t: tierOf[t.key] })), ...DESIGN_TERMS.map((t) => ({ label: t.label, w: t.w, why: t.why, t: 'c' })), ...[...PAGE_TERMS, ...DESIGN_PAGE_TERMS].map((t) => ({ label: t.label, w: 'page', why: t.why, t: 'c' }))];
const classes = [...new Set(rows.map((r) => r.cls))].sort((a, b) => rank(a) - rank(b));
const title = hasBase ? `Review: ${headLabel} vs ${baseLabel}` : `Review: ${headLabel}`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Plota review sheet</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--muted:#5d6470;--line:#e2e5ea;--a:#d92d20;--b:#e88a00;--c:#7a8494;--good:#12805c;--bad:#c4320a;--chip:#eef1f5}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#121418;--card:#1b1e24;--ink:#e8eaee;--muted:#9aa2ae;--line:#2c313a;--chip:#262a32;--good:#3ccb8f;--bad:#ff7a59}}
:root[data-theme="dark"]{--bg:#121418;--card:#1b1e24;--ink:#e8eaee;--muted:#9aa2ae;--line:#2c313a;--chip:#262a32;--good:#3ccb8f;--bad:#ff7a59}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
header{padding:20px 24px 8px}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:24px 0 8px}.sub{color:var(--muted)}
main{padding:0 24px 40px;max-width:1700px}
table{border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:8px;overflow:hidden;font-variant-numeric:tabular-nums}
th,td{padding:5px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}th{font-weight:600;color:var(--muted);font-size:12px}
td:first-child,th:first-child,.l{text-align:left}tr.overall td{font-weight:650}tr[data-cls]{cursor:pointer}tr[data-cls]:hover td{background:var(--chip)}
.up{color:var(--bad)}.down{color:var(--good)}
.bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:14px 0;position:sticky;top:0;background:var(--bg);padding:8px 0;z-index:5;border-bottom:1px solid var(--line)}
.bar button,.bar select,.bar label{font:inherit;font-size:13px;padding:4px 10px;border-radius:14px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
.bar button.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}.bar .sp{flex:1}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:0 0 14px;padding:12px 14px}
.card h3{margin:0;font-size:15px;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.card h3 .cls{font-size:12px;color:var(--muted);font-weight:500}
.card .note{color:var(--muted);font-size:12px;margin:2px 0 8px}
.pen{font-variant-numeric:tabular-nums;font-weight:650}.delta{font-weight:700}
.sides{display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));gap:12px}
.side h4{margin:0 0 6px;font-size:12px;color:var(--muted);font-weight:600;display:flex;justify-content:space-between}
.pic{border:1px solid var(--line);border-radius:6px;background:#fff;height:440px;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:zoom-in}
.top{margin:8px 0 0;padding:0;list-style:none;font-size:12.5px}.top li{display:flex;gap:6px;padding:2px 0}.top .pts{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--muted)}
.dot{width:8px;height:8px;border-radius:50%;flex:none;margin-top:6px}.t-a{background:var(--a)}.t-b{background:var(--b)}.t-c{background:var(--c)}
.err{color:var(--bad);padding:20px}
#zoom{position:fixed;inset:0;background:rgba(0,0,0,.6);display:none;z-index:20;overflow:auto;padding:24px}#zoom.on{display:block}
#zoom .z{background:#fff;border-radius:8px;display:inline-block;min-width:100%}
details{margin:8px 0}summary{cursor:pointer;color:var(--muted)}
.wt td{white-space:normal}.legend{display:flex;gap:14px;color:var(--muted);font-size:12px;margin-top:4px}.legend span{display:flex;gap:5px;align-items:center}
@media (max-width:900px){.sides{grid-template-columns:1fr}.pic{height:300px}header,main{padding-left:16px;padding-right:16px}table{display:block;overflow-x:auto}}
</style></head><body>
<header><h1>${esc(title)}</h1>
<div class="sub">${rows.length} diagrams (corpus, templates, archetypes). Penalty = points per 10 connectors for connector defects + flat page terms; lower is better. ${hasBase ? `Δ = ${esc(headLabel)} − ${esc(baseLabel)}; positive is worse. Sorted worst regression first.` : 'Sorted worst first.'}</div>
<div class="legend"><span><i class="dot t-a"></i>struck text or shape</span><span><i class="dot t-b"></i>which line goes where</span><span><i class="dot t-c"></i>untidy / page</span></div>
</header>
<main>
<h2>By class</h2>
<table id="classes"><thead><tr>${hasBase ? `<th>class</th><th>n</th><th>${esc(baseLabel)}</th><th>${esc(headLabel)}</th><th>Δ mean</th><th>better</th><th>worse</th><th class="l">worst at ${esc(headLabel)}</th>` : '<th>class</th><th>n</th><th>mean</th><th>median</th><th class="l">worst</th>'}</tr></thead><tbody>
${classRows.map((c) => `<tr${c.cls === 'overall' ? ' class="overall"' : ` data-cls="${esc(c.cls)}"`}>${hasBase
    ? `<td>${esc(c.cls)}</td><td>${c.n}</td><td>${c.base?.mean?.toFixed(2) ?? '—'}</td><td>${c.mean.toFixed(2)}</td><td class="${c.delta > 0 ? 'up' : c.delta < 0 ? 'down' : ''}">${c.delta == null ? '—' : (c.delta > 0 ? '+' : '') + c.delta.toFixed(2)}</td><td class="down">${c.better}</td><td class="up">${c.worse}</td><td class="l">${esc(c.worst)} (${c.worstPenalty})</td>`
    : `<td>${esc(c.cls)}</td><td>${c.n}</td><td>${c.mean.toFixed(2)}</td><td>${c.median.toFixed(2)}</td><td class="l">${esc(c.worst)} (${c.worstPenalty})</td>`}</tr>`).join('\n')}
</tbody></table>
<details><summary>Weights and why</summary><table class="wt"><thead><tr><th class="l">defect</th><th>points</th><th class="l">why</th></tr></thead><tbody>
${weights.map((w) => `<tr><td class="l"><i class="dot t-${w.t}" style="display:inline-block;margin-right:6px"></i>${esc(w.label)}</td><td>${w.w}</td><td class="l">${esc(w.why)}</td></tr>`).join('')}
</tbody></table></details>
<div class="bar" id="bar">
<button data-f="*" class="on">all</button>${classes.map((c) => `<button data-f="${esc(c)}">${esc(c)}</button>`).join('')}
<span class="sp"></span>
${hasBase ? '<label><input type="checkbox" id="onlyChanged"> changed only</label>' : ''}
<label><input type="checkbox" id="marks" checked> markers</label>
<select id="sort">${hasBase ? '<option value="delta">worst regression</option><option value="gain">best improvement</option>' : ''}<option value="head">worst ${esc(headLabel)}</option><option value="id">name</option></select>
</div>
<div id="cards"></div>
</main>
<div id="zoom"><div class="z"></div></div>
<script type="application/json" id="rows">${json(rows)}</script>
<script type="application/json" id="svgs">${json(svgs)}</script>
<script type="application/json" id="styles">${json(styles)}</script>
<script>
const ROWS = JSON.parse(document.getElementById('rows').textContent);
const SVGS = JSON.parse(document.getElementById('svgs').textContent);
const STYLES = JSON.parse(document.getElementById('styles').textContent);
const svgOf = (key) => SVGS[key].replace(/@@STYLE(\\d+)@@/g, (_, i) => STYLES[+i]);
const HAS_BASE = ${hasBase}, HL = ${json(headLabel)}, BL = ${json(baseLabel ?? '')};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (d) => d == null ? '' : (d > 0 ? '+' : '') + d.toFixed(2);
let filter = '*', sort = HAS_BASE ? 'delta' : 'head', onlyChanged = false, showMarks = true;
const NS = 'http://www.w3.org/2000/svg';
function draw(host, key, marks, big) {
  const r = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  r.innerHTML = '<style>:host{display:block;width:100%;height:100%}svg{display:block;width:100%;height:100%}' + (big ? 'svg{height:auto}' : '') + '.mk{fill:none;stroke-width:3;vector-effect:non-scaling-stroke}.mk-a{stroke:#d92d20}.mk-b{stroke:#e88a00}.mk-c{stroke:#8a94a6;stroke-dasharray:4 3}</style>' + svgOf(key);
  const svg = r.querySelector('svg'); if (!svg) return;
  if (!big) { svg.removeAttribute('width'); svg.removeAttribute('height'); svg.setAttribute('preserveAspectRatio', 'xMidYMid meet'); }
  else { const vb = svg.viewBox.baseVal; svg.style.width = Math.max(vb.width, 400) + 'px'; }
  if (!showMarks || !marks?.length) return;
  const vb = svg.viewBox.baseVal; const rad = Math.max(10, Math.max(vb.width, vb.height) / 70);
  const g = document.createElementNS(NS, 'g');
  for (const m of marks) {
    let e;
    if (m.w != null) { e = document.createElementNS(NS, 'rect'); const p = rad / 3; e.setAttribute('x', m.x - p); e.setAttribute('y', m.y - p); e.setAttribute('width', Math.max(0, m.w) + 2 * p); e.setAttribute('height', Math.max(0, m.h) + 2 * p); e.setAttribute('rx', p); }
    else { e = document.createElementNS(NS, 'circle'); e.setAttribute('cx', m.x); e.setAttribute('cy', m.y); e.setAttribute('r', rad); }
    e.setAttribute('class', 'mk mk-' + m.t);
    const t = document.createElementNS(NS, 'title'); t.textContent = m.k; e.appendChild(t);
    g.appendChild(e);
  }
  svg.appendChild(g);
}
const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { const h = e.target; io.unobserve(h); draw(h, h.dataset.key, ROWS[h.dataset.i][h.dataset.side].marks); } }, { rootMargin: '600px' });
function sideHtml(r, i, which, label) {
  const s = r[which];
  if (!s) return '<div class="side"><h4><span>' + esc(label) + '</span></h4><div class="pic err">not in this revision</div></div>';
  if (s.error) return '<div class="side"><h4><span>' + esc(label) + '</span></h4><div class="pic err">' + esc(s.error) + '</div></div>';
  return '<div class="side"><h4><span>' + esc(label) + ' · ' + s.E + ' connectors · ' + Math.round(s.pageSize.w) + '×' + Math.round(s.pageSize.h) + '</span><span class="pen">' + s.penalty.toFixed(2) + '</span></h4>'
    + '<div class="pic" data-key="' + (which === 'head' ? 'h:' : 'b:') + esc(r.id) + '" data-i="' + i + '" data-side="' + which + '"></div>'
    + '<ul class="top">' + s.top.map((p) => '<li><i class="dot t-' + p.t + '"></i><span>' + esc(p.text) + '</span><span class="pts">' + p.pts.toFixed(2) + '</span></li>').join('') + '</ul></div>';
}
function render() {
  const order = ROWS.map((r, i) => i).filter((i) => (filter === '*' || ROWS[i].cls === filter) && (!onlyChanged || Math.abs(ROWS[i].delta ?? 99) > ${EPS}));
  const hp = (r) => r.head?.penalty ?? -1;
  if (sort === 'delta') order.sort((a, b) => (ROWS[b].delta ?? hp(ROWS[b])) - (ROWS[a].delta ?? hp(ROWS[a])) || hp(ROWS[b]) - hp(ROWS[a]));
  else if (sort === 'gain') order.sort((a, b) => (ROWS[a].delta ?? 0) - (ROWS[b].delta ?? 0));
  else if (sort === 'head') order.sort((a, b) => hp(ROWS[b]) - hp(ROWS[a]));
  else order.sort((a, b) => (ROWS[a].id < ROWS[b].id ? -1 : 1));
  const el = document.getElementById('cards');
  el.innerHTML = order.map((i) => { const r = ROWS[i]; const d = r.delta;
    const score = HAS_BASE
      ? '<span class="pen">' + (r.base?.penalty?.toFixed(2) ?? '—') + ' → ' + (r.head?.penalty?.toFixed(2) ?? '—') + '</span>' + (d != null ? ' <span class="delta ' + (d > ${EPS} ? 'up' : d < -${EPS} ? 'down' : '') + '">' + fmt(d) + '</span>' : '')
      : '<span class="pen">' + (r.head?.penalty?.toFixed(2) ?? '—') + '</span>';
    return '<section class="card" id="' + esc(r.id) + '"><h3>' + esc(r.id) + ' <span class="cls">' + esc(r.cls) + '</span> ' + score + '</h3><div class="note">' + esc(r.note) + '</div>'
      + '<div class="sides" style="--cols:' + (HAS_BASE ? 2 : 1) + '">' + (HAS_BASE ? sideHtml(r, i, 'base', BL) : '') + sideHtml(r, i, 'head', HL) + '</div></section>'; }).join('');
  for (const p of el.querySelectorAll('.pic[data-key]')) io.observe(p);
}
document.getElementById('bar').addEventListener('click', (e) => { const b = e.target.closest('button[data-f]'); if (!b) return; filter = b.dataset.f; for (const x of document.querySelectorAll('.bar button')) x.classList.toggle('on', x === b); render(); });
for (const tr of document.querySelectorAll('tr[data-cls]')) tr.addEventListener('click', () => document.querySelector('.bar button[data-f="' + tr.dataset.cls + '"]')?.click());
document.getElementById('sort').addEventListener('change', (e) => { sort = e.target.value; render(); });
document.getElementById('marks').addEventListener('change', (e) => { showMarks = e.target.checked; render(); });
document.getElementById('onlyChanged')?.addEventListener('change', (e) => { onlyChanged = e.target.checked; render(); });
document.getElementById('cards').addEventListener('click', (e) => { const p = e.target.closest('.pic[data-key]'); if (!p) return; const z = document.getElementById('zoom'); const host = document.createElement('div'); z.firstElementChild.replaceChildren(host); draw(host, p.dataset.key, ROWS[p.dataset.i][p.dataset.side].marks, true); z.classList.add('on'); });
document.getElementById('zoom').addEventListener('click', (e) => { if (e.target.id === 'zoom') e.currentTarget.classList.remove('on'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('zoom').classList.remove('on'); });
render();
</script></body></html>`;
writeFileSync(outHtml, html);
console.log(`${outHtml}: ${(html.length / 1e6).toFixed(1)} MB, ${rows.length} diagrams`);
