/**
 * The long fuzz runner (LAYOUT-ROBUST-1): a seed range, every case in a worker thread with a
 * hard timeout, so a hang is reported as a hang instead of stopping the run.
 *
 *   node --import ./tests/resolve.mjs tools/fuzz/run.mjs [from] [to] [--max-n=400] [--jobs=8]
 *        [--timeout=60000] [--only=flow,doc] [--json=out.json]
 *
 * Prints one line per failing seed and a summary; exits 1 when any seed failed. Reproduce one
 * seed with `tools/fuzz/repro.mjs <seed>`.
 */
import { Worker } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const pos = args.filter((a) => !a.startsWith('--')).map(Number);
const from = pos[0] ?? 1, to = pos[1] ?? from + 499;
const maxN = +opt('max-n', 400), jobs = +opt('jobs', Math.max(1, Math.min(8, availableParallelism() - 2)));
const timeout = +opt('timeout', 60000), only = opt('only', '') ? new Set(opt('only', '').split(',')) : null;
const jsonOut = opt('json', '');

const WORKER = `
import { parentPort } from 'node:worker_threads';
const { caseFor } = await import(${JSON.stringify(new URL('./gen.mjs', import.meta.url).href)});
const { runCase } = await import(${JSON.stringify(new URL('./check.mjs', import.meta.url).href)});
parentPort.on('message', ({ seed, maxN, only }) => {
  const c = caseFor(seed, { maxN });
  if (only && !only.includes(c.family)) { parentPort.postMessage({ seed, skip: true }); return; }
  const r = runCase(c, { respelled: c.n <= 200 });
  parentPort.postMessage({ seed, family: c.family, shape: c.shape ?? c.type, ...r });
});
`;
const url = 'data:text/javascript,' + encodeURIComponent(WORKER);

const seeds = []; for (let s = from; s <= to; s++) seeds.push(s);
const results = [];
let next = 0;
const t0 = Date.now();
async function lane() {
  let w = null;
  const spawn = () => { w = new Worker(new URL(url), { execArgv: [...process.execArgv] }); };
  while (next < seeds.length) {
    const seed = seeds[next++];
    if (!w) spawn();
    const r = await new Promise((res) => {
      const timer = setTimeout(() => { w.terminate(); w = null; res({ seed, ok: false, problems: [`hang: no answer in ${timeout} ms`], hang: true }); }, timeout);
      const onMsg = (m) => { clearTimeout(timer); w.off('error', onErr); res(m); };
      const onErr = (e) => { clearTimeout(timer); w.off('message', onMsg); w = null; res({ seed, ok: false, problems: [`worker crashed: ${e?.message ?? e}`] }); };
      w.once('message', onMsg); w.once('error', onErr);
      w.postMessage({ seed, maxN, only: only ? [...only] : null });
    });
    if (r.skip) continue;
    results.push(r);
    if (!r.ok) console.log(`FAIL seed ${seed} [${r.family ?? '?'}/${r.shape ?? '?'} n=${r.n ?? '?'} ${r.ms ?? '?'} ms] ${r.problems.slice(0, 3).join(' ; ')}`);
  }
  if (w) await w.terminate();
}
await Promise.all(Array.from({ length: jobs }, lane));
const failed = results.filter((r) => !r.ok);
const byFam = {};
for (const r of results) { const f = (byFam[r.family ?? 'hang'] ??= { n: 0, fail: 0, ms: 0, parsed: 0 }); f.n++; f.fail += r.ok ? 0 : 1; f.ms += r.ms ?? 0; f.parsed += r.parsed ? 1 : 0; }
console.log(`\nseeds ${from}–${to}: ${results.length} cases, ${failed.length} failed, ${Math.round((Date.now() - t0) / 1000)} s`);
for (const [f, v] of Object.entries(byFam)) console.log(`  ${f.padEnd(10)} ${String(v.n).padStart(5)} cases  ${String(v.fail).padStart(4)} failed  ${String(v.parsed).padStart(5)} parsed  mean ${Math.round(v.ms / v.n)} ms`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 1));
process.exit(failed.length ? 1 : 0);
