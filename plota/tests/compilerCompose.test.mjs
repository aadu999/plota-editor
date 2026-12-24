/**
 * The composition optimizer on the import path (A0 PR 6.8): on the suite's
 * Mermaid charts the composed import is never worse on the review's own
 * score than the import without it, adds no near-miss alignment (D13), and
 * is deterministic.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { compilerDiagrams } from './compilerDiagrams.mjs';

const diagrams = compilerDiagrams().filter((d) => Object.keys(d.doc.edges).length <= 60);

test('the composed import: never worse on the objective than the import without it, no near-miss added, deterministic', async () => {
  const { mermaidToDoc } = await import('../src/io/mermaid.ts');
  const { evaluateDoc } = await import('../src/layout/compiler/objective/index.ts');
  const { nearMisses } = await import('../src/layout/seat.ts');
  const misses = (doc) => {
    const placed = new Map(Object.values(doc.nodes).map((n) => [n.id, n]));
    const frames = new Set(Object.values(doc.nodes).filter((n) => n.parent).map((n) => n.parent));
    return nearMisses({ placed, parent: (id) => doc.nodes[id]?.parent, isFrame: (id) => frames.has(id) || doc.nodes[id]?.kind === 'group' });
  };
  let changed = 0, n = 0;
  for (const d of diagrams.filter((x) => x.format === 'mermaid')) {
    const dir = /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(d.source)?.[1] ?? 'TD';
    // the optimizer alone: the layout portfolio (which judges whole builds) off on both sides, and
    // the passes after it that judge the finished drawing (fan buses, closing up, loop-backs): a fan
    // the plain drawing can draw as a bus and the composed one cannot is not the optimizer's doing
    // (LAYOUT-LOOPS-1: x-cicd-td-1, 1.33 → 1.32 composed, 0.77 plain with its bus)
    const off = { portfolio: false, fanBus: false, arrange: false, unloop: false };
    const plain = mermaidToDoc(d.source, { compose: false, ...off }).doc;
    const composed = mermaidToDoc(d.source, off).doc;
    const a = evaluateDoc(plain, { dir }).penalty.score, b = evaluateDoc(composed, { dir }).penalty.score;
    if (JSON.stringify(plain.nodes) !== JSON.stringify(composed.nodes)) changed++;
    // the whole pipeline (bounded finishing + optimizer), on the review's own score
    assert.ok(b <= a + 0.005, `${d.id}: ${a} → ${b}`);
    assert.ok(misses(composed) <= misses(plain), `${d.id}: near-misses ${misses(plain)} → ${misses(composed)}`);
    assert.deepStrictEqual(mermaidToDoc(d.source, off).doc.nodes, composed.nodes, `${d.id}: deterministic`);
    n++;
  }
  assert.ok(changed > 0);
  console.log(`# composed import: ${n} charts, ${changed} drawn differently, none worse`);
});
