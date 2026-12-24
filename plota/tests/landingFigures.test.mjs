/**
 * LANDING-V4: the diagrams on plota.live are the engine's own output, and the
 * claims the page makes about them are measured, not typed.
 *
 * - the hero flowchart compiles in both layouts, every shape and connector of
 *   the export makes it into the page's markup, and with Smart Route on no
 *   connector crosses a shape (the caption says so; this keeps it true);
 * - with Smart Route off the wide layout really does cut through a shape, so
 *   the page's on/off toggle demonstrates something;
 * - each plate is a complete export (fonts embedded, the editable document in
 *   <metadata>), and its alt text is the engine's own description;
 * - none of it names an internal technique (it ships in public HTML/SVG).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildFigures, HERO_SOURCE } from '../src/landing/figures.ts';
import { FORBIDDEN_TERMS } from '../scripts/check-public-dist.mjs';

const figures = buildFigures();

test('the hero is drawn by the engine in both layouts, and Smart Route clears every shape', () => {
  const { hero } = figures;
  assert.equal(hero.source, HERO_SOURCE);
  assert.equal(hero.shapes, 9);
  assert.equal(hero.connectors, 11);
  for (const l of [hero.wide, hero.tall]) {
    assert.equal((l.body.match(/<g class="nd /g) ?? []).length, hero.shapes);
    assert.equal((l.body.match(/<path class="ed /g) ?? []).length, hero.connectors);
    assert.equal((l.body.match(/<path class="ed-off /g) ?? []).length, hero.connectors);
    assert.equal(l.cutOn, 0, 'Smart Route on must leave no connector through a shape');
    assert.ok(!/fill:#|font-family/.test(l.body), 'the page paints the hero; no export paint may leak in');
  }
  assert.ok(hero.wide.width > hero.wide.height, 'wide layout runs left to right');
  assert.ok(hero.tall.height > hero.tall.width, 'phone layout runs top-down');
  assert.ok(hero.wide.cutOff > 0, 'the on/off demo needs a connector that cuts a shape when off');
});

test('plates are complete exports with the engine’s own descriptions', () => {
  assert.ok(figures.plates.length >= 4);
  for (const p of figures.plates) {
    assert.match(p.svg, /^<\?xml[\s\S]*<svg [\s\S]*<\/svg>\s*$/);
    assert.match(p.svg, /@font-face/, `${p.slug}: fonts embedded, as Export writes them`);
    assert.match(p.svg, /<metadata id="plota-doc"/, `${p.slug}: carries its editable document`);
    assert.ok(p.alt.length > 20 && p.svg.includes(p.alt.replace(/&/g, '&amp;')), `${p.slug}: alt is the export's <desc>`);
    assert.ok(p.source.startsWith(p.keyword));
  }
});

test('nothing the page publishes from the figures names an internal technique', () => {
  const text = [figures.hero.desc, figures.hero.wide.body, figures.hero.tall.body, ...figures.plates.flatMap((p) => [p.svg, p.alt, p.title])].join('\n');
  for (const re of FORBIDDEN_TERMS) assert.ok(!re.test(text), String(re));
});

test('LANDING-V5: the service icons are the bundled AWS artwork, unaltered, and the counts are the index’s', async () => {
  const { AWS_CORE_ART } = await import('../src/assets/icons/awsCoreArt.ts');
  const { AWS_ICONS } = await import('../src/assets/icons/awsIndex.ts');
  assert.ok(figures.services.length >= 6);
  for (const s of figures.services) {
    const key = Object.keys(AWS_CORE_ART).find((k) => k.startsWith('svc/') && k.slice(4).toLowerCase() === s.slug);
    assert.ok(key, `${s.slug}: a bundled icon`);
    assert.equal(s.svg, AWS_CORE_ART[key], `${s.slug}: the artwork exactly as the editor ships it`);
    assert.equal(s.word, AWS_ICONS.find((i) => i.key === key).word, `${s.slug}: the word that draws it`);
  }
  assert.equal(figures.aws.total, AWS_ICONS.length);
  assert.equal(figures.aws.services, AWS_ICONS.filter((i) => i.kind === 'service').length);
});
