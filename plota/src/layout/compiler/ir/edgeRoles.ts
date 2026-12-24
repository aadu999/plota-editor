/**
 * Edge roles (A0 PR 7.2): what a connector *means* to the composition, as a
 * contract the constructor keeps — not an objective weight. The review
 * (`plota_technical_progress_review.md` §20) asked for this vocabulary; the
 * constructor (`placement/construct.ts`) reads it:
 *
 *  - **primary** — on the spine: drawn straight, on the main axis;
 *  - **success** — a decision's positive outcome (Yes, pass, ok …): continues
 *    the spine where it can (`spineEdgeWeight` keeps the spine off the
 *    failure side);
 *  - **failure** / **exception** — a negative outcome (No, fail …) or an
 *    error path (error, timeout …): goes beside the decision, on its row when
 *    the outcome is fed by nothing else;
 *  - **alternative** — another labelled outcome of a decision (Embeddings,
 *    Records …): beside or below, as the ordering finds it;
 *  - **retry** / **return** — against the spine (a structural return,
 *    `ir/roles.ts`; retry when its label or its target says so): drawn up a
 *    return corridor beside the run it closes, both ends on the corridor's
 *    side;
 *  - **merge** — into a shape several branches meet at (a reconvergence's
 *    merge or a fan-in hub): the merge centred under its feeders;
 *  - **neutral** — anything else.
 *
 * Labels are read in English; an unlabelled edge's role comes from structure
 * alone. Sources: the conventions are standard flowchart practice (ISO 5807,
 * "Information processing — documentation symbols and conventions", 1985:
 * the main line of flow and its exits); "the return goes up the side" is P4
 * (`70-…`, a public principle); the vocabulary, the word lists and the
 * precedence are ours.
 */
import type { Spine } from './spine.ts';
import type { StructuralRoles } from './roles.ts';
import type { SemanticAnalysis, SemanticEdge, SemanticGraph } from './types.ts';

export type EdgeRole =
  | 'primary' | 'alternative' | 'success' | 'failure' | 'retry' | 'return' | 'merge' | 'exception' | 'neutral';

const SUCCESS = /^(y|yes|pass(ed|es)?|ok(ay)?|true|success(ful)?|succeed(ed|s)?|approved?|accept(ed)?|valid|healthy|done|complete(d)?|found|match(ed|es)?|available|allowed|granted|covered|fixed|recovered|resolved)\b/i;
const FAILURE = /^(n|no|not\b|fail(s|ed|ure)?|false|invalid|reject(ed)?|den(y|ied)|declined?|unhealthy|missing|not found|unavailable|blocked|refused|incomplete)\b/i;
const EXCEPTION = /\b(error|exception|time ?out|timed out|abort(ed)?|crash(ed)?|panic|fault)\b/i;
const RETRY = /\b(retry|retries|re-try|try again|again|loop|repeat|backoff|resend|redo)\b/i;

/** The role a label alone gives an edge (null: the label says nothing). */
export function labelRole(label: string | null, styleKey: string | null = null): EdgeRole | null {
  const t = (label ?? '').trim();
  if (t) {
    if (RETRY.test(t)) return 'retry';
    if (EXCEPTION.test(t)) return 'exception';
    if (FAILURE.test(t)) return 'failure';
    if (SUCCESS.test(t)) return 'success';
  }
  if (styleKey === 'pass') return 'success';
  if (styleKey === 'fail') return 'failure';
  if (styleKey === 'retry') return 'retry';
  return null;
}

/**
 * The spine's length of one edge by its role (`spineOf`'s per-edge weight):
 * a failure, exception or retry outcome is never the main line when another
 * way through exists — its length is negative, as long as every positive
 * edge of the graph together, so a path that avoids one is always longer.
 * Ours.
 */
export function spineEdgeWeight(g: SemanticGraph, base: (e: SemanticEdge) => number): (e: SemanticEdge) => number {
  const total = g.edges.reduce((s, e) => s + Math.max(0, base(e)), 0) + 1;
  const outs = new Map<string, SemanticEdge[]>();
  for (const e of g.edges) if (!e.selfLoop) (outs.get(e.from) ?? outs.set(e.from, []).get(e.from)!).push(e);
  const hasSink = g.nodes.some((n) => !n.container && !(outs.get(n.id)?.length));
  const reachesSinkAvoiding = (start: string, avoid: string): boolean => {
    if (!hasSink) return true;
    const seen = new Set<string>([avoid]);
    const stack = [start];
    while (stack.length) {
      const u = stack.pop()!;
      if (seen.has(u)) continue;
      seen.add(u);
      const next = outs.get(u) ?? [];
      if (!next.length) return true;
      for (const e of next) if (!seen.has(e.to)) stack.push(e.to);
    }
    return false;
  };
  return (e) => {
    const r = labelRole(e.label, e.styleKey);
    if (r === 'failure' || r === 'exception' || r === 'retry') {
      const alt = (outs.get(e.from) ?? []).some((o) => {
        if (o.id === e.id) return false;
        const ro = labelRole(o.label, o.styleKey);
        return ro !== 'failure' && ro !== 'exception' && ro !== 'retry' && reachesSinkAvoiding(o.to, e.from);
      });
      if (alt) return -total;
    }
    return base(e);
  };
}

/** Every edge's role, in edge order. */
export function edgeRoles(g: SemanticGraph, a: SemanticAnalysis, spine: Spine, roles: StructuralRoles): EdgeRole[] {
  const onSpine = new Set(spine.edges);
  const returns = new Set(roles.returns);
  const decisions = new Set(a.decisions.filter((d) => d.branches.length > 1).map((d) => d.decision));
  const merges = new Set<string>([...a.reconvergences.map((r) => r.merge), ...a.fanIn.map((f) => f.hub)]);
  return g.edges.map((e) => {
    const said = labelRole(e.label, e.styleKey);
    if (returns.has(e.id)) return said === 'retry' || RETRY.test(g.nodes[g.nodeIndex.get(e.from)!].label) ? 'retry' : 'return';
    if (said === 'retry') return 'retry';
    if (said) return said;
    if (onSpine.has(e.id)) return 'primary';
    if (merges.has(e.to)) return 'merge';
    if (decisions.has(e.from) && e.label) return 'alternative';
    return 'neutral';
  });
}
