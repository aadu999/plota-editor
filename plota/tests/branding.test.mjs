/**
 * Session branding: the precedence rules, as pure functions.
 *
 * The whole point of `src/branding/model.ts` is that "which value wins" is
 * decidable without a store, a canvas or a browser. These tests hold it to
 * that, and above all they hold it to the one rule the user asked for by name:
 * changing the branding must never rename anybody's diagram.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { produce } from 'immer';

import {
  BANNER_H, BRAND_FIELDS, DEFAULT_BRANDING, LOGO_NODE_ID,
  badgeTop, badgeWidth, brandingPlan, docBrandState, docLogoOf, logoKey, logoRect,
  manualEdits, normalizeProfile, resolveBranding,
} from '../src/branding/model.ts';
import { applyBrandingDraft } from '../src/branding/apply.ts';
import { THEME } from '../src/engine/theme.ts';
import { DEFAULT_EXPORT } from '../src/engine/types.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SVG = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><rect width="300" height="100"/></svg>',
).toString('base64');

const doc = (over = {}) => ({
  id: 'd1', version: 1, title: 'Order fulfilment', banner: true,
  kicker: 'ORIGINAL KICKER', badge: 'C2 — CONFIDENTIAL',
  width: 1400, height: 900,
  nodes: {}, edges: {}, order: [],
  layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: THEME, exportOptions: { ...DEFAULT_EXPORT },
  ...over,
});

const profile = (over = {}) => normalizeProfile({
  ...DEFAULT_BRANDING, enabled: true,
  kicker: 'ACME GROUP — PLATFORM', badge: 'INTERNAL', showBanner: true,
  ...over,
});

const apply = (d, p) => produce(d, (draft) => { applyBrandingDraft(draft, p); });

// ───────────────────────────────────────────── normalisation
test('a profile is coerced out of anything', () => {
  assert.deepEqual(normalizeProfile(null), DEFAULT_BRANDING);
  assert.deepEqual(normalizeProfile('nope'), DEFAULT_BRANDING);
  const p = normalizeProfile({ enabled: 'yes', kicker: 7, logoHeight: 9999, logoPlacement: 'moon' });
  assert.equal(p.enabled, false, 'a non-boolean is not truthy-coerced');
  assert.equal(p.kicker, '');
  assert.equal(p.logoHeight, 200, 'clamped to LOGO_MAX_H');
  assert.equal(p.logoPlacement, 'banner', 'an unknown placement falls back');
  assert.equal(normalizeProfile({ logo: { src: '' } }).logo, null, 'a logo needs a src');
  const withLogo = normalizeProfile({ logo: { src: PNG } });
  assert.equal(withLogo.logo.w > 0 && withLogo.logo.h > 0, true, 'a logo always has a size');
});

// ───────────────────────────────────────────── the headline rule
test('branding never renames the diagram', () => {
  const before = doc({ title: 'Order fulfilment' });
  const p = profile({ kicker: 'ACME', badge: 'SECRET' });
  assert.equal(resolveBranding(before, p).title, 'Order fulfilment');
  const after = apply(before, p);
  assert.equal(after.title, 'Order fulfilment');
  // and again for a document whose title happens to look like a kicker
  const odd = apply(doc({ title: 'ACME GROUP — PLATFORM' }), p);
  assert.equal(odd.title, 'ACME GROUP — PLATFORM');
});

test('every field of every plan leaves the title alone', () => {
  for (const field of BRAND_FIELDS) {
    const d = doc({ meta: { branding: { override: { [field]: true } } } });
    const out = apply(d, profile({ logo: { src: SVG, w: 300, h: 100 } }));
    assert.equal(out.title, d.title, `override on ${field} must not touch the title`);
  }
});

// ───────────────────────────────────────────── precedence
test('an enabled profile supplies kicker, badge and title bar', () => {
  const out = apply(doc(), profile());
  assert.equal(out.kicker, 'ACME GROUP — PLATFORM');
  assert.equal(out.badge, 'INTERNAL');
  assert.equal(out.banner, true);
  const r = resolveBranding(out, profile());
  assert.deepEqual(r.source, { kicker: 'session', badge: 'session', banner: 'session', logo: 'session' });
});

test('a disabled profile touches nothing at all', () => {
  const d = doc();
  const p = profile({ enabled: false });
  assert.equal(brandingPlan(d, p).changed, false);
  const out = apply(d, p);
  assert.equal(out, d, 'no immer patch is produced');
  assert.equal(resolveBranding(d, p).kicker, 'ORIGINAL KICKER');
});

test('an explicit per-document override keeps the document’s own value', () => {
  const d = doc({ meta: { branding: { override: { kicker: true } } } });
  const p = profile();
  const r = resolveBranding(d, p);
  assert.equal(r.kicker, 'ORIGINAL KICKER', 'the document keeps its kicker');
  assert.equal(r.badge, 'INTERNAL', 'but not its badge');
  assert.equal(r.source.kicker, 'document');
  assert.equal(r.source.badge, 'session');
  const out = apply(d, p);
  assert.equal(out.kicker, 'ORIGINAL KICKER');
  assert.equal(out.badge, 'INTERNAL');
});

test('the title bar can be switched off session-wide, and kept on per document', () => {
  const off = profile({ showBanner: false });
  assert.equal(apply(doc(), off).banner, false);
  const kept = apply(doc({ meta: { branding: { override: { banner: true } } } }), off);
  assert.equal(kept.banner, true);
});

// ───────────────────────────────────────────── hand edits
test('a hand-edited kicker is detected and never overwritten again', () => {
  const p = profile();
  const stamped = apply(doc(), p);
  assert.equal(manualEdits(stamped).length, 0, 'a freshly stamped document has no hand edits');

  // the Inspector writes doc.kicker directly and knows nothing about branding
  const edited = produce(stamped, (d) => { d.kicker = 'MY OWN LINE'; });
  assert.deepEqual(manualEdits(edited), ['kicker']);

  const after = apply(edited, p);
  assert.equal(after.kicker, 'MY OWN LINE', 'the hand edit survives the apply that finds it');
  assert.equal(docBrandState(after).override.kicker, true, 'and is promoted to an override');

  // a later branding change still leaves it alone, but moves the badge
  const after2 = apply(after, profile({ kicker: 'NEW HOUSE LINE', badge: 'PUBLIC' }));
  assert.equal(after2.kicker, 'MY OWN LINE');
  assert.equal(after2.badge, 'PUBLIC');
});

test('a hand-edited badge and a hand-switched bar are detected too', () => {
  const p = profile();
  const stamped = apply(doc(), p);
  const edited = produce(stamped, (d) => { d.badge = 'C4 — SECRET'; d.banner = false; });
  assert.deepEqual(manualEdits(edited).sort(), ['badge', 'banner']);
  const after = apply(edited, p);
  assert.equal(after.badge, 'C4 — SECRET');
  assert.equal(after.banner, false);
});

// ───────────────────────────────────────────── idempotency
test('applying twice changes nothing the second time', () => {
  const p = profile({ logo: { src: SVG, w: 300, h: 100 } });
  const once = apply(doc(), p);
  assert.equal(brandingPlan(once, p).changed, false);
  const twice = apply(once, p);
  assert.equal(twice, once, 'the second apply produces no patch');
});

// ───────────────────────────────────────────── the logo
test('the logo keeps its aspect ratio and clears the badge pill', () => {
  const p = profile({ logo: { src: SVG, w: 300, h: 100 }, logoHeight: 40 });
  const out = apply(doc(), p);
  const n = out.nodes[LOGO_NODE_ID];
  assert.ok(n, 'a managed logo node exists');
  assert.equal(n.kind, 'image');
  assert.equal(n.h, 40);
  assert.equal(n.w, 120, '300×100 at 40px tall is 120px wide');
  assert.equal(n.image.fit, 'contain', 'contain is what stops it stretching');
  assert.equal(n.y, (BANNER_H - 40) / 2, 'centred in the 92 px page bar');
  assert.ok(n.x + n.w <= out.width - 34 - badgeWidth('INTERNAL'),
    'it sits clear of the confidentiality pill');
  assert.ok(out.order.includes(LOGO_NODE_ID));
});

test('the picture is deduplicated into the document asset table', () => {
  const out = apply(doc(), profile({ logo: { src: SVG, w: 300, h: 100 } }));
  const assets = out.meta.assets;
  const ids = Object.keys(assets);
  assert.equal(ids.length, 1);
  assert.equal(assets[ids[0]].src, SVG);
  assert.equal(out.nodes[LOGO_NODE_ID].image.assetId, ids[0]);
  assert.equal(docLogoOf(out).src, SVG, 'and reads back out again');
});

test('removing the logo from the profile removes the node and the asset', () => {
  const withLogo = apply(doc(), profile({ logo: { src: PNG, w: 10, h: 10 } }));
  assert.ok(withLogo.nodes[LOGO_NODE_ID]);
  const without = apply(withLogo, profile({ logo: null }));
  assert.equal(without.nodes[LOGO_NODE_ID], undefined);
  assert.equal(without.order.includes(LOGO_NODE_ID), false);
  assert.deepEqual(Object.keys(without.meta.assets), [], 'the asset is garbage-collected');
});

test('placement chooses the rect; custom placement leaves a moved logo alone', () => {
  const logo = { src: SVG, w: 300, h: 100 };
  const chrome = { banner: true, badge: 'INTERNAL' };
  const below = logoRect(doc(), chrome, logo, 'below-banner', 40);
  assert.equal(below.y, BANNER_H + 14);
  assert.equal(below.x, 1400 - 34 - below.w);
  const noBar = logoRect(doc({ banner: false }), { banner: false, badge: '' }, logo, 'banner', 40);
  assert.equal(noBar.y, 14, 'with no bar to sit in, it drops below the top margin');
  const noBadge = logoRect(doc(), { banner: true, badge: '' }, logo, 'banner', 40);
  assert.equal(noBadge.y, (BANNER_H - 40) / 2, 'with no pill in the way it centres');
  const tall = doc({
    width: 1050,
    nodes: { bn: { id: 'bn', kind: 'figBanner', x: 0, y: 0, w: 1050, h: 105, layer: 'base' } },
    order: ['bn'],
  });
  const big = logoRect(tall, { banner: true, badge: 'INTERNAL' }, logo, 'banner', 200);
  assert.ok(big.h < 200 && big.w === Math.round(big.h * 3),
    'an oversized logo shrinks rather than colliding, keeping its aspect ratio');
  assert.ok(big.y + big.h <= badgeTop({ x: 0, y: 0, w: 1050, h: 105 }));

  let out = apply(doc(), profile({ logo, logoPlacement: 'custom' }));
  out = produce(out, (d) => { d.nodes[LOGO_NODE_ID].x = 777; d.nodes[LOGO_NODE_ID].y = 555; });
  const again = apply(out, profile({ logo, logoPlacement: 'custom' }));
  assert.equal(again.nodes[LOGO_NODE_ID].x, 777);
  assert.equal(again.nodes[LOGO_NODE_ID].y, 555);
});

test('a document that owns its logo is not given the session one', () => {
  const own = apply(doc(), profile({ logo: { src: PNG, w: 10, h: 10 } }));
  const frozen = produce(own, (d) => {
    d.meta.branding = { ...d.meta.branding, override: { logo: true } };
  });
  const after = apply(frozen, profile({ logo: { src: SVG, w: 300, h: 100 } }));
  assert.equal(docLogoOf(after).src, PNG, 'it kept its own picture');
});

test('logoKey distinguishes pictures and survives a round trip', () => {
  assert.notEqual(logoKey({ src: PNG, w: 1, h: 1 }), logoKey({ src: SVG, w: 1, h: 1 }));
  assert.equal(logoKey(null), '');
});

// ───────────────────────────────────────────── it reaches the export
test('branded chrome and the logo come out in the exported SVG', () => {
  const out = apply(doc(), profile({ logo: { src: SVG, w: 300, h: 100 }, logoHeight: 40 }));
  const svg = docToSvg(out);
  assert.match(svg, /ACME GROUP — PLATFORM/, 'the session kicker is in the file');
  assert.match(svg, /Order fulfilment/, 'and so is the diagram’s own name');
  assert.match(svg, /INTERNAL/);
  assert.ok(svg.includes(`data-node-id="${LOGO_NODE_ID}"`), 'the logo is a real node in the export');
  assert.ok(svg.includes(SVG), 'with its data URL inlined');
  assert.match(svg, /preserveAspectRatio="xMidYMid meet"/, 'and never stretched');
});

// ───────────────────────────────────────────── the figure-kit banner
test('a figBanner node is rebranded too — but keeps its own title', () => {
  const banner = {
    id: 'bn', kind: 'figBanner', x: 0, y: 0, w: 1050, h: 105, layer: 'base',
    text: 'Phase 8 — First-Time Activation',
    styleKey: 'figBanner',
    meta: { figKicker: 'PLOTA PRODUCTION SECURITY / FIGURE 11', figBadge: 'C2 — CONFIDENTIAL' },
  };
  const d = doc({ width: 1050, nodes: { bn: banner }, order: ['bn'] });
  const out = apply(d, profile({ logo: { src: SVG, w: 300, h: 100 }, logoHeight: 40 }));

  assert.equal(out.nodes.bn.meta.figKicker, 'ACME GROUP — PLATFORM');
  assert.equal(out.nodes.bn.meta.figBadge, 'INTERNAL');
  assert.equal(out.nodes.bn.text, 'Phase 8 — First-Time Activation',
    'the figure banner keeps the diagram’s own title');
  assert.equal(out.nodes.bn.hidden, false);

  // the logo lands inside the real bar, not the page strip behind it
  const logo = out.nodes[LOGO_NODE_ID];
  assert.equal(logo.y, 6);
  assert.equal(logo.x + logo.w, 1050 - 34, 'flush with the bar’s right gutter');
  assert.ok(logo.y + logo.h <= badgeTop({ x: 0, y: 0, w: 1050, h: 105 }),
    'and above the figure banner’s pill');

  // and it is in the export
  const svg = docToSvg(out);
  assert.match(svg, /ACME GROUP — PLATFORM/);
  assert.match(svg, /Phase 8 — First-Time Activation/);
  assert.ok(!svg.includes('C2 — CONFIDENTIAL'), 'the old badge is gone');
});

test('switching the bar off hides the figure banner as well', () => {
  const d = doc({
    width: 1050,
    nodes: { bn: { id: 'bn', kind: 'figBanner', x: 0, y: 0, w: 1050, h: 105, layer: 'base', text: 'T', meta: {} } },
    order: ['bn'],
  });
  const out = apply(d, profile({ showBanner: false }));
  assert.equal(out.banner, false);
  assert.equal(out.nodes.bn.hidden, true);
  assert.equal(brandingPlan(out, profile({ showBanner: false })).changed, false, 'and it settles');
});
