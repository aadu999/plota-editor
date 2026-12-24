// Presentations (src/present): deck spec → multi-page Plota document.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import {
  buildDeck, contrast, deckToCompactJson, deckToHtml, DECK_TEMPLATES, FEATURED_DECKS, buildDeckTemplate, loadDeckTemplate,
  LAYOUT_NAMES, LAYOUT_CATALOG, THEMES, THEME_IDS, DeckSpecError, outlineToSpec, isOutline, normalizeSpec,
} from '../src/present/index.ts';
import { Page } from '../src/present/page.ts';
import { Kit } from '../src/present/kit.ts';
import { DEFAULT_BODY, DEFAULT_RUN } from '../src/present/pptx/text.ts';
import { lintPage } from '../src/present/lint.ts';
import { labelGeometry } from '../src/style/labelGeometry.ts';
import { measureRuns } from '../src/style/richText.ts';
import { THEME } from '../src/engine/theme.ts';
import { routeEdge } from '../src/engine/routing.ts';
import { pathIsClear } from '../src/engine/router.ts';
import { jsonToDiagramFile } from '../src/io/serialize.ts';
import { runCli } from '../src/cli/index.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOWCASE_PATH = join(ROOT, 'src', 'present', 'showcase.json');
const SHOWCASE = JSON.parse(readFileSync(SHOWCASE_PATH, 'utf8'));
const tmp = mkdtempSync(join(tmpdir(), 'plota-deck-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

test('the showcase uses every layout', () => {
  assert.deepEqual(new Set(SHOWCASE.slides.map((s) => s.layout)), new Set(LAYOUT_NAMES));
  assert.equal(LAYOUT_NAMES.length, 26);
});

test('the layout catalog describes every layout, and only those', () => {
  assert.deepEqual(Object.keys(LAYOUT_CATALOG).sort(), [...LAYOUT_NAMES].sort());
  for (const [name, info] of Object.entries(LAYOUT_CATALOG)) {
    assert.ok(info.use.length > 8 && info.fields.length > 3, name);
    assert.ok(Array.isArray(info.required), name);
  }
});

test('a deck builds deterministically', () => {
  const a = JSON.stringify(buildDeck(SHOWCASE).file);
  const b = JSON.stringify(buildDeck(structuredClone(SHOWCASE)).file);
  assert.equal(a, b);
});

for (const theme of THEME_IDS) {
  test(`showcase in ${theme}: every layout builds with zero lint issues`, () => {
    const r = buildDeck(SHOWCASE, { theme });
    assert.equal(r.theme, theme);
    assert.deepEqual(r.issues, []);
    assert.equal(r.file.version, 2);
    assert.equal(r.file.pages.length, SHOWCASE.slides.length);
    for (const p of r.file.pages) {
      assert.equal(p.doc.width, 1400);
      assert.equal(p.doc.height, 840);
      assert.equal(p.doc.exportOptions.smartRoute, false);
    }
  });

  test(`showcase in ${theme}: no text overflows its holder (the renderer's own label geometry)`, () => {
    const r = buildDeck(SHOWCASE, { theme });
    let checked = 0;
    for (const p of r.file.pages) {
      for (const n of Object.values(p.doc.nodes)) {
        if (!n.text) continue;
        const st = { ...THEME.node[n.styleKey ?? n.kind], ...n.style };
        const g = labelGeometry(n, st);
        const where = `${p.id} ${n.id} "${n.text.slice(0, 40)}"`;
        assert.ok(g.blockH <= n.h + 1, `${where}: ${g.blockH.toFixed(1)} px of text in ${n.h} px`);
        for (const line of g.titleLines) {
          // the wrapper keeps the gap after a line's last word; it is never drawn
          const drawn = line.map((run, i) => (i === line.length - 1 ? { ...run, text: run.text.trimEnd() } : run));
          assert.ok(measureRuns(drawn, g.titleSize, st.fontWeight ?? 700, g.letterSpacing) <= g.box.w + 0.5, `${where}: a line is wider than its box`);
        }
        // every slide's content stays on the slide frame, inside the page border
        assert.ok(n.x >= 60 - 6 && n.y >= 60 - 8 && n.x + n.w <= 1340 + 6 && n.y + n.h <= 780 + 1, `${where}: off the slide`);
        checked++;
      }
    }
    assert.ok(checked > 300);
  });
}

test('the file opens through the app loader without repairs', () => {
  const r = buildDeck(SHOWCASE, { theme: 'studio' });
  const loaded = jsonToDiagramFile(JSON.stringify(r.file));
  assert.ok(loaded.ok);
  assert.equal(loaded.file.pages.length, r.file.pages.length);
  assert.deepEqual(loaded.warnings.filter((w) => !/migrated/.test(w)), []);
  for (const [i, p] of loaded.file.pages.entries()) {
    assert.equal(Object.keys(p.doc.nodes).length, Object.keys(r.file.pages[i].doc.nodes).length);
    assert.equal(Object.keys(p.doc.edges).length, Object.keys(r.file.pages[i].doc.edges).length);
  }
});

test('theme contrast: text colours pass 4.5:1 on the grounds they are used on', () => {
  const pairs = (t) => [
    ['ink', t.ink, t.bg], ['text', t.text, t.bg], ['mute', t.mute, t.bg], ['mute on surface', t.mute, t.surface],
    ['dark ink', t.darkInk, t.darkBg], ['dark text', t.darkText, t.darkBg], ['dark mute', t.darkMute, t.darkBg],
    ['dark text on surface', t.darkText, t.darkSurface], ['code', t.codeText, t.codeBg], ['code mute', t.codeMute, t.codeBg],
    ['on primary', t.onAccent, t.primary],
    ...Object.entries(t.accents).filter(([k]) => k !== 'mute' && k !== 'ink').map(([k, c]) => [`on ${k}`, t.onAccent, c]),
    ...Object.entries(t.textAccents ?? {}).map(([k, c]) => [`${k} as text`, c, t.bg]),
  ];
  for (const t of Object.values(THEMES)) {
    for (const [what, fg, bg] of pairs(t)) {
      assert.ok(contrast(fg, bg) >= 4.5, `${t.id}: ${what} ${fg} on ${bg} is ${contrast(fg, bg).toFixed(2)}:1`);
    }
  }
});

test('theme ids', () => {
  assert.deepEqual([...THEME_IDS], ['aero', 'studio', 'midnight', 'paper', 'ember', 'ocean', 'mono']);
  // every theme carries every colour role and a full heat scale
  for (const t of Object.values(THEMES)) {
    assert.equal(t.heat.length, 5, t.id);
    for (const role of ['primary', 'ink', 'accent', 'teal', 'blue', 'violet', 'amber', 'red', 'green', 'mute']) {
      assert.match(t.accents[role], /^#[0-9A-F]{6}$/i, `${t.id} accent ${role}`);
      assert.match(t.tints[role], /^#[0-9A-F]{6}$/i, `${t.id} tint ${role}`);
    }
  }
  assert.throws(() => buildDeck(SHOWCASE, { theme: 'nope' }), DeckSpecError);
});

test('lint: overflow is an error, off-slide content too, a missing icon a warning', () => {
  const long = buildDeck([{ layout: 'statement', statement: 'word '.repeat(200) }]);
  assert.ok(long.issues.some((i) => i.code === 'OVERFLOW' && i.severity === 'error' && i.page === 1));
  const icon = buildDeck([{ layout: 'cards', title: 'x', items: [{ title: 'a', body: 'b', icon: 'no-such-icon' }] }]);
  assert.ok(icon.issues.some((i) => i.code === 'ICON' && i.severity === 'warning'));
  const table = buildDeck([{ layout: 'table', title: 't', header: ['a'], rows: Array.from({ length: 30 }, (_, i) => [`row ${i}`]) }]);
  assert.ok(table.issues.some((i) => i.code === 'OVERFLOW'));
});

test('architecture slides: a node without a grid position or a link to a missing node is a spec error, not a crash', () => {
  const bad = { slides: [{ layout: 'architecture', title: 'T', nodes: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', at: [4, 1, 3, 1] }], edges: [['a', 'b']], links: [{ from: 'a', to: 'zz' }] }] };
  assert.throws(() => buildDeck(bad), (e) => {
    const m = String(e.message);
    return /node 1 needs "at"/.test(m) && /"to" must name a node id/.test(m) && !/node 2 needs/.test(m);
  });
  const edgesOnly = { slides: [{ layout: 'architecture', title: 'T', nodes: [{ id: 'a', title: 'A', at: [0, 1, 3, 1] }], edges: [] }] };
  assert.throws(() => buildDeck(edgesOnly), /connections go in "links"/);
});

test('spec validation names the slide and the field', () => {
  assert.throws(() => buildDeck([{ layout: 'kpis', title: 'x' }]), (e) => e instanceof DeckSpecError && /slide 1 \(kpis\) needs "items"/.test(e.message));
  assert.throws(() => buildDeck({ slides: [] }), DeckSpecError);
  assert.throws(() => buildDeck('{nope'), DeckSpecError);
  // an outline (bare array) and JSON text are both accepted
  assert.equal(buildDeck(JSON.stringify([{ layout: 'cover', title: 'Hi' }])).file.pages.length, 1);
});

test('template fallback fitting does not move title lint records', () => {
  const layoutPage = new Page({ theme: THEMES.studio, pageNo: 1, issues: [] }, 'Title-only layout');
  const template = {
    id: 'template-test', version: 2, title: 'Template test',
    pages: [{ id: 'title-only', name: 'Title-only layout', doc: layoutPage.doc(1) }],
    meta: {
      presentationTemplate: {
        format: 'plota-slide-template', version: 1, id: 'template-test', name: 'Template test',
        source: 'pptx', createdAt: 0,
        slide: { width: 1280, height: 720, aspect: '16:9', emu: [12192000, 6858000] },
        theme: THEMES.studio, colors: {}, fonts: { major: 'Segoe UI Black', minor: 'Segoe UI' },
        layouts: [{
          pageId: 'title-only', name: 'Title only', master: 1, kind: 'title-only', dark: false,
          placeholders: [{
            type: 'title', name: 'Title', box: [40, 34, 1200, 516], shapeIds: [], textIds: [], prompt: '',
            body: DEFAULT_BODY,
            levels: [{ align: 'l', marL: 0, indent: 0, run: { ...DEFAULT_RUN, size: 12 } }],
          }],
        }],
        samples: [], notes: [],
      },
    },
  };
  const r = buildDeck({
    slides: [{
      layout: 'process', title: 'Fallback title',
      steps: Array.from({ length: 5 }, (_, i) => ({
        title: `Stage ${i + 1}`,
        body: 'A detailed process description that expands the content beyond the title-only layout area.',
      })),
    }],
  }, { template });
  // the tall title area leaves little room, so the process content is shrunk to fit...
  assert.ok(r.issues.some((i) => i.code === 'TINY' && i.text === 'Stage 1'), 'the content was scaled down');
  // ...but the title is drawn at full size, so its lint record must not be scaled with it
  assert.deepEqual(r.issues.filter((i) => i.text === 'Fallback title'), [], 'the title keeps its own lint record');
});

test('bundled templates are the builder output and load as documents', async () => {
  assert.deepEqual(DECK_TEMPLATES.map((t) => t.id), [...THEME_IDS], 'one showcase deck per theme');
  assert.ok(FEATURED_DECKS.length <= 3 && FEATURED_DECKS.every((id) => THEME_IDS.includes(id)), 'the start card stays compact');
  for (const t of DECK_TEMPLATES) {
    const disk = readFileSync(join(ROOT, 'src', 'present', 'templates', `${t.id}.diagram.json`), 'utf8');
    assert.ok(disk.length < 400_000, `${t.id} stays small (${disk.length} bytes)`);
    assert.equal(disk, deckToCompactJson(buildDeckTemplate(t.id).file) + '\n', `${t.id} is stale: run npm run present:templates`);
    const file = await loadDeckTemplate(t.id);
    assert.equal(file.pages.length, t.slides);
    assert.ok(file.pages.every((p) => p.doc.theme === THEME));
  }
});

test('the html presenter carries one inline SVG per slide, fonts once, no network', () => {
  const r = buildDeck(SHOWCASE, { theme: 'midnight' });
  const html = deckToHtml(r.file);
  assert.equal((html.match(/<section class="slide"/g) ?? []).length, SHOWCASE.slides.length);
  assert.equal((html.match(/@font-face/g) ?? []).length, 4);
  assert.ok(!/<metadata/.test(html));
  assert.ok(!/\b(src|href)="https?:/.test(html));
  assert.ok(html.includes('id="s2-'));
});

test('no foreign branding in the presentation sources', () => {
  // the words are kept out of this file too: spelled backwards here
  const banned = new RegExp(['cetoi', '9enil', 'narfas'].map((w) => [...w].reverse().join('')).join('|'), 'i');
  const dir = join(ROOT, 'src', 'present');
  for (const f of ['deck.ts', 'deckHtml.ts', 'kit.ts', 'layouts.ts', 'lint.ts', 'measure.ts', 'page.ts', 'themes.ts', 'types.ts', 'workarounds.ts', 'index.ts', 'catalog.ts', 'outline.ts', 'showcase.json', 'icons.json', 'templates/index.ts', ...THEME_IDS.map((id) => `templates/${id}.diagram.json`)]) {
    assert.ok(!banned.test(readFileSync(join(dir, f), 'utf8')), f);
  }
});

test('cli: plota deck builds, lints and writes', async () => {
  const out = join(tmp, 'deck.diagram.json');
  let r = await runCli(['deck', SHOWCASE_PATH, '-o', out, '--theme', 'studio']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /26 slides · theme studio · 0 error\(s\) · 0 warning\(s\)/);
  const loaded = jsonToDiagramFile(readFileSync(out, 'utf8'));
  assert.ok(loaded.ok && loaded.file.pages.length === 26);

  // outline mode: the same command takes {title, audience, goal, points}
  const outline = join(tmp, 'outline.json');
  writeFileSync(outline, JSON.stringify(OUTLINE));
  r = await runCli(['deck', outline, '-o', join(tmp, 'outline.diagram.json'), '--theme', 'ocean']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /theme ocean · 0 error\(s\) · 0 warning\(s\)/);

  r = await runCli(['deck', SHOWCASE_PATH, '-o', join(tmp, 'deck.html')]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(readFileSync(join(tmp, 'deck.html'), 'utf8'), /^<!doctype html>/);

  r = await runCli(['deck', SHOWCASE_PATH, '--lint']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /0 error\(s\)/);

  const bad = join(tmp, 'bad.json');
  writeFileSync(bad, JSON.stringify([{ layout: 'statement', statement: 'word '.repeat(200) }]));
  r = await runCli(['deck', bad, '--lint']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /p01 OVERFLOW/);

  r = await runCli(['deck', SHOWCASE_PATH, '--theme', 'nope']);
  assert.equal(r.code, 2);
  writeFileSync(bad, JSON.stringify([{ layout: 'nope' }]));
  r = await runCli(['deck', bad]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown layout "nope"/);
});

const OUTLINE = {
  title: 'Moving checkout to the new platform',
  audience: 'the engineering leadership team',
  goal: 'Approve the migration budget for next quarter',
  points: [
    '# Why now',
    '42% of checkout incidents trace back to the legacy queue',
    'Three problems hold the team back: Release speed - one deploy a week; Incidents - two pages a month; Cost - the old cluster runs idle',
    '> The fastest fix is the one we never have to make again — Platform team',
    '# The plan',
    'Migration path: Mirror traffic -> Shadow writes -> Cut over -> Retire legacy',
    { title: 'Three numbers decide it', kpis: [{ value: '4×', label: 'Deploys per week' }, { value: '-60%', label: 'Queue incidents' }, { value: '$18k', label: 'Saved per month' }], notes: 'Pause here for questions on the numbers.' },
    { title: 'The new platform is worth the switch', pros: ['Managed queue, no pager for it', 'Autoscaling at peak'], cons: ['Two weeks of dual running', 'Team needs training'], verdict: 'Go, with a staged cut-over.' },
    { title: 'Request path after the move', mermaid: 'flowchart LR\n  A[Web] --> B[Checkout API]\n  B --> C[(Orders)]\n  B --> D[Managed queue]' },
    'Every service keeps its own data and talks through the queue.',
  ],
  next_steps: ['Approve budget | This meeting', 'Start mirroring | Week 1', 'Cut over | Week 6'],
  cta: 'Approve the budget today',
};

test('outline mode: the planner picks a layout from the shape of each point', () => {
  assert.ok(isOutline(OUTLINE) && !isOutline({ slides: [] }) && !isOutline([]));
  const spec = outlineToSpec(OUTLINE);
  const layouts = spec.slides.map((s) => s.layout);
  assert.deepEqual(layouts, [
    'cover', 'agenda', 'section', 'metric', 'cards', 'quote', 'section', 'process', 'kpis', 'tradeoff', 'diagram', 'statement', 'closing',
  ]);
  assert.equal(spec.slides[0].kicker, 'For the engineering leadership team');
  assert.equal(spec.slides[0].subtitle, OUTLINE.goal);
  assert.deepEqual(spec.slides[1].items, ['Why now', 'The plan']);
  assert.equal(spec.slides[3].value, '42%');
  assert.equal(spec.slides[5].author, 'Platform team');
  assert.equal(spec.slides.at(-1).cta, OUTLINE.cta);
  assert.equal(spec.slides.at(-1).items.length, 3);
  // normalizeSpec and buildDeck take an outline as it is
  assert.equal(normalizeSpec(OUTLINE).slides.length, spec.slides.length);
  assert.throws(() => buildDeck({ title: 'x', points: [] }), DeckSpecError);
});

for (const theme of THEME_IDS) {
  test(`outline deck in ${theme}: lint clean`, () => {
    const r = buildDeck(OUTLINE, { theme });
    assert.deepEqual(r.issues, [], r.issues.map((i) => `${i.page} ${i.code} ${i.message}`).join('\n'));
    assert.equal(r.slides.length, r.file.pages.length);
    assert.match(r.slides[0], /^01 cover · Moving checkout/);
  });
}

test('speaker notes: notes / speaker_notes go to the page, never onto the slide', () => {
  const r = buildDeck([
    { layout: 'statement', statement: 'One idea.', notes: 'Say this slowly.' },
    { layout: 'architecture', title: 'Arch', nodes: [{ id: 'a', at: [0, 0, 3, 2], title: 'A' }], notes: 'Diagram notes as a string.' },
    { layout: 'cover', title: 'Hi', speaker_notes: 'Welcome everyone.' },
  ]);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.file.pages.map((p) => p.doc.speakerNotes), ['Say this slowly.', 'Diagram notes as a string.', 'Welcome everyone.']);
  const outline = buildDeck(OUTLINE);
  assert.ok(outline.file.pages.some((p) => p.doc.speakerNotes === 'Pause here for questions on the numbers.'));
  assert.match(outline.file.pages[0].doc.speakerNotes, /Audience: the engineering leadership team/);
});

test('diagram layout: Mermaid becomes real nodes and edges on the slide, painted in the theme', () => {
  const r = buildDeck([{ layout: 'diagram', title: 'Flow', mermaid: 'flowchart LR\n  A[One] --> B[Two]\n  B --> C[(Three)]' }], { theme: 'ember' });
  assert.deepEqual(r.issues, []);
  const doc = r.file.pages[0].doc;
  const embedded = Object.values(doc.nodes).filter((n) => n.id.startsWith('d_'));
  assert.deepEqual(embedded.map((n) => n.text).sort(), ['One', 'Three', 'Two']);
  assert.ok(embedded.every((n) => n.style.fill === THEMES.ember.bg && n.style.color === THEMES.ember.ink));
  const edges = Object.values(doc.edges).filter((e) => e.id.startsWith('d_'));
  assert.equal(edges.length, 2);
  assert.ok(edges.every((e) => doc.nodes[e.from.node] && doc.nodes[e.to.node]));
  // a diagram document is accepted as well, and a slide without either is a spec error
  const again = buildDeck([{ layout: 'diagram', title: 'Doc', diagram: { nodes: doc.nodes, edges: {} } }]);
  assert.ok(Object.keys(again.file.pages[0].doc.nodes).some((id) => id.startsWith('d_d_')));
  assert.throws(() => buildDeck([{ layout: 'diagram', title: 'x' }]), /needs "mermaid"/);
  const bad = buildDeck([{ layout: 'diagram', title: 'x', mermaid: '%% only a comment' }]);
  assert.ok(bad.issues.some((i) => i.code === 'SPEC' && /mermaid/.test(i.message)));
});

test('diagram layout: an embedded connector routes around the boxes between its ends (slides export with smart routing off)', () => {
  const src = 'flowchart LR\n  A[Checkout API] --> B[(Event platform)]\n  C[Orders service] --> B\n  B --> D[Payments consumer]\n  B --> E[Notifications consumer]\n  B --> F[Inventory consumer]\n  D --> G[(Payments DB)]\n  F --> H[(Inventory DB)]\n  B -. large payloads .-> I[(Object storage)]';
  const doc = buildDeck([{ layout: 'diagram', title: 'Flow', mermaid: src, points: ['One', 'Two'] }], { theme: 'midnight' }).file.pages[0].doc;
  assert.equal(doc.exportOptions.smartRoute, false);
  const boxes = Object.values(doc.nodes).filter((n) => n.id.startsWith('d_'));
  const edges = Object.values(doc.edges).filter((e) => e.id.startsWith('d_'));
  assert.ok(edges.every((e) => e.routing === 'smart'), 'free connectors ask for smart routing themselves');
  const obstacles = Object.values(doc.nodes);
  for (const e of edges) {
    const pts = routeEdge(e, doc.nodes, { obstacles, avoid: false, edges }).points;
    for (const n of boxes) {
      if (n.id === e.from.node || n.id === e.to.node) continue;
      assert.ok(pathIsClear(pts, [{ x: n.x, y: n.y, w: n.w, h: n.h }]), `${e.id} crosses ${n.text}`);
    }
  }
});

test('chart slides: the first series colours of every theme are distinguishable', () => {
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  for (const theme of THEME_IDS) {
    const doc = buildDeck([{ layout: 'chart', title: 'Two lines', chart: { type: 'line', data: { categories: ['a', 'b'], series: [{ name: 'x', values: [1, 2] }, { name: 'y', values: [2, 1] }, { name: 'z', values: [3, 3] }] } } }], { theme }).file.pages[0].doc;
    const pal = Object.values(doc.nodes).find((n) => n.kind === 'chart').chart.palette;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const d = Math.hypot(...rgb(pal[i]).map((v, k) => v - rgb(pal[j])[k]));
      assert.ok(d >= 60, `${theme}: series ${i + 1} ${pal[i]} and ${j + 1} ${pal[j]} look alike (${Math.round(d)})`);
    }
  }
});

test('new layouts report what does not fit or does not exist', () => {
  const road = buildDeck([{ layout: 'roadmap', title: 'r', phases: ['Now'], lanes: ['A'], items: [{ lane: 'B', phase: 'Now', title: 'x' }] }]);
  assert.ok(road.issues.some((i) => i.code === 'SPEC' && /lane or phase/.test(i.message)));
  const long = buildDeck([{ layout: 'tradeoff', title: 't', pros: Array(12).fill('word '.repeat(30)), cons: ['c'] }]);
  assert.ok(long.issues.some((i) => i.code === 'OVERFLOW'));
  const many = buildDeck([{ layout: 'bullets', title: 'b', points: Array(20).fill('word '.repeat(25)) }]);
  assert.ok(many.issues.some((i) => i.code === 'OVERFLOW'));
  assert.throws(() => buildDeck([{ layout: 'metric', title: 'm', value: '9' }]), /needs "label"/);
});

for (const theme of THEME_IDS) {
  test(`slide assets in ${theme}: badge, callout, progress, divider, avatar and chip lint clean`, () => {
    const issues = [];
    const page = new Page({ theme: THEMES[theme], pageNo: 1, issues }, 'assets', false);
    const k = new Kit(page);
    k.chrome('Assets', 'Every asset helper on one slide');
    let x = 64;
    for (const [label, c] of [['On track', 'green'], ['At risk', 'amber'], ['Blocked', 'red']]) x += k.badge(x, 170, label, c) + 12;
    k.callout(64, 214, 560, 120, { title: 'Heads up', body: 'The callout carries a title, a body and an icon.', kind: 'warning' });
    k.callout(656, 214, 560, 120, { title: 'Done', body: 'Success, info and danger use their own colour.', kind: 'success' });
    k.progress(64, 360, 560, 72, { label: 'Migration' });
    k.progress(656, 360, 560, 30, { label: 'Training', color: 'violet' });
    k.divider(64, 440, 1152, 'Section');
    k.avatar(64, 470, 56, 'Ada Lin', 'accent');
    k.chip(140, 484, 'rocket', 'Launch', 'accent');
    k.iconTile(300, 478, 'shield', 'teal');
    issues.push(...lintPage(page, 1));
    assert.deepEqual(issues, []);
    assert.ok(Object.keys(page.nodes).length > 30);
  });
}
