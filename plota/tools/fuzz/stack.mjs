/**
 * Where is a hanging case spending its time? Runs one case under the inspector and pauses it
 * a few times, printing the stack at each pause (LAYOUT-ROBUST-1's hang hunting).
 *
 *   node tools/fuzz/stack.mjs <case.json | seed> [--after=8000] [--samples=4] [--every=3000] [--max-n=400]
 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
let file = args.find((a) => !a.startsWith('--'));
if (/^\d+$/.test(file)) {
  const { caseFor } = await import('./gen.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'plota-stack-'));
  file = join(dir, 'case.json');
  writeFileSync(file, JSON.stringify(caseFor(+args[0], { maxN: +opt('max-n', 400) })));
}
const after = +opt('after', 8000), samples = +opt('samples', 4), every = +opt('every', 3000);
const PROBE = new URL('./probe.mjs', import.meta.url).pathname;
const RESOLVE = new URL('../../tests/resolve.mjs', import.meta.url).pathname;
const child = spawn(process.execPath, ['--inspect=127.0.0.1:0', '--import', RESOLVE, PROBE, file], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FUZZ_NO_RESPELL: '1' } });
let wsUrl = null, done = false;
child.stderr.on('data', (d) => { const m = String(d).match(/ws:\/\/[^\s]+/); if (m && !wsUrl) wsUrl = m[0]; });
child.stdout.on('data', (d) => process.stdout.write('probe: ' + d));
child.on('exit', () => { done = true; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(after);
if (done) { console.log('finished before the first sample'); process.exit(0); }
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
let onPause = null;
const urls = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Debugger.scriptParsed') urls.set(m.params.scriptId, m.params.url);
  if (m.method === 'Debugger.paused' && onPause) onPause(m.params);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Debugger.enable');
for (let s = 0; s < samples && !done; s++) {
  const paused = new Promise((r) => { onPause = r; });
  await send('Debugger.pause');
  const p = await paused;
  console.log(`\n── sample ${s + 1}`);
  for (const f of p.callFrames.slice(0, 22)) console.log(`  ${f.functionName || '(anon)'}  ${(f.url || urls.get(f.location.scriptId) || '').replace(/^.*\/src\//, 'src/')}:${f.location.lineNumber + 1}`);
  await send('Debugger.resume');
  await wait(every);
}
child.kill('SIGKILL');
process.exit(0);
