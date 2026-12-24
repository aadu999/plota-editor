// Deck spec validation (src/present/spec.ts), the lint rules geometry cannot
// show (lint.ts: CODELINE, WORDBREAK, TRUNCATED), outline fields, and code
// whitespace through SVG, HTML and PPTX.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDeck, deckToHtml, DeckSpecError, LAYOUT_CATALOG, LAYOUT_NAMES, outlineToSpec,
} from '../src/present/index.ts';
import { checkSlide, slideFill, closest } from '../src/present/spec.ts';
import { checkOutline, OUTLINE_FIELDS } from '../src/present/outline.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { exportPptx } from '../src/present/pptx/write/index.ts';
import { openZip } from '../src/io/zipRead.ts';
import { runCli } from '../src/cli/index.ts';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const series = { categories: ['A', 'B'], series: [{ name: 's', values: [1, 2] }] };
/** the smallest valid slide of every layout */
const MIN = {
  cover: { title: 'Deck' },
  agenda: { items: ['One | first', 'Two'] },
  section: { number: 1, title: 'Part' },
  statement: { statement: 'One idea.' },
  quote: { quote: 'Words.' },
  metric: { value: '42%', label: 'Fewer incidents' },
  kpis: { title: 'T', items: [{ value: '4', label: 'A' }, { value: '5', label: 'B' }] },
  bullets: { title: 'T', points: ['a', 'b', 'c'] },
  cards: { title: 'T', items: [{ title: 'A', body: 'b' }] },
  process: { title: 'T', steps: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] },
  steps: { title: 'T', steps: [{ title: 'A' }, { title: 'B' }] },
  timeline: { title: 'T', events: [{ date: '2024', title: 'A' }, { date: '2025', title: 'B' }] },
  roadmap: { title: 'T', phases: ['Now'], lanes: ['A'], items: [{ lane: 'A', phase: 'Now', title: 'x' }] },
  comparison: { title: 'T', left: { label: 'Before', title: 'Today', items: ['a'] }, right: { label: 'After', title: 'Target', items: ['b'] } },
  tradeoff: { title: 'T', pros: ['a'], cons: ['b'] },
  table: { title: 'T', header: ['A', 'B'], rows: [['1', '2']] },
  chart: { title: 'T', data: [{ label: 'A', value: 1 }, { label: 'B', value: 2 }] },
  dashboard: { title: 'T', charts: [{ type: 'bar', data: series }, { type: 'line', data: series }] },
  matrix: { title: 'T', rows: ['High', 'Low'], cols: ['Low', 'High'], items: [{ id: '1', row: 'High', col: 'Low', label: 'x' }] },
  architecture: { title: 'T', nodes: [{ id: 'a', at: [0, 0, 3, 1], title: 'A' }] },
  diagram: { title: 'T', mermaid: 'flowchart LR\n  A --> B' },
  sequence: { title: 'T', participants: [{ name: 'A' }, { name: 'B' }], messages: [{ from: 'A', to: 'B', label: 'hi' }] },
  code: { title: 'T', code: 'x = 1' },
  team: { title: 'T', people: [{ name: 'Ada' }] },
  image: { title: 'T', caption: 'c' },
  closing: { title: 'Thanks' },
};
const slide = (layout, extra = {}) => ({ layout, ...structuredClone(MIN[layout]), ...extra });
const specErr = (fn) => { try { fn(); } catch (e) { if (e instanceof DeckSpecError) return e; throw e; } assert.fail('expected a DeckSpecError'); };

/** a valid value of a field type, for over-limit lists */
function valueOf(t) {
  switch (t.k) {
    case 'text': return 'Point';
    case 'num': return 1;
    case 'bool': return true;
    case 'color': return 'accent';
    case 'enum': return t.v[0];
    case 'or': return valueOf(t.of[0]);
    case 'list': return [valueOf(t.of)];
    case 'obj': return Object.fromEntries(Object.entries(t.f).filter(([k]) => k.endsWith('!')).map(([k, v]) => [k.slice(0, -1), valueOf(v)]));
    default: return 'x';
  }
}

test('every layout has a minimal example here', () => {
  assert.deepEqual(Object.keys(MIN).sort(), [...LAYOUT_NAMES].sort());
});

for (const layout of LAYOUT_NAMES) {
  const info = LAYOUT_CATALOG[layout];
  test(`${layout}: the minimal slide is valid and builds`, () => {
    assert.deepEqual(checkSlide(slide(layout), 1), []);
    const r = buildDeck([slide(layout)]);
    assert.ok(!r.issues.some((i) => ['FIELD', 'TYPE', 'VALUE', 'LIMIT', 'DROPPED', 'SPEC'].includes(i.code)), JSON.stringify(r.issues));
  });

  for (const f of info.required) {
    const key = f.replace(/\[\]$/, '');
    test(`${layout}: missing "${key}" is an error naming the slide, the field and a fix`, () => {
      const s = slide(layout);
      delete s[key];
      const e = specErr(() => buildDeck([{ layout: 'cover', title: 'x' }, s]));
      const i = e.issues.find((x) => x.path === key);
      assert.ok(i, JSON.stringify(e.issues));
      assert.equal(i.slide, 2);
      assert.match(i.message, new RegExp(`^slide 2 \\(${layout}\\) needs "${key}"`));
      assert.match(i.fix, new RegExp(`"${key}":`));
    });
  }

  test(`${layout}: an unknown field is a warning with the closest valid one`, () => {
    const own = Object.keys(info.shape).map((k) => k.replace(/!$/, '')).find((k) => k.length > 3) ?? 'title';
    const typo = `${own}z`;
    const r = buildDeck([slide(layout, { [typo]: 'x', zzqqxx: 1 })]);
    const w = r.issues.find((i) => i.path === typo);
    assert.ok(w && w.code === 'FIELD' && w.severity === 'warning', JSON.stringify(r.issues));
    assert.match(w.message, new RegExp(`did you mean "${own}"\\?`));
    assert.match(w.fix, new RegExp(`"${own}"`));
    const u = r.issues.find((i) => i.path === 'zzqqxx');
    assert.ok(u && /valid fields/.test(u.fix));
  });

  test(`${layout}: a wrong type is an error, not a crash`, () => {
    const list = Object.entries(info.shape).find(([, t]) => t.k === 'list');
    const obj = Object.entries(info.shape).find(([, t]) => t.k === 'obj');
    const text = Object.entries(info.shape).find(([, t]) => t.k === 'text');
    const [k, bad] = list ? [list[0].replace(/!$/, ''), 'a string, not a list'] : obj ? [obj[0], 'a string, not an object'] : [text[0].replace(/!$/, ''), { an: 'object' }];
    const e = specErr(() => buildDeck([slide(layout, { [k]: bad })]));
    const i = e.issues.find((x) => x.path === k && x.code === 'TYPE');
    assert.ok(i, JSON.stringify(e.issues));
    assert.ok(i.fix.length > 5);
  });

  for (const [k0, t] of Object.entries(info.shape)) {
    if (t.k !== 'list' || (t.max === undefined && t.warn === undefined)) continue;
    const k = k0.replace(/!$/, '');
    const lim = t.max ?? t.warn;
    test(`${layout}: ${lim + 1} ${k} ${t.max !== undefined ? 'are dropped: an error' : 'crowd the slide: a warning'}`, () => {
      const base = slide(layout);
      const item = Array.isArray(base[k]) && base[k].length ? base[k][0] : valueOf(t.of);
      const s = slide(layout, { [k]: Array.from({ length: lim + 1 }, () => structuredClone(item)) });
      const issues = checkSlide(s, 1);
      const i = issues.find((x) => x.path === k);
      assert.ok(i, JSON.stringify(issues));
      assert.equal(i.code, t.max !== undefined ? 'DROPPED' : 'LIMIT');
      assert.equal(i.severity, t.max !== undefined ? 'error' : 'warning');
    });
  }
}

test('the silent failures are loud now', () => {
  // a 9th section point: the layout says so (OVERFLOW); a 5th dashboard chart: nowhere to go (DROPPED)
  const sec = buildDeck([slide('section', { points: Array.from({ length: 9 }, (_, i) => `Point ${i + 1}`) })]);
  assert.ok(sec.issues.some((i) => i.code === 'OVERFLOW' && i.severity === 'error'));
  let e = specErr(() => buildDeck([slide('dashboard', { charts: Array.from({ length: 5 }, () => ({ type: 'bar', data: series })) })]));
  assert.match(e.message, /"charts" has 5 charts, at most 4 are drawn/);
  // a misspelt field on bullets was ignored
  const r = buildDeck([{ layout: 'bullets', title: 'T', points: ['a'], bulets: ['b'] }, { layout: 'statement', statement: 'S', title: 'not drawn', body: 'x' }]);
  const msgs = r.issues.map((i) => `${i.page} ${i.message}`);
  assert.ok(msgs.some((m) => /^1 .*unknown field "bulets".*did you mean "points"/.test(m)), msgs.join('\n'));
  assert.ok(msgs.some((m) => /^2 .*does not draw "title"/.test(m)));
  assert.ok(msgs.some((m) => /^2 .*"body".*did you mean "support"/.test(m)));
  // nested shapes: kpi items given as strings, a card colour misspelt, a bad enum
  e = specErr(() => buildDeck([{ layout: 'kpis', title: 'T', items: ['42%'] }]));
  assert.equal(e.issues[0].path, 'items[0]');
  assert.match(e.issues[0].fix, /"value"/);
  const w = buildDeck([{ layout: 'cards', title: 'T', style: 'outlined', items: [{ title: 'A', color: 'primay' }] }]).issues;
  assert.ok(w.some((i) => i.path === 'style' && /did you mean "outline"/.test(i.message)));
  assert.ok(w.some((i) => i.path === 'items[0].color' && /did you mean "primary"/.test(i.message)));
  // table rows wider than the header, in either row shape; status rows and cells are valid
  e = specErr(() => buildDeck([{ layout: 'table', title: 'T', header: ['A'], rows: [['1', '2']] }]));
  assert.equal(e.issues[0].code, 'DROPPED');
  e = specErr(() => buildDeck([{ layout: 'table', title: 'T', header: ['A'], rows: [{ cells: ['1', '2'], status: 'red' }] }]));
  assert.equal(e.issues[0].path, 'rows[0]');
  assert.deepEqual(checkSlide({ layout: 'table', title: 'T', header: ['A', 'B'], rows: [{ cells: ['x', { text: 'On track', status: 'green' }], status: 'amber' }, ['y', 2]] }, 1), []);
  const st = checkSlide({ layout: 'table', title: 'T', header: ['A'], rows: [[{ text: 'x', status: 'orange' }]] }, 1);
  assert.ok(st.some((i) => i.code === 'VALUE' && i.path === 'rows[0][0].status'), JSON.stringify(st));
  // comparison tone
  assert.deepEqual(checkSlide(slide('comparison', { tone: 'good-bad' }), 1), []);
  assert.ok(checkSlide(slide('comparison', { tone: 'goodbad' }), 1).some((i) => i.code === 'VALUE' && /good-bad/.test(i.message)));
  // deck-level keys
  const d = buildDeck({ footer: 'x', slides: [slide('cover')] });
  assert.ok(d.issues.some((i) => i.page === 0 && /did you mean "meta.footer"/.test(i.message)));
  // architecture link to a node that is not there, with the closest id
  e = specErr(() => buildDeck([{ layout: 'architecture', title: 'T', nodes: [{ id: 'api', at: [0, 0, 3, 1], title: 'API' }], links: [{ from: 'api', to: 'apii' }] }]));
  assert.match(e.message, /did you mean "api"/);
  assert.equal(closest('bullets', ['points', 'title']), 'points');
});

test('capacity and sparse hints in the slide summary', () => {
  const r = buildDeck([slide('bullets', { points: ['a', 'b'] }), slide('bullets', { points: ['a', 'b'], takeaway: 'So what' }), slide('cards')]);
  assert.match(r.slides[0], /· points 2\/6 · sparse: add points, a callout or a takeaway$/);
  assert.match(r.slides[1], /· points 2\/6$/);
  assert.match(r.slides[2], /cards 1\/6 · sparse/);
  assert.deepEqual(slideFill({ layout: 'code', code: 'a\nb\nc' }), { label: 'lines', used: 3, full: 18, sparse: 'add notes (a side panel) or a takeaway' });
});

test('outline: every outline field does what it says; nothing is dropped silently', () => {
  const o = {
    title: 'Deck', subtitle: 'Sub', audience: 'the board', goal: 'Decide', theme: 'ember', footer: 'Foot', byline: 'By me',
    points: ['# One', '# Two', { title: 'Cards', items: ['A - a', 'B - b', 'C - c', 'D - d'], style: 'outline', cols: 2, colour: 'red' }],
    next_steps: ['a', 'b', 'c', 'd', 'e'], cta: 'Approve', closing: 'We ship in May', agenda: true,
  };
  assert.deepEqual(Object.keys(o).sort(), [...OUTLINE_FIELDS].sort());
  const { spec, issues } = checkOutline(o);
  assert.equal(spec.theme, 'ember');
  assert.equal(spec.meta.footer, 'Foot');
  assert.equal(spec.slides[0].subtitle, 'Sub');
  assert.equal(spec.slides[0].kicker, 'For the board');
  assert.equal(spec.slides[0].byline, 'By me');
  assert.equal(spec.slides[1].layout, 'agenda');
  const cards = spec.slides.find((s) => s.layout === 'cards');
  assert.equal(cards.style, 'outline');
  assert.equal(cards.cols, 2);
  const close = spec.slides.at(-1);
  assert.equal(close.title, 'We ship in May');
  assert.equal(close.cta, 'Approve');
  assert.equal(close.items.length, 5, 'every next step is kept');
  assert.ok(issues.some((i) => i.path === 'points[2].colour' && /did you mean "color"/.test(i.message)), JSON.stringify(issues));
  assert.equal(outlineToSpec({ ...o, agenda: false }).slides[1].layout, 'section');
  const r = buildDeck({ ...o, typo_field: 1 });
  assert.ok(r.issues.some((i) => i.code === 'OVERFLOW' && i.page === r.file.pages.length && /closing: 5 items/.test(i.message)), 'a 5th next step is reported, never dropped silently');
  assert.ok(r.issues.some((i) => i.page === 0 && /outline has unknown field "typo_field"/.test(i.message)));
  assert.ok(!r.issues.some((i) => /_point/.test(JSON.stringify(i))));
  assert.ok(!JSON.stringify(r.file.meta.deckSpec).includes('_point'));
});

const PY = 'def handler(event, context):\n    for rec in event["Records"]:\n        if rec["ok"]:\n\t\t\tprocess(rec)\n    return None';
const YAML = 'service:\n  name: checkout\n  ports:\n    - 8080\n    - 8443';
const NB = ' ';

test('code keeps its indentation (spaces and tabs) in SVG, HTML and PPTX', async () => {
  const r = buildDeck([{ layout: 'code', title: 'Python', code: PY, file: 'h.py' }, { layout: 'code', title: 'YAML', code: YAML, file: 'c.yaml' }]);
  assert.deepEqual(r.issues, []);
  const svg = docToSvg(r.file.pages[0].doc, {});
  assert.ok(svg.includes(`>${NB.repeat(4)}for rec in`), 'four spaces');
  assert.ok(svg.includes(`>${NB.repeat(8)}if rec`), 'eight spaces');
  assert.ok(svg.includes(`>${NB.repeat(12)}process(rec)`), 'three tabs at stops of four');
  const yaml = docToSvg(r.file.pages[1].doc, {});
  assert.ok(yaml.includes(`>${NB.repeat(4)}- 8080`) && yaml.includes(`>${NB.repeat(2)}name: checkout`));
  const html = deckToHtml(r.file);
  assert.ok(html.includes(`${NB.repeat(8)}if rec`) && html.includes(`${NB.repeat(4)}- 8443`));
  const { bytes } = await exportPptx(r.file, { now: new Date('2026-01-01T00:00:00Z') });
  const zip = openZip(bytes);
  const xml = await zip.text('ppt/slides/slide1.xml');
  assert.ok(xml.includes(`<a:t>${NB.repeat(8)}if rec`), 'pptx keeps the indentation');
  assert.ok(xml.includes(`<a:t>${NB.repeat(12)}process(rec)`));
});

test('lint: a word wider than its box (outside tables, which say it themselves)', () => {
  const c = buildDeck([{ layout: 'cards', title: 'T', cols: 4, items: Array.from({ length: 8 }, () => ({ title: 'Supercalifragilisticexpialidociously', body: 'b' })) }]);
  const w = c.issues.find((i) => i.code === 'WORDBREAK');
  assert.ok(w && w.severity === 'warning' && /Supercalifragilistic/.test(w.message) && w.fix, JSON.stringify(c.issues));
  const ok = buildDeck([slide('cards')]);
  assert.ok(!ok.issues.some((i) => i.code === 'WORDBREAK'));
});

test('cli: spec warnings print with the slide, the path and the fix', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-spec-'));
  try {
    const f = join(dir, 's.json');
    writeFileSync(f, JSON.stringify([{ layout: 'bullets', title: 'T', points: ['a', 'b', 'c', 'd'], bulets: ['x'] }]));
    let r = await runCli(['deck', f, '--lint']);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /p01 FIELD +slide 1 \(bullets\) has unknown field "bulets" \(ignored\): did you mean "points"\? → fix: rename it: "points": \["…", "…"\]/);
    writeFileSync(f, JSON.stringify([{ layout: 'dashboard', title: 'T', charts: Array.from({ length: 5 }, () => ({ type: 'bar', data: series })) }]));
    r = await runCli(['deck', f, '--lint']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /at most 4 are drawn.*Fix: keep 4 charts/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
