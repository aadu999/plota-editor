/**
 * Repository → architecture diagrams. Pure modules (no filesystem): the
 * analyzer reads `RepoFiles`; `./scan.ts` (Node only) builds those from disk
 * and is imported separately by the CLI and the MCP server.
 */
export { REPO_MODEL_SCHEMA, emptyModel, normalizeModel, evText } from './model.ts';
export type {
  RepoModel, Component, ComponentType, Relation, RelationKind, CloudResource, CloudProvider, ComposeService,
  K8sResource, CiPipeline, CiJob, Entity, EntityRelation, Route, ModuleNode, ModuleEdge, Evidence, IacSource,
} from './model.ts';
export { memoryFiles } from './files.ts';
export type { RepoFiles } from './files.ts';
export { analyzeRepo } from './analyze.ts';
export type { AnalyzeOptions } from './analyze.ts';
export { DIAGRAM_KINDS, KIND_LABEL, parseKinds, repoDiagrams, summaryMarkdown, shortLabel } from './generate.ts';
export type { DiagramKind, RepoDiagram, ArchSpec, ErdSpec, MermaidSpec } from './generate.ts';
export { renderRepoDiagram, archToDsl, archToMermaid, archVariants, erdToDsl, lintDoc, bestArrangement } from './render.ts';
export type { Rendered } from './render.ts';
