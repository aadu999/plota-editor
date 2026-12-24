/**
 * One case from a file, its problems as one JSON line (the shrinker's child process).
 *   node --import ./tests/resolve.mjs tools/fuzz/probe.mjs <case.json>
 */
import { readFileSync } from 'node:fs';
import { runCase } from './check.mjs';

const c = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const r = runCase(c, { respelled: !process.env.FUZZ_NO_RESPELL });
console.log(JSON.stringify(r.problems));
