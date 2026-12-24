/**
 * The two or three AI actions that actually make sense for one selected node.
 *
 * Pure: `nodeActions(doc, id)` reads the node's context (shape, degree, label,
 * geometry, neighbours) and returns ready-made op plans. The canvas overlay
 * just draws them. Keeping it here means the same list is reachable from the
 * command registry and, later, from the MCP server.
 */
import type { Doc, ID } from '../engine/types';
import type { Op } from './ops.ts';
import { isQuestionLike, NON_FLOW, TERMINAL } from './shapeRules.ts';
import { labelOf, shorten, textWidth } from './text.ts';
import { smartConnect } from './semantic.ts';
import type { VectorLookup } from './semantic.ts';
import { labelOps } from './labels.ts';

export interface NodeAction {
  id: string;
  title: string;
  hint: string;
  ops: Op[];
}

export function nodeActions(doc: Doc, id: ID, vectors?: VectorLookup): NodeAction[] {
  const n = doc.nodes[id];
  if (!n) return [];
  const outs = Object.values(doc.edges).filter((e) => e.from.node === id);
  const ins = Object.values(doc.edges).filter((e) => e.to.node === id);
  const out: NodeAction[] = [];

  // a decision that only goes one way
  if (n.kind === 'decision' && outs.length < 2) {
    const missing = outs.some((e) => /^n/i.test(e.label ?? '')) ? 'Yes' : 'No';
    out.push({
      id: 'missing-branch',
      title: `Add the “${missing}” branch`,
      hint: 'A decision needs at least two labelled outcomes',
      ops: [
        { op: 'add_node', args: { id: 'branch', kind: missing === 'No' ? 'stop' : 'process', text: missing === 'No' ? 'Stop' : 'Continue', x: Math.round(n.x + n.w + 100), y: n.y } },
        { op: 'connect', args: { from: id, to: 'branch', label: missing, styleKey: missing === 'No' ? 'fail' : 'pass' } },
      ],
    });
  }

  // unlabelled branches out of a decision
  const bare = outs.filter((e) => !(e.label ?? '').trim());
  if (n.kind === 'decision' && bare.length && outs.length >= 2) {
    const used = outs.map((e) => (e.label ?? '').toLowerCase());
    out.push({
      id: 'label-branches',
      title: `Label ${bare.length} bare branch${bare.length === 1 ? '' : 'es'}`,
      hint: 'Every branch out of a decision needs a condition',
      ops: bare.map((e, i) => {
        const want = used.some((l) => l.startsWith('y')) || i > 0 ? 'No' : 'Yes';
        return { op: 'update_edge' as const, args: { id: e.id, label: want, styleKey: want === 'No' ? 'fail' : 'pass' } };
      }),
    });
  }

  // phrased as a question but drawn as something else
  if (n.kind !== 'decision' && !NON_FLOW.has(n.kind) && !TERMINAL.has(n.kind) && isQuestionLike(n.text ?? '')) {
    out.push({
      id: 'to-decision',
      title: 'Make it a decision',
      hint: 'The label asks a question',
      ops: [{ op: 'morph_node', args: { id, kind: 'decision' } }],
    });
  }

  // dead end that is not a terminator
  if (!outs.length && !TERMINAL.has(n.kind) && !NON_FLOW.has(n.kind)) {
    const [best] = smartConnect(doc, id, { vectors, limit: 1 });
    if (best) {
      out.push({
        id: 'smart-connect',
        title: `Connect to “${shorten(labelOf(doc.nodes[best.to === id ? best.from : best.to]), 22)}”`,
        hint: best.reasons.join(', ') || 'closest related shape',
        ops: best.ops,
      });
    }
    out.push({
      id: 'next-step',
      title: 'Add the next step',
      hint: 'Creates a process below and connects it',
      ops: [
        { op: 'add_node', args: { id: 'next', kind: 'process', text: 'Next step', x: n.x, y: Math.round(n.y + n.h + 90) } },
        { op: 'connect', args: { from: id, to: 'next' } },
      ],
    });
  }

  // nothing points at it
  if (!ins.length && n.kind !== 'start' && !NON_FLOW.has(n.kind)) {
    const [best] = smartConnect(doc, id, { vectors, limit: 1 });
    if (best && best.to === id) {
      out.push({
        id: 'connect-inbound',
        title: `Connect from “${shorten(labelOf(doc.nodes[best.from]), 22)}”`,
        hint: 'Nothing flows into this shape',
        ops: best.ops,
      });
    }
  }

  // the label does not fit
  const fontSize = n.style?.fontSize ?? doc.theme.node[n.styleKey ?? n.kind]?.fontSize ?? 15.5;
  if ((n.text ?? '').length > 3 && textWidth(n.text ?? '', fontSize) > (n.w - 24) * 2) {
    const ops = labelOps(doc, [id], 'shorten-to-fit');
    if (ops.length) out.push({ id: 'shorten', title: 'Shorten the label to fit', hint: 'The text overflows its box', ops });
  }

  return out.slice(0, 3);
}
