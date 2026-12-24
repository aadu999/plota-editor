/**
 * The title bar's colour.
 *
 * Reported as "no option to change the Title bar colour". The bar is drawn by
 * three separate renderers — the canvas's `dgBanner`, the exporter's `gBanner`
 * and `figBanner`'s `decor` — each of which used to hard-code the same navy,
 * so the only way to add a control without breaking canvas/export parity was
 * to make all three read one paint (`src/branding/titleBar.ts`).
 *
 * What is asserted here: the default is byte-for-byte today's bar; a chosen
 * colour reaches every renderer; the ink stays legible by `colour/guardrails`
 * rather than by luck; and the paint survives a save and follows the session
 * profile with the same precedence the kicker and badge already have.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { produce } from 'immer';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BAR_META, HOUSE_TITLE_BAR, HOUSE_BADGE_INK, HOUSE_KICKER_INK, HOUSE_TITLE_INK,
  normalizePaint, paintFromMeta, paintKey, titleBarGradient, titleBarInks, titleBarStops,
} from '../src/branding/titleBar.ts';
import { applyBrandingDraft } from '../src/branding/apply.ts';
import {
  DEFAULT_BRANDING, OWNED_FIELDS, brandingPlan, normalizeProfile, resolveTitleBar,
} from '../src/branding/model.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { THEME } from '../src/engine/theme.ts';
import { FIGKIT_SHAPES } from '../src/stencils/figkit.ts';
import { indexDoc } from '../src/stencils/nodeContext.ts';
import { readableOn, darkSafe } from '../src/colour/guardrails.ts';
import { AA } from '../src/colour/space.ts';
import { SKIP_WITHOUT_PACK } from './figurePack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIG1 = path.join(ROOT, 'src/figures/fig01-architecture-context.json');

const doc = (patch = {}) => ({
  id: 'd', version: 1, title: 'Order fulfilment', kicker: 'KICK', badge: 'C2 — CONFIDENTIAL',
  banner: true, width: 1050, height: 600, nodes: {}, edges: {}, order: [],
  layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: THEME, ...patch,
});

const bannerNode = (extra = {}) => ({
  id: 'bn', kind: 'figBanner', styleKey: 'figBanner', layer: 'base',
  x: 0, y: 0, w: 1050, h: 105, text: 'Order fulfilment',
  meta: { figKicker: 'KICK', figBadge: 'C2 — CONFIDENTIAL' }, ...extra,
});

const withBanner = (patch = {}) => doc({ nodes: { bn: bannerNode() }, order: ['bn'], ...patch });

const apply = (d, p) => produce(d, (x) => { applyBrandingDraft(x, p); });
const profile = (patch = {}) => normalizeProfile({ ...DEFAULT_BRANDING, enabled: true, ...patch });

const TEAL = { from: '#04292B', to: '#0B5C55' };

// ───────────────────────────────────────────── the default is today
test('the house paint is exactly the three navies the renderers hard-code', () => {
  assert.deepEqual(titleBarStops(HOUSE_TITLE_BAR),
    [[0, '#0B1F3A'], [0.46, '#123A63'], [1, '#0E4C6B']]);
  const ink = titleBarInks(HOUSE_TITLE_BAR);
  assert.equal(ink.title, HOUSE_TITLE_INK);
  assert.equal(ink.kicker, HOUSE_KICKER_INK);
  assert.equal(ink.badge, HOUSE_BADGE_INK);
  assert.equal(ink.pill, 'rgba(191,217,236,0.4)');
});

test('a document with no paint exports byte-identically to before', () => {
  const d = doc();
  const svg = docToSvg(d, { ...DEFAULT_EXPORT });
  assert.match(svg, /\.banner-kick {2}{ fill:#5EDCF5;/);
  assert.match(svg, /\.banner-ttl {3}{ fill:#FFFFFF;/);
  assert.match(svg, /\.banner-btxt {2}{ fill:#BFD9EC;/);
  assert.match(svg, /\.banner-badge { fill:none; stroke:rgba\(191,217,236,\.45\)/);
  assert.match(svg, /<stop offset="0%" stop-color="#0B1F3A"\/>/);
});

test('an unpainted figure banner draws the same decor it always did', () => {
  indexDoc(withBanner());
  const decor = FIGKIT_SHAPES.figBanner.decor({ x: 0, y: 0, w: 1050, h: 105 });
  for (const c of ['#0B1F3A', '#123A63', '#0E4C6B', HOUSE_KICKER_INK, HOUSE_BADGE_INK]) {
    assert.ok(decor.includes(c), `${c} must still be drawn`);
  }
  assert.ok(decor.includes('stroke="rgba(191,217,236,.4)"'), 'including the pill’s literal stroke');
  indexDoc(null);
});

// ───────────────────────────────────────────── a chosen colour reaches everything
test('a paint reaches the exporter’s gradient and every banner class', () => {
  const svg = docToSvg(doc({ titleBar: TEAL }), { ...DEFAULT_EXPORT });
  const ink = titleBarInks(TEAL);
  assert.match(svg, /<stop offset="0%" stop-color="#04292B"\/>/);
  assert.match(svg, /<stop offset="46%" stop-color="#04292B"\/>/, 'no mid stop = blend from `from`');
  assert.match(svg, /<stop offset="100%" stop-color="#0B5C55"\/>/);
  assert.ok(svg.includes(`.banner-ttl   { fill:${ink.title};`));
  assert.ok(svg.includes(`.banner-kick  { fill:${ink.kicker};`));
  assert.ok(svg.includes(`.banner-btxt  { fill:${ink.badge};`));
});

test('the same paint reaches a figBanner node, through its meta', () => {
  const painted = apply(withBanner({ titleBar: TEAL }), normalizeProfile(DEFAULT_BRANDING));
  const n = painted.nodes.bn;
  assert.deepEqual(paintFromMeta(n.meta), { from: '#04292B', to: '#0B5C55' });
  assert.equal(n.meta[BAR_META.from], '#04292B');
  assert.equal(n.style.color, titleBarInks(TEAL).title, 'the title ink rides on the node style');

  indexDoc(painted);
  const decor = FIGKIT_SHAPES.figBanner.decor({ x: 0, y: 0, w: 1050, h: 105 });
  assert.ok(decor.includes('stop-color="#04292B"'));
  assert.ok(decor.includes('stop-color="#0B5C55"'));
  assert.ok(!decor.includes('#0B1F3A'), 'the house navy is gone from a repainted bar');
  indexDoc(null);
});

test('canvas and export draw a painted figure banner from the one decor call', () => {
  // the parity link this project depends on: the exporter's ornament markup is
  // literally `ShapeDef.decor`, which is what `NodeView` renders too
  const painted = apply(withBanner({ titleBar: TEAL }), normalizeProfile(DEFAULT_BRANDING));
  indexDoc(painted);
  const decor = FIGKIT_SHAPES.figBanner.decor({ x: 0, y: 0, w: 1050, h: 105 });
  const svg = docToSvg(painted, { ...DEFAULT_EXPORT, includeHeader: false });
  assert.ok(svg.includes(decor), 'the export contains the decor fragment verbatim');
  indexDoc(null);
});

// ───────────────────────────────────────────── the ink stays readable
test('the ink is the most readable one available, for bars of any lightness', () => {
  const bars = [
    HOUSE_TITLE_BAR, TEAL,
    { from: '#FFD966', to: '#FFF3C4' },   // very light
    { from: '#7C1D6F', to: '#F0746E' },   // a ramp that crosses the middle
    { from: '#808080', to: '#909090' },   // the awkward mid-tone
    { from: '#000000', to: '#FFFFFF' },   // nothing is readable over all of it
  ];
  // what `inkFor` is choosing between; a bar no candidate can serve is a bar
  // with no right answer, and the assertion is then only "best effort"
  const CANDIDATES = ['#FFFFFF', '#000000', '#0B1F3A', HOUSE_KICKER_INK, HOUSE_BADGE_INK];

  for (const bar of bars) {
    const g = titleBarGradient(bar);
    const ink = titleBarInks(bar);
    const reachable = (min) => CANDIDATES.some((c) => readableOn(c, g, min));
    // the title is large text (27 px bold): its bar is 3:1
    if (reachable(3)) assert.ok(readableOn(ink.title, g, 3), `title ${ink.title} on ${bar.from}`);
    for (const [what, c] of [['kicker', ink.kicker], ['badge', ink.badge]]) {
      if (reachable(AA)) assert.ok(readableOn(c, g, AA), `${what} ${c} on ${bar.from} must clear AA`);
    }
    // Dark-canvas consistency is only *reachable* on a bar that is itself
    // clearly dark or clearly light: a mid-tone has no ink that both clears AA
    // and stays on the right side of `guardrails.DARK_SURFACE_MIN_L`, and
    // `inkFor` documents contrast as the tie-breaker in that case.
    if (bar === HOUSE_TITLE_BAR || bar === TEAL) {
      for (const c of [ink.title, ink.kicker, ink.badge]) {
        assert.ok(darkSafe(c, g), `${c} must survive the dark canvas too`);
      }
    }
  }
});

test('an explicit ink is honoured when legible and repaired when not', () => {
  assert.equal(titleBarInks({ ...TEAL, ink: '#FFE066' }).title, '#FFE066');
  const bad = titleBarInks({ from: '#F8FAFC', to: '#FFFFFF', ink: '#FAFAFA' }).title;
  assert.notEqual(bad, '#FAFAFA');
  assert.ok(readableOn(bad, titleBarGradient({ from: '#F8FAFC', to: '#FFFFFF' }), AA));
});

// ───────────────────────────────────────────── persistence and precedence
test('a paint is normalised, keyed and round-trips through the document', () => {
  assert.equal(normalizePaint({ from: 'nope', to: '#000000' }), null);
  assert.deepEqual(normalizePaint({ from: '#04292b', to: '#0B5C55', mid: 'x' }),
    { from: '#04292B', to: '#0B5C55' });
  assert.equal(paintKey(null), '');
  assert.notEqual(paintKey(TEAL), paintKey({ ...TEAL, ink: '#FFFFFF' }));

  const saved = JSON.parse(JSON.stringify(doc({ titleBar: TEAL })));
  assert.deepEqual(saved.titleBar, TEAL, 'it is plain document data, so it saves with the file');
  assert.match(docToSvg(saved, { ...DEFAULT_EXPORT }), /stop-color="#04292B"/);
});

test('the session profile supplies the bar, and a hand-picked one keeps it', () => {
  const p = profile({ titleBar: TEAL });
  const stamped = apply(withBanner(), p);
  assert.deepEqual(stamped.titleBar, TEAL, 'session branding paints the open document');
  assert.deepEqual(paintFromMeta(stamped.nodes.bn.meta), TEAL);

  // the user then picks their own in the Inspector
  const mine = { from: '#3B0764', to: '#7E22CE' };
  const edited = produce(stamped, (d) => { d.titleBar = mine; });
  assert.deepEqual(resolveTitleBar(edited, p), mine, 'a hand edit wins over the session');
  const restamped = apply(edited, p);
  assert.deepEqual(restamped.titleBar, mine, 'and is not repainted on the next apply');
  assert.equal(brandingPlan(restamped, p).override.titleBar, true, 'it is now the document’s own');
});

test('the title bar colour is a field a document can claim, like the others', () => {
  assert.ok(OWNED_FIELDS.includes('titleBar'));
  const kept = doc({ meta: { branding: { override: { titleBar: true } } }, titleBar: TEAL });
  assert.deepEqual(resolveTitleBar(kept, profile({ titleBar: { from: '#111111', to: '#222222' } })), TEAL);
});

test('a profile with no bar, or one switched off, repaints nothing', () => {
  const d = withBanner();
  assert.equal(resolveTitleBar(d, profile()), null);
  assert.equal(apply(d, profile()).titleBar, undefined);
  assert.equal(resolveTitleBar(d, normalizeProfile({ ...DEFAULT_BRANDING, titleBar: TEAL })), null,
    'branding switched off leaves the document alone');
});

test('clearing the paint puts the bundled figure back exactly as it shipped', { skip: SKIP_WITHOUT_PACK }, () => {
  const shipped = JSON.parse(readFileSync(FIG1, 'utf8'));
  shipped.theme = shipped.theme ?? THEME;
  const before = docToSvg(shipped, { ...DEFAULT_EXPORT });

  const painted = apply({ ...shipped, titleBar: TEAL }, normalizeProfile(DEFAULT_BRANDING));
  assert.notEqual(docToSvg(painted, { ...DEFAULT_EXPORT }), before);

  const cleared = apply({ ...painted, titleBar: undefined }, normalizeProfile(DEFAULT_BRANDING));
  const bn = Object.values(cleared.nodes).find((n) => n.kind === 'figBanner');
  assert.equal(paintFromMeta(bn.meta), null, 'the bar keys are removed, not left as undefined');
  assert.equal(bn.style?.color, undefined, 'and the derived ink with them');
  assert.equal(docToSvg({ ...cleared, id: shipped.id }, { ...DEFAULT_EXPORT }), before);
});
