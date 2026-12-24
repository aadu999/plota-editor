// Deck design: slides fill their content area (optical fill), text stays at stage sizes, and the
// polish defects stay fixed — icon contrast, the closing CTA, wide tables, long bar labels, the
// 8-point section, table status, neutral comparisons and template corner graphics.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildDeck } from '../src/present/deck.ts';
import { THEMES, THEME_IDS } from '../src/present/themes.ts';
import { contrast } from '../src/present/lint.ts';
import { lineWidth } from '../src/present/measure.ts';
import { PAGE_BORDER as M } from '../src/present/workarounds.ts';
import { compileChart, chartEnv } from '../src/chart/compile.ts';
import { THEME } from '../src/engine/theme.ts';
import { SYNTH } from './fixtures/pptxSynth.mjs';
import { convertPptx } from '../src/present/pptx/convert.ts';

const SHOWCASE = JSON.parse(readFileSync(new URL('../src/present/showcase.json', import.meta.url), 'utf8'));
const DARK = new Set(['cover', 'section', 'quote', 'closing']);

/** Short content per layout: the inputs that used to leave white bands. */
const SHORT = [
  { layout: 'kpis', title: 'Two numbers', items: [{ value: '4x', label: 'Deploys per week' }, { value: '-60%', label: 'Incidents' }] },
  { layout: 'kpis', title: 'Three tiles', items: [{ value: '$48M', label: 'Revenue', note: '+6% vs plan' }, { value: '41%', label: 'Margin', note: '-2 pts' }, { value: '1,340', label: 'Merchants' }] },
  { layout: 'cards', title: 'Two cards', items: [{ title: 'Mandates', body: 'E-invoices become law.', icon: 'gavel' }, { title: 'Cheap AI', body: 'Two cents an invoice.', icon: 'robot' }] },
  { layout: 'cards', title: 'Three cards', items: [{ title: 'Mandates', body: 'Law in 2026.' }, { title: 'Cheap AI', body: 'Under 2 cents.' }, { title: 'Freeze', body: 'No new staff.' }] },
  { layout: 'process', title: 'Four steps', steps: [{ title: 'Capture' }, { title: 'Match' }, { title: 'Approve' }, { title: 'Post' }] },
  { layout: 'steps', title: 'Three steps', steps: [{ title: 'Plan the slices' }, { title: 'Refactor first' }, { title: 'Hide new code' }] },
  { layout: 'timeline', title: 'Three gates', events: [{ date: '14 Aug', title: 'DR test' }, { date: '28 Aug', title: 'Dry run' }, { date: '30 Nov', title: 'Cut-over' }] },
  { layout: 'code', title: 'Two lines', code: 'plota deck talk.json -o talk.html\nplota deck talk.json -o talk.pptx' },
  { layout: 'sequence', title: 'Three messages', participants: [{ name: 'Client' }, { name: 'API' }, { name: 'DB' }], messages: [{ from: 'Client', to: 'API', label: 'POST /orders' }, { from: 'API', to: 'DB', label: 'INSERT' }, { from: 'API', to: 'Client', label: '201', reply: true }] },
  { layout: 'team', title: 'Two people', people: [{ name: 'Ada Lovelace', role: 'Lead' }, { name: 'Alan Turing', role: 'Engine' }] },
  { layout: 'closing', title: 'Thank you', cta: 'Approve the pilot today', items: [{ title: 'Pilot', body: 'Six weeks' }, { title: 'Budget', body: '$40k' }] },
  { layout: 'comparison', title: 'Build or buy', left: { label: 'A', title: 'Build', items: ['Full control', 'Six months'] }, right: { label: 'B', title: 'Buy', items: ['Live in a week', 'Licence fee'] } },
  { layout: 'bullets', title: 'Three points', points: ['One idea per slide', 'Titles state the conclusion', 'Numbers carry a unit'] },
  { layout: 'metric', title: 'One number', value: '92%', label: 'First-build pass rate' },
  { layout: 'agenda', items: ['Results', 'Risks', 'Decisions'] },
];

/**
 * How much of the content area the slide's content covers: the share of the area's height that some
 * box spans, times the share of its width. A white band across the slide lowers the first; a
 * narrow column the second.
 */
function fill(doc, layout, takeaway) {
  const [ax0, ax1, ay0, ay1] = DARK.has(layout) ? [80, 1200, 110, 640] : [64, 1216, 160, takeaway ? 596 : 650];
  const iv = [];
  const ih = [];
  for (const id of doc.order) {
    const n = doc.nodes[id];
    if (!n || n.meta?.role === 'slide-frame' || n.kind === 'junction' || n.kind === 'lifeline') continue;
    const x = n.x - M; const y = n.y - M;
    if (y < ay0 - 4 || y + n.h > ay1 + 50 || x + n.w < ax0 || x > ax1) continue;
    if (n.w > 1100 && n.h < 60 && y > 590) continue;
    iv.push([Math.max(ay0, y), Math.min(ay1, y + n.h)]);
    ih.push([Math.max(ax0, x), Math.min(ax1, x + n.w)]);
  }
  const cover = (list, a, b) => {
    let tot = 0; let cur = null;
    for (const [p, q] of list.filter(([p, q]) => q > p).sort((u, v) => u[0] - v[0])) {
      if (!cur || p > cur[1]) { if (cur) tot += cur[1] - cur[0]; cur = [p, q]; } else cur[1] = Math.max(cur[1], q);
    }
    if (cur) tot += cur[1] - cur[0];
    return tot / (b - a);
  };
  return cover(iv, ay0, ay1) * cover(ih, ax0, ax1);
}

const texts = (doc) => doc.order.map((id) => doc.nodes[id]).filter((n) => n?.text && n.style?.fontSize && !n.id.startsWith('d_'));

test('optical fill: every layout of the showcase covers most of its content area', () => {
  const res = buildDeck(SHOWCASE, { theme: 'aero' });
  const low = [];
  res.file.pages.forEach((p, i) => {
    const s = SHOWCASE.slides[i];
    const f = fill(p.doc, s.layout, s.takeaway);
    // statement, section, quote and closing are deliberately airy; everything else fills
    const want = ['statement', 'quote', 'section', 'closing', 'cover', 'agenda', 'team'].includes(s.layout) ? 0.28 : 0.5;
    if (f < want) low.push(`${s.layout} ${f.toFixed(2)} < ${want}`);
  });
  assert.deepEqual(low, []);
});

test('optical fill: short content grows and centres instead of leaving white bands', () => {
  const res = buildDeck({ slides: SHORT }, { theme: 'aero' });
  assert.deepEqual(res.issues, []);
  const want = { kpis: 0.4, cards: 0.35, process: 0.4, steps: 0.6, timeline: 0.45, code: 0.3, sequence: 0.3, team: 0.45, closing: 0.35, comparison: 0.55, bullets: 0.2, metric: 0.35, agenda: 0.55 };
  const low = [];
  res.file.pages.forEach((p, i) => {
    const s = SHORT[i];
    const f = fill(p.doc, s.layout, s.takeaway);
    if (f < want[s.layout]) low.push(`${i + 1} ${s.layout} ${f.toFixed(2)} < ${want[s.layout]}`);
  });
  assert.deepEqual(low, []);
  // and the type grows with the room: a three-card title and a two-tile KPI value set large
  const size = (pg, t) => texts(res.file.pages[pg].doc).find((n) => n.text === t)?.style.fontSize;
  assert.ok(size(3, 'Mandates') >= 22, `card title ${size(3, 'Mandates')}`);
  assert.ok(size(0, '4x') >= 80, `KPI value ${size(0, '4x')}`);
  assert.ok(size(5, 'Plan the slices') >= 22, `step title ${size(5, 'Plan the slices')}`);
});

test('stage legibility: no text under 12 px; prose at 16 px and up, dense text at 14 px and up', () => {
  for (const theme of THEME_IDS) {
    for (const deck of [SHOWCASE, { slides: SHORT }]) {
      const res = buildDeck(deck, { theme });
      res.file.pages.forEach((p, i) => {
        const s = deck.slides[i];
        for (const n of texts(p.doc)) {
          const where = `${theme} ${s.layout}: ${n.style.fontSize} px "${n.text.slice(0, 30)}"`;
          assert.ok(n.style.fontSize >= 12, where);
          const footer = n.y - M > 636; // the footer line, a closing byline
          if (!footer && n.text.length > 40) assert.ok(n.style.fontSize >= 14, where);
          if (['cards', 'bullets', 'statement', 'steps', 'comparison', 'tradeoff', 'team', 'closing', 'quote', 'metric'].includes(s.layout)
            && !footer && n.text.length > 40 && n.style.fontWeight < 700) assert.ok(n.style.fontSize >= 16, where);
        }
      });
    }
  }
});

test('legibility: content that does not fit at the floor is an OVERFLOW, not a silent shrink', () => {
  const long = 'A sentence long enough to wrap several times on a narrow card, repeated. '.repeat(6);
  const res = buildDeck([{ layout: 'cards', title: 'x', items: Array.from({ length: 8 }, (_, i) => ({ title: `Card ${i}`, body: long })) }]);
  assert.ok(res.issues.some((i) => i.code === 'OVERFLOW'));
  const body = texts(res.file.pages[0].doc).filter((n) => n.text.startsWith('A sentence'));
  assert.ok(body.every((n) => n.style.fontSize >= 16), 'card bodies stay at 16 px');
});

test('icon contrast: card icons on midnight reach 3:1 against their tile, and a failing pair is a CONTRAST warning', () => {
  const spec = { slides: [{ layout: 'cards', title: 'Icons', items: ['primary', 'accent', 'teal', 'blue', 'violet', 'amber', 'red', 'green'].map((c) => ({ title: c, body: 'x', icon: 'bolt', color: c })) }] };
  const res = buildDeck(spec, { theme: 'midnight' });
  assert.equal(res.issues.length, 0, res.issues.map((i) => i.message).join('; '));
  const doc = res.file.pages[0].doc;
  const assets = doc.meta.assets;
  const icons = doc.order.map((id) => doc.nodes[id]).filter((n) => n.kind === 'image' && n.image?.alt === 'bolt');
  assert.equal(icons.length, 8);
  for (const ic of icons) {
    const color = '#' + ic.image.assetId.split('_').pop();
    const tile = doc.order.map((id) => doc.nodes[id]).find((n) => n.kind === 'rect' && n.x <= ic.x && n.y <= ic.y && n.x + n.w >= ic.x + ic.w && n.y + n.h >= ic.y + ic.h && n.w < 80);
    assert.ok(tile && contrast(color, tile.style.fill) >= 3, `${color} on ${tile?.style.fill}`);
    assert.ok(assets[ic.image.assetId]);
  }
  // a theme whose accent, text accent and ink all equal the tint: no colour is legible, so lint says so
  const t = THEMES.aero;
  const same = '#DDE7F5';
  const bad = buildDeck({ theme_overrides: { tints: { ...t.tints, primary: same }, accents: { ...t.accents, primary: same }, ink: same }, slides: [{ layout: 'cards', title: 'x', items: [{ title: 'a', body: 'b', icon: 'bolt' }] }] });
  assert.ok(bad.issues.some((i) => i.code === 'CONTRAST' && /icon "bolt"/.test(i.message)));
});

test('closing: the CTA pill keeps clear of the item cards', () => {
  for (const items of [[{ title: 'Pilot', body: 'Six weeks' }], [1, 2, 3, 4].map((i) => ({ title: `Step ${i}`, body: 'A line of detail that wraps onto a second line.' }))]) {
    const res = buildDeck([{ layout: 'closing', title: 'Build it from source. Review it every time.', cta: 'Open a template and replace the content', items, byline: 'Plota' }]);
    assert.deepEqual(res.issues, []);
    const nodes = Object.values(res.file.pages[0].doc.nodes);
    const pill = nodes.find((n) => n.text === 'Open a template and replace the content');
    const card = nodes.filter((n) => n.kind === 'rect' && n.y > pill.y + pill.h && n.w > 200 && n.h > 100).sort((a, b) => a.y - b.y)[0];
    assert.ok(card.y - (pill.y + pill.h) >= 32, `gap ${card.y - pill.y - pill.h}`);
  }
});

test('section: up to 8 points are drawn, a 9th is an OVERFLOW error, never silently dropped', () => {
  const seven = buildDeck([{ layout: 'section', number: 2, title: 'Seven', points: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'seventh point'] }]);
  assert.deepEqual(seven.issues, []);
  assert.ok(texts(seven.file.pages[0].doc).some((n) => n.text === 'seventh point'));
  const nine = buildDeck([{ layout: 'section', number: 2, title: 'Nine', points: Array.from({ length: 9 }, (_, i) => `p${i}`) }]);
  assert.ok(nine.issues.some((i) => i.code === 'OVERFLOW' && i.severity === 'error' && /9 points/.test(i.message)));
});

test('tables: wide tables widen columns to their longest word; an impossible word is a warning', () => {
  const header = ['Component', 'Availability', 'Throughput', 'Observability', 'Maintainability', 'Configuration', 'Internationalisation', 'Owner'];
  const res = buildDeck([{ layout: 'table', title: 'Eight columns', header, rows: [['Gateway', '99.95%', '2,400/s', 'Complete', 'Good', 'Declarative', 'Supported', 'Platform']] }]);
  assert.deepEqual(res.issues, []);
  for (const n of texts(res.file.pages[0].doc).filter((x) => x.meta?.role === 'table-text')) {
    const caps = n.style.textCase === 'upper';
    for (const w of n.text.split(/\s+/)) {
      const ww = lineWidth(caps ? w.toUpperCase() : w, n.style.fontSize, { weight: n.style.fontWeight, ls: n.style.letterSpacing ?? 0 });
      assert.ok(ww <= n.w + 1, `"${w}" ${ww.toFixed(0)} px in a ${n.w} px cell`);
    }
  }
  const huge = buildDeck([{ layout: 'table', title: 'x', header: Array.from({ length: 6 }, () => 'Pneumonoultramicroscopicsilicovolcanoconiosis'), rows: [['a', 'b', 'c', 'd', 'e', 'f']] }]);
  assert.ok(huge.issues.some((i) => i.code === 'OVERFLOW' && i.severity === 'warning' && /longest words/.test(i.message)));
});

test('tables: a row status paints a bar, a cell status a chip, both lint-clean', () => {
  const res = buildDeck([{ layout: 'table', title: 'Status', header: ['Stream', 'Owner', 'Status'], rows: [
    { cells: ['Pricing', 'Ana', 'On track'], status: 'green' },
    ['APAC', { text: 'Ben' }, { text: 'At risk', status: 'amber' }],
    ['Docs', 'Dee', { text: 'Not started', status: 'grey' }],
  ] }], { theme: 'aero' });
  assert.deepEqual(res.issues, []);
  const nodes = Object.values(res.file.pages[0].doc.nodes);
  const t = THEMES.aero;
  assert.ok(nodes.some((n) => n.w === 5 && n.style?.fill === t.accents.green), 'row bar in green');
  assert.ok(nodes.some((n) => n.style?.fill === t.tints.amber && n.style?.radius > 0), 'amber chip');
  assert.ok(nodes.some((n) => n.text === 'At risk' && n.meta?.role === 'text'), 'chip text sits on the chip, outside the native table');
});

test('charts: long category names wrap at word boundaries, never an ellipsis', () => {
  const env = chartEnv(THEME, 1152, 440);
  const o = compileChart({ type: 'bar', horizontal: true, data: { categories: ['Europe, Middle East and Africa', 'Asia Pacific'], values: [3, 2] } }, env, 'T');
  const lab = (Array.isArray(o.yAxis) ? o.yAxis[0] : o.yAxis).axisLabel;
  assert.equal(lab.overflow, 'break');
  assert.ok(lab.width >= 200, `label width ${lab.width}`);
  const v = compileChart({ type: 'bar', data: { categories: ['North America enterprise', 'EMEA'], values: [3, 2] } }, env, 'T');
  assert.equal((Array.isArray(v.xAxis) ? v.xAxis[0] : v.xAxis).axisLabel.overflow, 'break');
});

test('comparison: neutral by default, red against green only with tone "good-bad"', () => {
  const side = (l) => ({ label: l, title: l, items: ['one', 'two'] });
  const t = THEMES.aero;
  const fills = (spec) => Object.values(buildDeck([spec], { theme: 'aero' }).file.pages[0].doc.nodes).map((n) => n.style?.fill);
  const neutral = fills({ layout: 'comparison', title: 'x', left: side('A'), right: side('B') });
  assert.ok(!neutral.includes(t.tints.red) && !neutral.includes(t.tints.green));
  const judged = fills({ layout: 'comparison', title: 'x', tone: 'good-bad', left: side('A'), right: side('B') });
  assert.ok(judged.includes(t.tints.red) && judged.includes(t.tints.green));
});

test('templates: engine content keeps clear of a designed template\'s corner graphics', async () => {
  const c = await convertPptx(SYNTH.designed(), { fileName: 'designed.pptx', now: 0 });
  const spec = { slides: [
    { layout: 'cards', title: 'Six cards', items: Array.from({ length: 6 }, (_, i) => ({ title: `Card ${i + 1}`, body: 'A short line of detail.' })) },
    { layout: 'kpis', title: 'Numbers', items: [{ value: '12%', label: 'Growth' }, { value: '4', label: 'Regions' }, { value: '99%', label: 'Uptime' }], takeaway: 'Growth held.' },
    { layout: 'closing', title: 'Thank you', cta: 'Approve today', items: [{ title: 'Pilot', body: 'Six weeks' }, { title: 'Budget', body: '$40k' }] },
  ] };
  const res = buildDeck(spec, { template: c.file });
  assert.equal(res.issues.filter((i) => i.severity === 'error').length, 0);
  for (const p of res.file.pages.slice(0, 2)) {
    const nodes = p.doc.order.map((id) => p.doc.nodes[id]);
    const deco = nodes.filter((n) => n.id.startsWith('t_') && !n.text && n.kind !== 'junction' && n.w * n.h < 1280 * 720 * 0.3 && n.meta?.role !== 'slide-frame' && (n.style?.fill ?? 'none') !== 'none');
    const content = nodes.filter((n) => !n.id.startsWith('t_') && n.meta?.role !== 'slide-frame' && n.kind !== 'junction' && n.y - M > 130);
    for (const a of content) {
      for (const d of deco) {
        const hit = a.x < d.x + d.w - 2 && d.x < a.x + a.w - 2 && a.y < d.y + d.h - 2 && d.y < a.y + a.h - 2;
        assert.ok(!hit, `${p.name}: "${a.text || a.kind}" overlaps a template graphic`);
      }
    }
  }
  // next steps on a brand end slide without room for them go on cards, not into one tiny line
  const end = res.file.pages[2].doc;
  assert.ok(texts(end).filter((n) => ['Pilot', 'Budget'].includes(n.text)).every((n) => n.style.fontSize >= 16));
});
