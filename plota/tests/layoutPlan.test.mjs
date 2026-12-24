/**
 * The layout plan (A0 PR 9.1): the planner derives from measured features
 * exactly the choices the import's scattered thresholds made before it
 * (written out below as they were), over a grid of feature combinations;
 * the features are measured as defined; the import keeps the plan it made
 * and can explain it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { parseFlowchartIR } from '../src/io/mermaidFlowchart.ts';
import { explainPlan, graphFeatures, lastPlan, planLayout } from '../src/layout/compiler/plan/index.ts';

/** The choices as the import made them before PR 9.1 (constants inlined from their old sites). */
function legacyChoices(f, o, installed = true, structural = 4) {
  const groups = f.containers;
  return {
    eligible: f.sections <= 12 && f.shapes <= (groups ? 40 : 22),
    optimiser: !(o.compose === false || f.shapes > 120 || f.sections > 12) && installed,
    staged: f.connectors <= 100 && structural > 0,
    coordinates: f.shapes > (groups ? 48 : 120) ? 'relaxed' : 'judged',
    variants: !groups || f.shapes <= 32,
    // PR 9.1b: both orders past twelve sections too (measured; the one change from the old thresholds)
    finishing: o.seat === false || f.shapes > 120 ? 'off' : f.connectors > 100 ? 'one-order' : 'both-orders',
    swap: !(o.seat === false || f.shapes > 120 || f.topFrames > 12),
    macro: !(!groups || f.topFrames < 5 || f.topFrames > 24 || f.shapes > 120 || o.macro === false),
    compact: !(!(o.compactSections ?? f.topItems <= 16) || !groups || f.topItems < 4 || f.topItems > 24),
    bounded: f.topFrames > 12 || (o.compose !== false && installed && f.shapes <= 120),
    routings: f.topFrames > 12 ? 3 : 10,
  };
}

test('the planner makes exactly the choices of the thresholds it replaced', () => {
  let n = 0;
  for (const shapes of [5, 22, 23, 32, 33, 40, 41, 48, 49, 120, 121, 300]) {
    for (const containers of [0, 1, 6, 13, 25]) {
      for (const topFrames of containers ? [1, 4, 5, 12, 13, 24, 25] : [0]) {
        for (const connectors of [10, 100, 101]) {
          for (const topItems of [topFrames, topFrames + 3, 17, 30]) {
            for (const o of [{}, { compose: false }, { seat: false }, { macro: false }, { compactSections: true }, { compactSections: false }, { construct: 'legacy' }]) {
              for (const [installed, structural] of [[true, 4], [false, 4], [true, 0]]) {
                const f = { shapes, containers, sections: topFrames, topFrames, topItems: Math.max(topItems, topFrames), connectors };
                const p = planLayout(f, { options: o, optimiserInstalled: installed, structuralStages: structural });
                const l = legacyChoices(f, o, installed, structural);
                const at = JSON.stringify({ f, o, installed, structural });
                assert.equal(p.construction.challenger !== null, o.construct === 'legacy' ? false : l.eligible, at);
                assert.equal(p.optimiser.policy, !l.optimiser ? 'none' : l.staged ? 'staged' : 'greedy', at);
                assert.equal(p.coordinates, l.coordinates, at);
                assert.equal(p.variants, l.variants, at);
                assert.equal(p.arrangement.finishing, l.finishing, at);
                assert.equal(p.arrangement.swap, l.swap, at);
                assert.equal(p.arrangement.macro, l.macro, at);
                assert.equal(p.arrangement.compact, l.compact, at);
                assert.equal(p.arrangement.bounded, l.bounded, at);
                assert.equal(p.arrangement.arrangeRoutings, l.routings, at);
                n++;
              }
            }
          }
        }
      }
    }
  }
  assert.ok(n > 10000);
});

test('features are measured as defined', () => {
  const ir = parseFlowchartIR(`
    subgraph S1[One]
      A --> B{Ok?}
      B -->|yes| C
      B -->|no| A
    end
    subgraph S2[Two]
      subgraph S3[Inner]
        D --> E
      end
    end
    C --> D
    E --> F
    F --> G
  `.split('\n'));
  const f = graphFeatures(ir);
  assert.equal(f.shapes, 7);
  assert.equal(f.connectors, 7);
  assert.equal(f.containers, 3);
  assert.equal(f.sections, 2);
  assert.equal(f.topItems, 4); // S1, S2, F, G
  assert.equal(f.depth, 2);
  assert.equal(f.cyclic, 2); // A, B
  assert.equal(f.longestPath, 7); // {A,B} counts 2, then C D E F G
  assert.equal(f.maxFanOut, 2);
  assert.equal(f.labelled, 2);
  assert.equal(f.decisions, 1);
  assert.equal(f.framed, 5);
  assert.equal(f.crossSection, 3); // C→D, E→F, F→G
});

test('the import keeps its plan and explains it', () => {
  const r = mermaidToDoc('flowchart TD\n  A --> B --> C\n  B --> D');
  assert.ok(r.ok);
  const p = lastPlan();
  assert.ok(p);
  assert.equal(p.name, 'single/legacy+compiler/staged/both-orders');
  const why = explainPlan(p);
  assert.ok(why.length > 5);
  assert.match(why.find((l) => l.startsWith('construction')), /4 shapes ≤ 22/);
});
