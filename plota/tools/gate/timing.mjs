// Times the Mermaid import of every corpus fixture in the source tree ROOT
// (default: this one). Best of 5 warm runs each. Prints JSON {id: ms}.
const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
mermaidToDoc(FIXTURES[0].src);
const out = {};
for (const fx of FIXTURES) {
  let best = Infinity;
  for (let i = 0; i < 5; i++) { const t = performance.now(); mermaidToDoc(fx.src); best = Math.min(best, performance.now() - t); }
  out[fx.id] = Math.round(best);
}
console.log(JSON.stringify(out));
