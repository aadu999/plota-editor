/**
 * The diagrams the layout compiler's tests run over (A0 Phase 1): every
 * corpus fixture and code template, and the Mermaid archetypes — one seed of
 * each class and direction by default (the suite runs beside the wall-clock
 * budget tests, so it stays light; `{ archetypes: 'all' }`, or
 * `COMPILER_ARCHETYPES=all` in the environment, takes all 48, as each PR was
 * developed against).
 */
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { codeToDoc } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { FIXTURES } from './corpus/fixtures.mjs';
import { ARCHETYPES } from './corpus/archetypes.mjs';

/** `{ id, kind: 'fixture' | 'template' | 'archetype', format: 'mermaid' | 'dsl', source, doc }`, in a fixed order. */
export function compilerDiagrams({ archetypes = process.env.COMPILER_ARCHETYPES ?? 'one', templates = true } = {}) {
  const out = [];
  for (const f of FIXTURES) out.push({ id: f.id, kind: 'fixture', format: 'mermaid', source: f.src, doc: mermaidToDoc(f.src).doc });
  if (templates) for (const t of TEMPLATES) out.push({ id: t.id, kind: 'template', format: 'dsl', source: t.code, doc: codeToDoc(t.code).doc });
  const arch = archetypes === 'all' ? ARCHETYPES : archetypes === 'none' ? [] : ARCHETYPES.filter((a) => /-1$/.test(a.id));
  for (const a of arch) out.push({ id: a.id, kind: 'archetype', format: 'mermaid', source: a.src, doc: mermaidToDoc(a.src).doc });
  return out.filter((d) => d.doc);
}

/** A deterministic generator in [0, 1) (the LCG of `tests/corpus/generate.mjs`). */
export function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
