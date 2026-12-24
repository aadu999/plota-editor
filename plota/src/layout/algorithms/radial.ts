/**
 * Radial layout: concentric rings around one focus.
 *
 * Ring r holds everything at BFS distance r from the focus. Angular space is
 * handed out in proportion to how many leaves a subtree eventually carries, so
 * a heavy branch gets a wide wedge and a single child does not fan out across
 * half the circle. Each ring's radius is grown until the shapes on it fit
 * without touching.
 */
import type { LayoutEdge, LayoutNode, Placement, SpacingOptions } from '../types.ts';

export interface RadialInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  spacing: SpacingOptions;
  originX: number;
  originY: number;
  /** the middle; otherwise the most connected shape */
  focus?: string;
}

export interface RadialOutput {
  placements: Placement[];
  rank: Record<string, number>;
  focus: string;
}

export function radial(input: RadialInput): RadialOutput {
  const { nodes, spacing } = input;
  if (!nodes.length) return { placements: [], rank: {}, focus: '' };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of input.edges) {
    if (e.from === e.to || !adj.has(e.from) || !adj.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }
  const focus = (input.focus && byId.has(input.focus))
    ? input.focus
    : [...nodes].sort((a, b) => (adj.get(b.id)!.length - adj.get(a.id)!.length) || (a.id < b.id ? -1 : 1))[0].id;

  // BFS tree from the focus; unreachable shapes join the outermost ring
  const depth = new Map<string, number>([[focus, 0]]);
  const parent = new Map<string, string>();
  const kids = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const q = [focus];
  while (q.length) {
    const id = q.shift()!;
    for (const nb of adj.get(id)!) {
      if (depth.has(nb)) continue;
      depth.set(nb, depth.get(id)! + 1);
      parent.set(nb, id);
      kids.get(id)!.push(nb);
      q.push(nb);
    }
  }
  let orphanRing = Math.max(1, ...depth.values()) + 1;
  for (const n of nodes) {
    if (depth.has(n.id)) continue;
    depth.set(n.id, orphanRing);
    kids.get(focus)!.push(n.id);
    parent.set(n.id, focus);
  }
  orphanRing = Math.max(...depth.values());

  // leaf weight drives the wedge each subtree gets
  const weight = new Map<string, number>();
  const orderIds = [...nodes.map((n) => n.id)].sort((a, b) => (depth.get(b)! - depth.get(a)!));
  for (const id of orderIds) {
    const ks = kids.get(id)!;
    weight.set(id, ks.length ? ks.reduce((s, k) => s + (weight.get(k) ?? 1), 0) : 1);
  }

  const angle = new Map<string, number>([[focus, 0]]);
  const wedge = new Map<string, [number, number]>([[focus, [0, Math.PI * 2]]]);
  const stack = [focus];
  while (stack.length) {
    const id = stack.pop()!;
    const [a0, a1] = wedge.get(id)!;
    const ks = kids.get(id)!;
    if (!ks.length) continue;
    const total = ks.reduce((s, k) => s + weight.get(k)!, 0) || 1;
    let a = a0;
    for (const k of ks) {
      const span = ((a1 - a0) * weight.get(k)!) / total;
      wedge.set(k, [a, a + span]);
      angle.set(k, a + span / 2);
      stack.push(k);
      a += span;
    }
  }

  // ring radii: big enough that the shapes on the ring do not touch
  const rings = new Map<number, string[]>();
  for (const n of nodes) {
    const d = depth.get(n.id)!;
    const list = rings.get(d);
    if (list) list.push(n.id); else rings.set(d, [n.id]);
  }
  const maxRing = Math.max(...rings.keys());
  const radii: number[] = [0];
  for (let r = 1; r <= maxRing; r++) {
    const ids = rings.get(r) ?? [];
    const need = ids.reduce((s, id) => {
      const n = byId.get(id)!;
      return s + Math.hypot(n.w, n.h) * 0.62 + spacing.nodeGap;
    }, 0);
    const fromCircumference = need / (Math.PI * 2);
    const fromStep = radii[r - 1] + spacing.rankGap +
      Math.max(...ids.map((id) => Math.max(byId.get(id)!.w, byId.get(id)!.h)), 60) * 0.5;
    radii[r] = Math.max(fromCircumference, fromStep);
  }

  const placements: Placement[] = [];
  const rank: Record<string, number> = {};
  for (const n of nodes) {
    const d = depth.get(n.id)!;
    const a = angle.get(n.id) ?? 0;
    const cx = Math.cos(a - Math.PI / 2) * radii[d];
    const cy = Math.sin(a - Math.PI / 2) * radii[d];
    placements.push({ id: n.id, x: cx - n.w / 2, y: cy - n.h / 2, w: n.w, h: n.h });
    rank[n.id] = d;
  }
  const x0 = Math.min(...placements.map((p) => p.x));
  const y0 = Math.min(...placements.map((p) => p.y));
  for (const p of placements) {
    p.x = Math.round(p.x - x0 + input.originX);
    p.y = Math.round(p.y - y0 + input.originY);
  }
  return { placements, rank, focus };
}
