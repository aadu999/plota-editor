/**
 * The A9 document figure kit.
 *
 * Three things are pinned here:
 *  1. every primitive's geometry, against the numbers measured off the printed
 *     1050 px page (see `scratch/figdiff/README.md`);
 *  2. that every ornament a `decor()` draws carries explicit paint, because the
 *     canvas and the exporter wrap the fragment in different groups and
 *     anything inherited is a pixel-for-pixel divergence waiting to happen;
 *  3. that every kit style routes its label through the shared `labelGeometry`
 *     pass, which is the only way the two renderers can agree.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { SHAPES, shapePath, shapeInset, defaultSize } from '../src/engine/shapes.ts';
import { THEME } from '../src/engine/theme.ts';
import {
  FIG, FIG_ACCENTS, FIG_INK, FIGKIT_KINDS, FIGKIT_SHAPES,
  bannerGeometry, chevronGeometry, defaultFigTable, figTableGeometry, figTableHeight,
  figTextWidth, figWrap, planeCardSlots, planeGeometry, readFigTable, stepCellGeometry,
  stepCellHeightOf, phaseCardGeometry, phaseCardHeight, readCellTag, cellPlainText,
} from '../src/stencils/figkit.ts';
import { indexDoc, clearNodeIndex } from '../src/stencils/nodeContext.ts';
import { labelGeometry, autoFitMode } from '../src/style/labelGeometry.ts';
import { hasMarkup } from '../src/style/richText.ts';
import { textWidth, charAdvance } from '../src/style/interMetrics.ts';

const KIT_STYLE_KEYS = [...FIGKIT_KINDS, 'figSection', 'figPanel', 'figState', 'figRow', 'figCaseCard'];

// ───────────────────────────────────────────── registration
test('every kit primitive is a first-class shape with a theme style', () => {
  assert.ok(FIGKIT_KINDS.length >= 12, `only ${FIGKIT_KINDS.length} kit kinds`);
  for (const kind of FIGKIT_KINDS) {
    assert.ok(SHAPES[kind], `${kind} is not in the shape registry`);
    assert.ok(THEME.node[kind], `${kind} has no theme style — it would fall back to process`);
    const [w, h] = defaultSize(kind);
    assert.ok(w > 8 && h > 8, `${kind} has a silly default size`);
  }
  for (const key of KIT_STYLE_KEYS) {
    assert.ok(THEME.node[key], `theme style ${key} is missing`);
  }
});

// ───────────────────────────────────────────── the house metrics
test('the page grid matches the printed page', () => {
  assert.equal(FIG.PAGE_W, 1050);
  assert.equal(FIG.GUTTER, 34);
  assert.equal(FIG.BODY_W, 982);
  assert.equal(FIG.BODY_TOP, 26);
  assert.equal(FIG.PAGE_BOTTOM, 30);
  // four cards across the body column, 9 px apart, is the document's 230.25
  const slots = planeCardSlots({ x: 34, y: 131.19, w: 982, h: 128.19 }, 4);
  assert.equal(slots.length, 4);
  assert.ok(Math.abs(slots[0].w - 230.25) < 0.01, `card width ${slots[0].w}`);
  assert.ok(Math.abs(slots[0].x - 51) < 0.01, `first card x ${slots[0].x}`);
  assert.ok(Math.abs(slots[3].x - 768.75) < 0.01, `last card x ${slots[3].x}`);
});

test('plane geometry places the dot, label and tag where the document does', () => {
  const r = { x: 34, y: 131.19, w: 982, h: 128.19 };
  const g = planeGeometry(r);
  assert.ok(Math.abs(g.dot.cx - 55.5) < 0.01, `dot cx ${g.dot.cx}`);
  assert.equal(g.dot.r, 4.5);
  assert.ok(Math.abs(g.title.x - 69) < 0.01, `title x ${g.title.x}`);
  assert.ok(Math.abs(g.tag.x - 999) < 0.01, `tag x ${g.tag.x}`);
  assert.ok(Math.abs(g.cards.y - 173.19) < 0.01, `card band y ${g.cards.y}`);
  assert.ok(Math.abs(g.cards.h - 69.19) < 0.01, `card band height ${g.cards.h}`);
  // the label box is the header band, so a plane's own caption never lands on
  // the cards that live inside it
  const box = shapeInset('figPlane', r);
  assert.ok(box.y + box.h <= g.cards.y, 'plane label overlaps its card band');
});

test('banner geometry: kicker, title box and right-aligned pill', () => {
  const r = { x: 0, y: 0, w: 1050, h: 105.19 };
  const g = bannerGeometry(r, 'C2 — CONFIDENTIAL');
  assert.equal(g.kicker.x, 34);
  assert.equal(g.title.x, 34);
  assert.ok(Math.abs(g.badge.x + g.badge.w - (1050 - 34)) < 0.01, 'pill is not flush right');
  assert.equal(g.badge.h, 26);
  assert.ok(Math.abs(g.badge.y - 55.19) < 0.01, `pill y ${g.badge.y}`);
  // the printed pill is 146.31 px wide; the estimate must be within a couple of px
  assert.ok(Math.abs(g.badge.w - 146.31) < 6, `pill width ${g.badge.w}`);
  // the title never runs under the pill
  assert.ok(g.title.x + g.title.w <= g.badge.x, 'banner title overlaps the pill');
});

test('the chevron is a small centred glyph inside a full-width node', () => {
  const g = chevronGeometry({ x: 34, y: 266.38, w: 982, h: 15 });
  assert.ok(Math.abs(g.cx - 525) < 0.01);
  assert.ok(g.h > 3 && g.h <= 9, `chevron height ${g.h}`);
  assert.ok(g.w > g.h, 'the chevron should be wider than it is tall');
});

test('the step cell puts its number badge beside the head, on one baseline', () => {
  // measured off the printed page: a 245 px cell at 18/15/20 padding, the
  // badge 19 px tall at the cell's left padding and the head 8 px to its right
  const r = { x: 0, y: 0, w: 245, h: 137 };
  const bare = stepCellGeometry(r, { head: 'Source baseline', body: 'Body.' });
  const numbered = stepCellGeometry(r, { num: '1', head: 'Source baseline', body: 'Body.' });
  assert.equal(bare.badge.w, 0);
  assert.ok(numbered.badge.w > 12, 'badge has no width');
  assert.equal(numbered.badge.x, 15);
  assert.equal(numbered.badge.y, 18);
  assert.equal(numbered.badge.h, 19);
  // the head shares the badge's baseline — same top, indented past it
  assert.equal(numbered.head.y, numbered.badge.y, 'the head should not sit below the badge');
  assert.ok(Math.abs(numbered.head.x - (15 + numbered.badge.w + 8)) < 0.01,
    `head x ${numbered.head.x}`);
  assert.equal(bare.head.x, 15, 'an unnumbered cell has no indent');
  // and the body starts back at the cell's own left padding, below the head
  assert.equal(numbered.body.x, 15);
  assert.ok(numbered.body.y >= numbered.head.y + numbered.head.h, 'body overlaps the head');
  // the document's own 4-across cell: one head line, four body lines → 136.63
  const h = stepCellHeightOf(
    { num: '1', head: 'Source baseline', body: 'x '.repeat(60) }, 245);
  assert.ok(h >= 118, `min-height not honoured (${h})`);
});

test('a phase card stacks badge, title, location line, rule and evidence', () => {
  const c = {
    num: '01', title: 'Development', loc: 'Vendor controlled dev environment',
    body: 'Source revision, binary hash, signed release',
  };
  const g = phaseCardGeometry({ x: 34, y: 152.19, w: 155.33, h: 170.19 }, c);
  assert.ok(Math.abs(g.badge.y - (152.19 + 14)) < 0.01, `badge y ${g.badge.y}`);
  assert.ok(Math.abs(g.title.y - (152.19 + 39)) < 0.01, `title y ${g.title.y}`);
  assert.ok(g.title.h >= 44, 'the title block has a minimum height so the rules line up');
  assert.ok(g.loc.y > g.title.y + g.title.h, 'location line sits under the title');
  assert.ok(g.rule.y > g.loc.y, 'the dashed rule sits under the location line');
  assert.ok(g.evidence.y > g.rule.y, 'evidence sits under the rule');
  assert.ok(Math.abs(phaseCardHeight(c, 155.33) - 170.19) < 8,
    `phase card height ${phaseCardHeight(c, 155.33)}`);
});

test('a table cell may be a coloured tag instead of prose', () => {
  assert.equal(readCellTag('plain text'), null);
  assert.equal(readCellTag('[nope] x'), null);
  assert.deepEqual(readCellTag('[req] REQUIRED — MECHANISM TBD'),
    { tone: 'req', text: 'REQUIRED — MECHANISM TBD' });
  assert.equal(cellPlainText('[out] D-01'), 'D-01');
  assert.equal(cellPlainText('plain'), 'plain');
});

// ───────────────────────────────────────────── palette
test('the accent palette is the document palette', () => {
  assert.deepEqual(Object.keys(FIG_ACCENTS).sort(),
    ['amber', 'blue', 'green', 'red', 'slate', 'teal', 'violet']);
  assert.equal(FIG_ACCENTS.blue.ink, '#0F4C81');
  assert.equal(FIG_ACCENTS.blue.bg, '#EAF2F9');
  assert.equal(FIG_ACCENTS.blue.border, '#CFE0EF');
  assert.equal(FIG_ACCENTS.amber.ink, '#B45309');
  assert.equal(FIG_ACCENTS.violet.bg, '#F5F1FE');
  assert.equal(FIG_INK.navy, '#0B1F3A');
  assert.equal(FIG_INK.page, '#FBFCFE');
  for (const a of Object.values(FIG_ACCENTS)) {
    for (const c of [a.ink, a.bg, a.border, a.body, a.calloutBg]) {
      assert.match(c, /^#[0-9A-F]{6}$/i);
    }
  }
});

// ───────────────────────────────────────────── metrics
test('text measurement uses the real Inter advances', () => {
  // a space is a quarter em in Inter, not the 0.552 the old average charged
  assert.ok(charAdvance(' ', false) < 0.3, 'space is still being over-charged');
  assert.ok(charAdvance('m', false) > charAdvance('i', false) * 2, 'no per-character variation');
  assert.ok(charAdvance('A', true) > charAdvance('a', true), 'caps should be wider');
  // the printed confidentiality pill is 120.3 px of text at 10 px / 700 / 1.2 ls
  const w = figTextWidth('C2 — CONFIDENTIAL', 10, 700, 1.2);
  assert.ok(Math.abs(w - 120.31) < 8, `pill text measured ${w}`);
  assert.equal(figTextWidth('', 12, 400), 0);
  assert.ok(textWidth('AAA', 10, false) > textWidth('iii', 10, false));
});

test('figWrap breaks lines the way the card was designed for', () => {
  const inner = 204.25;              // a plane card's text column
  const one = figWrap('Sensors & Interfaces', inner, FIG.CARD_TITLE_SIZE, 700);
  assert.equal(one.length, 1);
  const two = figWrap('CAN HS, sensor inputs, cabin equipment telemetry acquisition',
    inner, FIG.CARD_BODY_SIZE, 400);
  assert.equal(two.length, 2);
  assert.deepEqual(figWrap('a\nb', 500, 10, 400), ['a', 'b'], 'hard newlines survive');
});

// ───────────────────────────────────────────── table
test('the zebra table lays rows out from their wrapped content', () => {
  const m = readFigTable({
    meta: {
      figTable: {
        cols: 3, colW: [0.2, 0.5, 0.3],
        header: ['Gate', 'Pass condition', 'Failure disposition'],
        rows: [
          ['BOM / configuration', 'Consumed parts and revisions match the released configuration.', 'Stop unit or lot.'],
          ['Workmanship', 'Inspection and all required tests pass.', 'Rework or scrap.'],
        ],
        keyColumn: true,
      },
    },
  });
  assert.equal(m.cols, 3);
  assert.ok(Math.abs(m.colW.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  const r = { x: 34, y: 100, w: 982, h: 200 };
  const g = figTableGeometry(r, m);
  assert.equal(g.xs.length, 4);
  assert.equal(g.xs[0], 34);
  assert.equal(g.xs[3], 1016);
  assert.equal(g.ys.length, 3);
  assert.ok(g.ys[0] > r.y, 'body starts below the header band');
  for (let i = 1; i < g.ys.length; i++) assert.ok(g.ys[i] > g.ys[i - 1], 'rows must advance');
  assert.ok(Math.abs(figTableHeight(982, m) - g.height) < 1e-6);
  // a broken model never throws and never produces NaN
  const bad = readFigTable({ meta: { figTable: { cols: 'x', rows: 'nope' } } });
  assert.ok(bad.cols >= 1);
  assert.ok(Number.isFinite(figTableHeight(400, bad)));
  assert.ok(Number.isFinite(figTableHeight(400, defaultFigTable())));
});

// ───────────────────────────────────────────── decor discipline
const SIZES = [
  { name: 'small', r: { x: 12, y: 20, w: 180, h: 60 } },
  { name: 'page', r: { x: 34, y: 131.19, w: 982, h: 128.19 } },
  { name: 'tiny', r: { x: -40, y: -12, w: 26, h: 14 } },
];

const sampleNode = (kind) => ({
  id: `n_${kind}`, kind, x: 34, y: 131.19, w: 982, h: 128.19,
  text: 'Sample label', body: 'Sample body copy for the primitive.',
  styleKey: kind,
  style: { fill: '#EAF2F9', stroke: '#CFE0EF', color: '#0F4C81' },
  meta: {
    figTag: 'Aircraft-installed device', figKicker: 'Kicker', figBadge: 'C2 — CONFIDENTIAL',
    figNum: '03',
    figTable: { cols: 2, colW: [0.4, 0.6], header: ['A', 'B'], rows: [['one', 'two']], keyColumn: true },
  },
});

test('every kit decoration paints explicitly and never inherits', () => {
  for (const kind of FIGKIT_KINDS) {
    const def = FIGKIT_SHAPES[kind];
    if (!def.decor) continue;
    const n = sampleNode(kind);
    indexDoc({ nodes: { [n.id]: n } });
    const frag = def.decor({ x: n.x, y: n.y, w: n.w, h: n.h });
    clearNodeIndex();
    if (!frag) continue;
    assert.ok(!/NaN|Infinity|undefined/.test(frag), `${kind}: bad number in decor`);
    assert.equal((frag.match(/</g) ?? []).length, (frag.match(/>/g) ?? []).length,
      `${kind}: unbalanced decor markup`);
    // no `currentColor`: the two renderers set `color` from different places
    assert.ok(!frag.includes('currentColor'), `${kind}: decor relies on currentColor`);
    // every painted element states its own fill and stroke. Clip paths are not
    // painted at all, so their geometry is exempt.
    const painted = frag.replace(/<clipPath[\s\S]*?<\/clipPath>/g, '');
    for (const el of painted.matchAll(/<(rect|circle|path|text)\b([^>]*)>/g)) {
      const attrs = el[2];
      assert.match(attrs, /\bfill="/, `${kind}: <${el[1]}> in decor has no explicit fill`);
      if (el[1] !== 'circle' || !/fill="url\(/.test(attrs)) {
        assert.match(attrs, /\bstroke="|\bstroke-width="/, `${kind}: <${el[1]}> has no explicit stroke`);
      }
    }
    // every <text> pins its own family, size and weight
    for (const t of painted.matchAll(/<text\b([^>]*)>/g)) {
      assert.match(t[1], /font-family="/, `${kind}: decor text has no font-family`);
      assert.match(t[1], /font-size="/, `${kind}: decor text has no font-size`);
      assert.match(t[1], /font-weight="/, `${kind}: decor text has no font-weight`);
    }
  }
});

test('kit shapes survive any rectangle', () => {
  for (const { name, r } of SIZES) {
    for (const kind of FIGKIT_KINDS) {
      const d = shapePath(kind, r);
      assert.ok(d.length > 4, `${kind}: empty path at ${name}`);
      assert.ok(!/NaN|Infinity|undefined/.test(d), `${kind}: bad path number at ${name}`);
      const box = shapeInset(kind, r);
      for (const k of ['x', 'y', 'w', 'h']) {
        assert.ok(Number.isFinite(box[k]), `${kind}: inset.${k} is not finite at ${name}`);
      }
      const def = FIGKIT_SHAPES[kind];
      if (!def.decor) continue;
      const frag = def.decor(r);       // no node in the index — must not throw
      assert.equal(typeof frag, 'string');
      assert.ok(!/NaN|Infinity|undefined/.test(frag), `${kind}: bad decor number at ${name}`);
    }
  }
});

// ───────────────────────────────────────────── renderer agreement
/**
 * The predicate `exportSvg.needsRichLabel` applies. When it is false the
 * exporter takes its own legacy wrap while the canvas always uses
 * `labelGeometry` — so for the kit it has to be true everywhere.
 */
function needsRichLabel(node, st) {
  return (st.labelPlacement ?? 'inside') !== 'inside'
    || autoFitMode(st) !== 'off'
    || (st.textCase !== undefined && st.textCase !== 'none')
    || st.lineHeight !== undefined
    || st.letterSpacing !== undefined
    || /\n/.test(node.text ?? '') || /\n/.test(node.body ?? '')
    || hasMarkup(node.text) || hasMarkup(node.body);
}

test('every kit style takes the shared label path, so canvas and export agree', () => {
  for (const key of KIT_STYLE_KEYS) {
    const st = THEME.node[key];
    const kind = FIGKIT_SHAPES[key] ? key
      : key === 'figCaseCard' ? 'figPhaseCard'
        : key === 'figState' || key === 'figPanel' ? 'card' : 'text';
    const node = { id: 'x', kind, x: 0, y: 0, w: 300, h: 90, text: 'Title', body: 'Body' };
    assert.ok(needsRichLabel(node, st),
      `${key} would fall through to the exporter's legacy wrap — canvas and export can drift`);
  }
});

test('labelGeometry keeps a kit label inside its own shape', () => {
  for (const kind of FIGKIT_KINDS) {
    // these hang their caption outside the shape by design
    if (['figChevron', 'figTable', 'figFlow', 'figLifeline', 'figArrow'].includes(kind)) continue;
    const st = THEME.node[kind];
    const node = {
      kind, x: 40, y: 60, w: 320, h: 96,
      text: 'A reasonably long primary label',
      body: 'And a secondary line of body copy under it.',
    };
    const G = labelGeometry(node, st, { canvasBg: FIG_INK.page });
    assert.ok(Number.isFinite(G.titleY) && Number.isFinite(G.bodyY), `${kind}: non-finite baseline`);
    assert.ok(G.tx >= node.x - 1 && G.tx <= node.x + node.w + 1, `${kind}: label anchored off the node`);
    assert.ok(G.titleY >= node.y, `${kind}: title baseline above the node`);
  }
});
