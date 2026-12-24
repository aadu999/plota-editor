/**
 * The layout compiler's library entry point (A0 §4.6, PR 1.5): `compile()`.
 *
 * One request in — Mermaid, Plota DSL or a saved Plota document — and one
 * result out: the Scene IR every renderer consumes, the editor's document,
 * the verified penalty, diagnostics and (on request) the trace. Headless: no
 * DOM, no editor store, no React, no clock in any decision — nothing under
 * `src/layout/compiler/` imports them (`tests/compilerCompile.test.mjs`
 * enforces it on the whole import closure).
 *
 * Phase 1 wraps today's pipelines: `mermaidToDoc`, `codeToDoc`, `jsonToDoc`
 * lay the drawing out exactly as the import does, the compiler builds its
 * solve state from the result (PR 1.3) and emits the scene from it. The
 * `profile` and `budget` are accepted and reported; they steer nothing until
 * the search exists (Phase 8). No CLI yet (A0 §9, §12.6: a product decision).
 */
import type { Doc } from '../../engine/types.ts';
import { mermaidToDoc } from '../../io/mermaid.ts';
import { jsonToDoc } from '../../io/serialize.ts';
import { codeToDoc } from '../../dsl/index.ts';
import { ALGORITHM_VERSION } from '../fingerprint.ts';
import { semanticGraphOfDoc } from './ir/adapters.ts';
import type { PenaltyVector } from './objective/penalty.ts';
import type { SceneIR } from './scene.ts';
import { buildSolveState } from './state/build.ts';
import type { Trace } from './state/types.ts';
import { emitDoc } from './emit/doc.ts';
import { emitScene, emitSceneProvenance } from './emit/scene.ts';

export type * from './scene.ts';
export { docOfScene, sceneToSvg } from './emit/svg.ts';
export { emitScene, emitSceneProvenance } from './emit/scene.ts';

/** The compiler's own version: bump it when a request's scene or result changes for the same `ALGORITHM_VERSION`. */
export const COMPILER_VERSION = '0.1';

export type InputFormat = 'mermaid' | 'dsl' | 'plota-json';
export type Profile = 'interactive' | 'draft' | 'export' | 'best';
const PROFILES: readonly Profile[] = ['interactive', 'draft', 'export', 'best'];

export interface CompileRequest {
  /** Mermaid text, Plota DSL, or a Plota document as JSON */
  source: string;
  format: InputFormat;
  /** overrides the declared direction (Mermaid word) */
  direction?: 'TD' | 'TB' | 'BT' | 'LR' | 'RL';
  /** budget/quality profile (§9); default 'export' — today's import quality */
  profile?: Profile;
  /** explicit budget: steps decide, ms only stop (§3.6) */
  budget?: { steps?: number; ms?: number };
  /** record the move trace and provenance (WP-12/14) */
  trace?: boolean;
  /** abbreviate verbose labels into mnemonic codes and emit a companion legend table */
  compactLegend?: 'auto' | boolean;
}

export interface Diagnostic { level: 'error' | 'warning' | 'info'; code: string; message: string; at?: { line: number; column?: number } }

export interface CompileResult {
  /** false: unreadable input (no scene) */
  ok: boolean;
  scene: SceneIR | null;
  /** the editor's document, geometry from the scene (for the canvas and Tidy) */
  doc: Doc | null;
  /** the verified objective of the scene (§5.4) */
  penalty: PenaltyVector | null;
  diagnostics: Diagnostic[];
  trace: Trace | null;
  /** ALGORITHM_VERSION and the compiler's own */
  version: { algorithm: string; compiler: string };
}

const VERSION = { algorithm: ALGORITHM_VERSION, compiler: COMPILER_VERSION };

/** A Mermaid flowchart's header with its direction word replaced; null when the source has no flowchart header. */
function mermaidWithDirection(src: string, dir: string): string | null {
  const lines = src.split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*(flowchart|graph)\b/i.test(l));
  if (at < 0) return null;
  lines[at] = lines[at].replace(/^(\s*(?:flowchart|graph))(\s+[A-Za-z]{2}\b)?/i, `$1 ${dir}`);
  return lines.join('\n');
}

/** DSL source with its `direction:` directive set (the DSL lays out down or right). */
function dslWithDirection(src: string, dir: 'down' | 'right'): string {
  const re = /^([ \t]*direction[ \t]*:).*$/mi;
  return re.test(src) ? src.replace(re, `$1 ${dir}`) : `direction: ${dir}\n${src}`;
}

/** Read the request into a laid-out document, today's way. */
function read(req: CompileRequest, diagnostics: Diagnostic[]): Doc | null {
  if (req.format === 'mermaid') {
    let src = req.source;
    if (req.direction) {
      const next = mermaidWithDirection(src, req.direction);
      if (next === null) diagnostics.push({ level: 'warning', code: 'direction-ignored', message: 'direction applies to flowcharts only' });
      else src = next;
    }
    const r = mermaidToDoc(src, req.compactLegend !== undefined ? { compactLegend: req.compactLegend } : {});
    if (!r.ok) { diagnostics.push({ level: 'error', code: 'parse', message: r.error }); return null; }
    for (const w of r.warnings) diagnostics.push({ level: 'warning', code: 'mermaid', message: w });
    return r.doc;
  }
  if (req.format === 'dsl') {
    let src = req.source;
    if (req.direction) {
      const across = req.direction === 'LR' || req.direction === 'RL';
      if (req.direction === 'BT' || req.direction === 'RL') {
        diagnostics.push({ level: 'warning', code: 'direction-approximated', message: `the DSL lays out down or right: ${req.direction} drawn ${across ? 'right' : 'down'}` });
      }
      src = dslWithDirection(src, across ? 'right' : 'down');
    }
    const r = codeToDoc(src);
    for (const d of r.diagnostics) {
      diagnostics.push({ level: d.severity, code: 'dsl', message: d.message, at: { line: d.line, column: d.col } });
    }
    return r.ok ? r.doc : null;
  }
  if (req.format === 'plota-json') {
    if (req.direction) diagnostics.push({ level: 'info', code: 'direction-ignored', message: 'a saved document is drawn as saved' });
    const r = jsonToDoc(req.source);
    if (!r.ok) { diagnostics.push({ level: 'error', code: 'parse', message: r.error }); return null; }
    for (const w of r.warnings) diagnostics.push({ level: 'info', code: 'json', message: w });
    return r.doc;
  }
  diagnostics.push({ level: 'error', code: 'format', message: `unknown input format ${String(req.format)}` });
  return null;
}

/**
 * Compile a diagram. A pure function of the request and the compiler version:
 * the same request gives a byte-identical scene (pinned by the tests).
 */
export function compile(req: CompileRequest): CompileResult {
  const diagnostics: Diagnostic[] = [];
  const fail = (): CompileResult => ({ ok: false, scene: null, doc: null, penalty: null, diagnostics, trace: null, version: VERSION });
  if (req.profile !== undefined && !PROFILES.includes(req.profile)) {
    diagnostics.push({ level: 'error', code: 'profile', message: `unknown profile ${String(req.profile)}` });
    return fail();
  }
  const doc = read(req, diagnostics);
  if (!doc) return fail();
  try {
    const g = semanticGraphOfDoc(doc);
    const s = buildSolveState(g, doc);
    const scene = emitScene(s, doc);
    const trace: Trace | null = req.trace ? { entries: s.trace.entries, provenance: emitSceneProvenance(s, doc) } : null;
    return { ok: true, scene, doc: emitDoc(s, doc), penalty: s.penalty, diagnostics, trace, version: VERSION };
  } catch (err) {
    // an invariant of the IR or the state failed: the CLI's internal error (A0 §9, exit 70)
    diagnostics.push({ level: 'error', code: 'internal', message: (err as Error).message });
    return fail();
  }
}
