// A0 PR 9.4: the search's retry rule measured — refused move keys exhausted for the whole search
// ('never', today) against made candidates again after every accepted move ('on-accept'). Every
// Mermaid chart of the corpus and the review set imported both ways in one process; per class the
// objective (review score) mean, charts better/worse, and time.
//
//   node --import ./tests/resolve.mjs tools/compiler/retry.mjs
const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { evaluateDoc } = await import(ROOT + '/src/layout/compiler/objective/index.ts');
const { RETRY } = await import(ROOT + '/src/layout/compiler/moves/search.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
const { ARCHETYPES } = await import(ROOT + '/tests/corpus/archetypes.mjs');
const charts = [
  ...FIXTURES.map((f) => ({ id: f.id, cls: 'corpus', src: f.src })),
  ...ARCHETYPES.filter((a) => /^\s*(flowchart|graph)\b/m.test(a.src)).map((a) => ({ id: a.id, cls: a.cls, src: a.src })),
];
const dirOf = (src) => /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m.exec(src)?.[1] ?? 'TD';
const run = (mode) => {
  RETRY.mode = mode;
  const out = new Map();
  for (const c of charts) {
    const t = performance.now();
    const doc = mermaidToDoc(c.src).doc;
    const ms = performance.now() - t;
    out.set(c.id, { score: evaluateDoc(doc, { dir: dirOf(c.src) }).penalty.score, ms });
  }
  RETRY.mode = 'never';
  return out;
};
const a = run('never'), b = run('on-accept');
const mean = (xs) => xs.reduce((x, y) => x + y, 0) / Math.max(1, xs.length);
for (const cls of [...new Set(charts.map((c) => c.cls)), 'all']) {
  const ids = charts.filter((c) => cls === 'all' || c.cls === cls).map((c) => c.id);
  const ma = mean(ids.map((i) => a.get(i).score)), mb = mean(ids.map((i) => b.get(i).score));
  const better = ids.filter((i) => b.get(i).score < a.get(i).score - 0.01), worse = ids.filter((i) => b.get(i).score > a.get(i).score + 0.01);
  const t = ids.reduce((x, i) => x + b.get(i).ms, 0) / ids.reduce((x, i) => x + a.get(i).ms, 0);
  console.log(`${cls.padEnd(14)} ${ma.toFixed(2)} -> ${mb.toFixed(2)}  better ${better.length} worse ${worse.length}  time ${t.toFixed(2)}x  ${[...better.map((i) => '+' + i), ...worse.map((i) => '-' + i)].join(' ')}`);
}
