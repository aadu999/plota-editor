/**
 * The diagram DSL — public surface.
 *
 * `codeToDoc` and `docToCode` are the two halves of the round trip; everything
 * else here is for the editor, the templates and the AI modes.
 */
export type { DslMode } from './vocab.ts';
export { DSL_MODES, MODE_LABEL, isMode, SHAPE_ALIASES, resolveShape, resolveColor } from './vocab.ts';
export type {
  Attr, Diagnostic, DslProgram, EdgeStmt, EndRef, Field, GroupStmt, NodeStmt, Stmt,
} from './ast.ts';
export { walkEdges, walkNodes, slugify } from './ast.ts';
export { lex } from './lex.ts';
export type { Token } from './lex.ts';
export { parse, parseField, DIRECTIVES } from './parse.ts';
export { buildDoc, baseKind, humanise, parseAt } from './build.ts';
export type { BuildOptions, BuildResult } from './build.ts';
export { docToCode, regenerate, inferDocMode, identsFor, edgeOpOf } from './generate.ts';
export type { GenerateOptions } from './generate.ts';
export { resolveIcon, resolveIconId, ICON_WORDS } from './icons.ts';
export {
  layerLayout, layoutCloud, layoutErd, layoutSequence, gridPack, connectivityOrder,
} from './layout.ts';

import type { Doc } from '../engine/types';
import type { Diagnostic, DslProgram } from './ast.ts';
import { parse } from './parse.ts';
import { buildDoc } from './build.ts';
import type { BuildOptions } from './build.ts';
import { docToCode } from './generate.ts';

export interface CompileResult {
  doc: Doc;
  program: DslProgram;
  diagnostics: Diagnostic[];
  /** true when nothing worse than a warning came back */
  ok: boolean;
}

/**
 * Source → document. Never throws: a document always comes back, even from
 * broken source (whatever the parser could still read). Callers decide whether
 * to show it — the editor keeps the last good render when `ok` is false.
 */
export function codeToDoc(src: string, opts: BuildOptions = {}): CompileResult {
  const program = parse(src);
  const { doc } = buildDoc(program, opts);
  const errors = program.diagnostics.filter((d) => d.severity === 'error');
  return { doc, program, diagnostics: program.diagnostics, ok: errors.length === 0 };
}

/** Canonical re-print: `format(format(x)) === format(x)` for every input. */
export const formatCode = (src: string): string => docToCode(codeToDoc(src).doc);
