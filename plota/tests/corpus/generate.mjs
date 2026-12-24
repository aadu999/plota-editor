/**
 * Generated charts for budgets, not for quality.
 *
 * The corpus fixtures are real charts and are judged on how they look. These
 * exist to be *large*: the performance budget (`tests/layoutBudget.test.mjs`)
 * needs a chart bigger than anything reported, so a change that makes layout
 * superlinear fails there before a user's 200-shape chart finds it.
 * Deterministic — a fixed LCG, no `Math.random`.
 */

/** A `flowchart LR` of `frames` subgraphs with `per` nodes each, chained and cross-linked. */
export function framedChart(frames, per, seed = 7, dir = 'LR') {
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const lines = [`flowchart ${dir}`];
  for (let f = 0; f < frames; f++) {
    lines.push(`  subgraph F${f}["Stage ${f}"]`);
    for (let i = 0; i < per; i++) lines.push(`    F${f}N${i}["Step ${f}.${i}"]`);
    for (let i = 1; i < per; i++) lines.push(`    F${f}N${Math.floor(rnd() * i)} --> F${f}N${i}`);
    lines.push('  end');
  }
  // each stage feeds one or two later ones
  for (let f = 1; f < frames; f++) {
    const from = Math.floor(rnd() * f);
    lines.push(`  F${from}N${per - 1} --> F${f}N0`);
    if (rnd() < 0.5 && f > 1) lines.push(`  F${Math.floor(rnd() * f)}N${Math.floor(rnd() * per)} --> F${f}N${Math.floor(rnd() * per)}`);
  }
  return lines.join('\n');
}

/**
 * A flat `flowchart LR` decision flow: a main path of `steps` stages, every
 * third one a decision whose "No" either retries an earlier step or branches
 * to a short side path that rejoins — the shape of a runbook or an approval
 * flow, which is where connector clutter shows first.
 */
export function decisionFlow(steps, seed = 5, dir = 'LR') {
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const lines = [`flowchart ${dir}`];
  for (let i = 0; i < steps; i++) {
    const id = `S${i}`;
    lines.push(i % 3 === 2 ? `  ${id}{Check ${i}?}` : `  ${id}[Step ${i}]`);
    if (i) lines.push(`  S${i - 1} ${i % 3 === 0 ? '-->|Yes|' : '-->'} ${id}`);
  }
  for (let i = 2; i < steps; i += 3) {
    if (rnd() < 0.5) {
      lines.push(`  S${i} -->|No| S${Math.max(0, i - 1 - Math.floor(rnd() * 3))}`);
    } else {
      lines.push(`  S${i} -->|No| B${i}[Side ${i}]`, `  B${i} --> S${Math.min(steps - 1, i + 2)}`);
    }
  }
  return lines.join('\n');
}
