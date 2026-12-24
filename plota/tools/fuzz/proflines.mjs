/**
 * Line-level ticks of one function in a V8 `.cpuprofile` (LAYOUT-SPEED-1).
 *   node tools/fuzz/proflines.mjs <dir-or-file> <functionName> [top=25]
 * A directory: its largest profile.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

let f = process.argv[2];
if (statSync(f).isDirectory()) f = readdirSync(f).map((x) => join(f, x)).sort((a, b) => statSync(b).size - statSync(a).size)[0];
const p = JSON.parse(readFileSync(f, 'utf8'));
const want = process.argv[3], top = +(process.argv[4] ?? 25);
const lines = {};
let tot = 0;
for (const n of p.nodes) {
  if (n.callFrame.functionName !== want) continue;
  for (const t of n.positionTicks ?? []) { lines[t.line] = (lines[t.line] ?? 0) + t.ticks; tot += t.ticks; }
}
console.log(`${want}: ${tot} ticks`);
for (const [l, t] of Object.entries(lines).sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`  line ${l}: ${t} (${(100 * t / tot).toFixed(1)}%)`);
