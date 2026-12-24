/**
 * Reproduce one fuzz seed: print its input and every problem.
 *   node --import ./tests/resolve.mjs tools/fuzz/repro.mjs <seed> [--max-n=400] [--src]
 */
import { caseFor } from './gen.mjs';
import { runCase } from './check.mjs';

const seed = +process.argv[2];
const maxN = +(process.argv.find((a) => a.startsWith('--max-n='))?.slice(8) ?? 400);
const c = caseFor(seed, { maxN });
if (process.argv.includes('--src')) console.log(typeof c.src === 'string' ? c.src : JSON.stringify(c.src, null, 1));
const r = runCase(c);
console.log(JSON.stringify({ family: c.family, shape: c.shape ?? c.type, n: c.n, ...r }, null, 1));
