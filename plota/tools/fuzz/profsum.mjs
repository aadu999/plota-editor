/**
 * Summarise a V8 `.cpuprofile`: self and inclusive time per function (LAYOUT-ROBUST-1's hot
 * spot hunting). `node tools/fuzz/profsum.mjs <file.cpuprofile> [top=30]`
 */
import { readFileSync } from 'node:fs';

const prof = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const top = +(process.argv[3] ?? 30);
const byId = new Map(prof.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const dt = prof.timeDeltas;
const self = new Map(), incl = new Map();
const name = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.replace(/^.*\/src\//, 'src/').replace(/^file:\/\/.*\//, '')}:${n.callFrame.lineNumber + 1}`;
for (let i = 0; i < prof.samples.length; i++) {
  const ms = (dt[i] ?? 0) / 1000;
  let n = byId.get(prof.samples[i]);
  self.set(name(n), (self.get(name(n)) ?? 0) + ms);
  const seen = new Set();
  while (n) { const k = name(n); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + ms); } n = byId.get(parent.get(n.id)); }
}
const total = dt.reduce((s, x) => s + x, 0) / 1000;
const show = (m, label) => {
  console.log(`\n${label} (total ${Math.round(total)} ms)`);
  for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`${String(Math.round(v)).padStart(8)} ms ${(100 * v / total).toFixed(1).padStart(5)}%  ${k}`);
};
const under = process.argv[4];
if (under) {
  // inclusive time per function inside the subtrees of frames named `under` (its callees)
  const sub = new Map();
  for (let i = 0; i < prof.samples.length; i++) {
    const ms = (dt[i] ?? 0) / 1000;
    let n = byId.get(prof.samples[i]);
    const chain = [];
    while (n) { chain.push(name(n)); n = byId.get(parent.get(n.id)); }
    const at = chain.findIndex((k) => k.startsWith(under + ' '));
    if (at < 0) continue;
    const seen = new Set();
    for (const k of chain.slice(0, at + 1)) if (!seen.has(k)) { seen.add(k); sub.set(k, (sub.get(k) ?? 0) + ms); }
  }
  show(sub, `under ${under}`);
} else {
  show(self, 'self');
  show(incl, 'inclusive');
}
