/** The layout compiler's objective (A0 PR 2). See `docs/internal/architecture/A0-layout-compiler.md` §5. */
export * from './penalty.ts';
export { contentBox, declaredOf, doubledRuns, evaluateDoc, ridesOf, type Evaluation, type EvaluationContext } from './evaluate.ts';
export {
  drawnVertices, outlineOf, reviewDefects, reviewGeometry, type ReviewGeometry, type ReviewItem, type ReviewReport,
} from './review.ts';
export {
  recordShadow, setShadowSink, shadowActive, shadowSession,
  type ShadowCandidate, type ShadowDecision, type ShadowSeen, type ShadowSession, type ShadowSink, type ShadowSite,
} from './shadow.ts';
