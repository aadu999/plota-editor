/**
 * The layout portfolio (OPTIMIZER-PORTFOLIO-1, `layout/compiler/plan/portfolio.ts`):
 * other rankings built beside today's and judged finished by the review's measure.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { mermaidToDoc } from '../src/io/mermaid.ts';
import { lastPortfolio } from '../src/io/mermaidFlowchart.ts';
import { layeredStrategy, setRankProbe } from '../src/layout/algorithms/layered.ts';
import { comparePenalty, evaluateDoc } from '../src/layout/compiler/objective/index.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';

const src = (id) => FIXTURES.find((f) => f.id === id).src;
const dirOf = (s) => /^\s*(?:flowchart|graph)\s+(\w+)/m.exec(s)?.[1] ?? 'TD';
const imported = (s) => mermaidToDoc(s).doc;
const withoutPortfolio = (f) => {
  const was = process.env.PORTFOLIO_MAX;
  process.env.PORTFOLIO_MAX = '0';
  try { return f(); } finally { if (was === undefined) delete process.env.PORTFOLIO_MAX; else process.env.PORTFOLIO_MAX = was; }
};

test('same chart, same drawing: the portfolio is deterministic', () => {
  for (const id of ['fanout', 'gen-arch-td-b', 'dense']) {
    const a = JSON.stringify(imported(src(id)));
    const pa = JSON.stringify(lastPortfolio);
    const b = JSON.stringify(imported(src(id)));
    assert.equal(b, a, `${id}: two imports differ`);
    assert.equal(JSON.stringify(lastPortfolio), pa, `${id}: the portfolio chose differently`);
  }
});

test('the portfolio never ships a drawing the review scores worse than today\'s', () => {
  for (const id of ['fanout', 'gen-arch-td-b', 'dense', 'chain', 'incident']) {
    const s = src(id), dir = dirOf(s);
    const today = withoutPortfolio(() => imported(s));
    const shipped = imported(s);
    assert.ok(comparePenalty(evaluateDoc(shipped, { dir }).penalty, evaluateDoc(today, { dir }).penalty) <= 0, id);
  }
});

test('a better ranking is found and kept where one exists (gen-arch-td-b: crossing gone, squarer page)', () => {
  const s = src('gen-arch-td-b'), dir = dirOf(s);
  const today = withoutPortfolio(() => imported(s));
  const shipped = imported(s);
  assert.notEqual(lastPortfolio.pick, 'today');
  assert.ok(evaluateDoc(shipped, { dir }).penalty.score < evaluateDoc(today, { dir }).penalty.score);
});

test('a lower total does not buy a drawing that reads worse', () => {
  // x-state-lr-2: the width-bounded ranking scores lower on one crossing fewer, but turns a
  // declared left-to-right state machine into one read bottom to top (flow share 0.46 → 0.21)
  const st = ARCHETYPES.find((a) => a.id === 'x-state-lr-2').src;
  imported(st);
  assert.ok(lastPortfolio.tried.length > 0, 'a candidate was built');
  assert.equal(lastPortfolio.pick, 'today');
  // fanout: its doubled ends would be traded for two hops and a lopsided page
  imported(src('fanout'));
  assert.ok(lastPortfolio.tried.length > 0, 'fanout candidates were built');
  assert.equal(lastPortfolio.pick, 'today');
});

test('a chart every ranking draws alike builds nothing more', () => {
  imported(src('chain'));
  assert.deepEqual(lastPortfolio.tried, []);
});

test('a poor drawing gets every ranking, whatever its size (LAYOUT-WORST-1)', () => {
  // x-microservices-td-2: 31 shapes, ten sections, routing work far past the ordinary budget;
  // reviewed at 17.5 it gets the whole portfolio (every ranking considered, the most promising
  // built: LAYOUT-SPEED-1), and the width-bounded ranking ships
  const s = ARCHETYPES.find((a) => a.id === 'x-microservices-td-2').src, dir = dirOf(s);
  const today = withoutPortfolio(() => imported(s));
  const shipped = imported(s);
  assert.ok(lastPortfolio.considered.includes('simplex') || lastPortfolio.considered.length >= 3, JSON.stringify(lastPortfolio));
  assert.notEqual(lastPortfolio.pick, 'today');
  assert.ok(evaluateDoc(shipped, { dir }).penalty.score < evaluateDoc(today, { dir }).penalty.score);
});

test('nothing is left installed: no ranking strategy, no probe', () => {
  imported(src('fanout'));
  assert.equal(layeredStrategy(), null);
  assert.equal(setRankProbe(null), null);
});
