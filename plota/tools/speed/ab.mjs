/**
 * A/B build time of a few diagrams, base tree against this one, interleaved so machine load hits
 * both sides alike (LAYOUT-SPEED-1). Best of `rounds` per side.
 *
 *   node tools/speed/ab.mjs <base app root> id[,id…] [--rounds=3] [--seeds]
 */
import { spawnSync } from 'node:child_process';

const [base, list] = process.argv.slice(2);
const rounds = +(process.argv.find((a) => a.startsWith('--rounds='))?.slice(9) ?? 3);
const seeds = process.argv.includes('--seeds');
const HERE = new URL('.', import.meta.url).pathname;
const RESOLVE = new URL('../../tests/resolve.mjs', import.meta.url).pathname;
const run = (root, id) => {
  const a = seeds ? ['--no-review', `--seeds=${id}`] : [`--only=${id}`];
  const r = spawnSync(process.execPath, ['--import', RESOLVE, HERE + 'time.mjs', ...a], { encoding: 'utf8', env: { ...process.env, ...(root ? { ROOT: root } : {}) }, maxBuffer: 1 << 26 });
  const j = JSON.parse(r.stdout);
  return Object.values(j)[0].ms;
};
let ta = 0, tb = 0;
for (const id of list.split(',')) {
  let a = Infinity, b = Infinity;
  for (let i = 0; i < rounds; i++) { a = Math.min(a, run(base, id)); b = Math.min(b, run(null, id)); }
  ta += a; tb += b;
  console.log(`${id.padEnd(24)} base ${String(a).padStart(7)} ms  head ${String(b).padStart(7)} ms  ×${(a / b).toFixed(2)}`);
}
console.log(`${'total'.padEnd(24)} base ${String(ta).padStart(7)} ms  head ${String(tb).padStart(7)} ms  ×${(ta / tb).toFixed(2)}`);
