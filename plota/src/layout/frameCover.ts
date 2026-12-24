/**
 * A frame drawn over a shape that is not in it.
 *
 * A frame (a region, a VPC, a C4 system boundary — any shape that other shapes
 * name as their `parent`) says "these belong together". A shape lying on the
 * frame's rectangle that is not one of its members says the opposite of what
 * the document means: the reader sees "Users" inside the system boundary.
 *
 * The sibling-overlap check (`evaluate.ts`) compares shapes with one parent;
 * this one compares every frame with every shape at any depth that is neither
 * inside it nor one of its ancestors, so a nested frame (a subnet inside a VPC)
 * over a shape of another branch is caught as well. Hidden shapes, and the
 * sequence diagram's lifelines, activations and fragments (anchored or nested
 * by design), are left out.
 */
import type { DNode, Doc, ID } from '../engine/types.ts';

const SEQUENCE = new Set(['lifeline', 'activation', 'fragment']);

export interface FrameCover {
  /** the frame */
  frame: ID;
  /** the shape on it that is not one of its members */
  node: ID;
}

/**
 * Every (frame, non-member) pair whose rectangles overlap, or come closer than
 * `margin` px. A frame is a visible shape with at least one visible member.
 */
export function frameCovers(doc: Pick<Doc, 'nodes'>, margin = 0): FrameCover[] {
  const nodes = doc.nodes;
  const shown = Object.values(nodes).filter((n) => !n.hidden && !SEQUENCE.has(n.kind));
  const parentOf = (n: DNode): DNode | undefined => {
    const p = n.parent ? nodes[n.parent] : undefined;
    return p && !p.hidden ? p : undefined;
  };
  const ancestors = new Map<ID, Set<ID>>();
  for (const n of shown) {
    const up = new Set<ID>();
    for (let p = parentOf(n); p && !up.has(p.id); p = parentOf(p)) up.add(p.id);
    ancestors.set(n.id, up);
  }
  const frames = new Set<ID>();
  for (const n of shown) { const p = parentOf(n); if (p && !SEQUENCE.has(p.kind)) frames.add(p.id); }
  const E = 0.5;
  const out: FrameCover[] = [];
  for (const fid of frames) {
    const f = nodes[fid];
    const fUp = ancestors.get(fid) ?? new Set<ID>();
    for (const n of shown) {
      if (n.id === fid || fUp.has(n.id) || ancestors.get(n.id)?.has(fid)) continue;
      const ix = Math.min(f.x + f.w, n.x + n.w) - Math.max(f.x, n.x) + margin;
      const iy = Math.min(f.y + f.h, n.y + n.h) - Math.max(f.y, n.y) + margin;
      if (ix > E && iy > E) out.push({ frame: fid, node: n.id });
    }
  }
  return out;
}

/** The overlapping pairs the sibling check does not see: frame and shape with different parents. */
export function crossFrameCovers(doc: Pick<Doc, 'nodes'>): number {
  const parent = (id: ID): ID => {
    const n = doc.nodes[id];
    const p = n.parent ? doc.nodes[n.parent] : undefined;
    return p && !p.hidden ? p.id : '';
  };
  return frameCovers(doc).filter((c) => parent(c.frame) !== parent(c.node)).length;
}
