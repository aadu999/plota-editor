/**
 * Deterministic Vision Connector Topology Solver.
 * Chains detected line segments across orthogonal corners, snaps endpoints to
 * nearest node faces (N/E/S/W), resolves arrowhead directionality, and attaches
 * floating OCR edge labels to the closest connector segment.
 */

export interface VisionBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VisionSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Optional arrowhead tip detected near (x1,y1) or (x2,y2). */
  arrowAt?: 'start' | 'end' | 'both' | 'none';
}

export interface VisionTextLabel {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SolvedConnector {
  from: string;
  to: string;
  fromPort: 'N' | 'E' | 'S' | 'W';
  toPort: 'N' | 'E' | 'S' | 'W';
  label?: string;
  points: Array<{ x: number; y: number }>;
}

const dist = (ax: number, ay: number, bx: number, by: number): number =>
  Math.hypot(ax - bx, ay - by);

function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-6) return dist(px, py, ax, ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return dist(px, py, ax + t * dx, ay + t * dy);
}

function snapPointToNode(
  px: number,
  py: number,
  nodes: VisionBox[],
  maxDist: number,
): { nodeId: string; port: 'N' | 'E' | 'S' | 'W'; d: number } | null {
  let best: { nodeId: string; port: 'N' | 'E' | 'S' | 'W'; d: number } | null = null;
  for (const n of nodes) {
    const ports: Array<{ port: 'N' | 'E' | 'S' | 'W'; x: number; y: number }> = [
      { port: 'N', x: n.x + n.w / 2, y: n.y },
      { port: 'E', x: n.x + n.w, y: n.y + n.h / 2 },
      { port: 'S', x: n.x + n.w / 2, y: n.y + n.h },
      { port: 'W', x: n.x, y: n.y + n.h / 2 },
    ];
    // Also consider distance to box perimeter so wide boxes snap cleanly
    const clampedX = Math.max(n.x, Math.min(n.x + n.w, px));
    const clampedY = Math.max(n.y, Math.min(n.y + n.h, py));
    const boxDist = dist(px, py, clampedX, clampedY);
    if (boxDist > maxDist) continue;
    let bestPort = ports[0];
    let minPortD = Infinity;
    for (const p of ports) {
      const pd = dist(px, py, p.x, p.y);
      if (pd < minPortD) {
        minPortD = pd;
        bestPort = p;
      }
    }
    if (!best || boxDist < best.d) {
      best = { nodeId: n.id, port: bestPort.port, d: boxDist };
    }
  }
  return best;
}

/**
 * Chain raw orthogonal/diagonal line segments into connected polylines, snap to
 * nodes, determine `from -> to` direction, and attach nearby edge labels.
 */
export function solveVisionTopology(
  nodes: VisionBox[],
  segments: VisionSegment[],
  floatingLabels: VisionTextLabel[] = [],
  opts: { cornerTolerancePx?: number; snapDistancePx?: number; labelDistancePx?: number } = {},
): SolvedConnector[] {
  const cornerTol = opts.cornerTolerancePx ?? 16;
  const snapDist = opts.snapDistancePx ?? 38;
  const labelDist = opts.labelDistancePx ?? 32;

  const unused = segments.map((s, idx) => ({ ...s, idx }));
  const chains: Array<{ pts: Array<{ x: number; y: number }>; arrowTips: Array<{ x: number; y: number }> }> = [];

  const tipsOf = (s: VisionSegment): Array<{ x: number; y: number }> => {
    const tips: Array<{ x: number; y: number }> = [];
    if (s.arrowAt === 'start' || s.arrowAt === 'both') tips.push({ x: s.x1, y: s.y1 });
    if (s.arrowAt === 'end' || s.arrowAt === 'both') tips.push({ x: s.x2, y: s.y2 });
    return tips;
  };

  while (unused.length) {
    const seed = unused.shift()!;
    const pts = [{ x: seed.x1, y: seed.y1 }, { x: seed.x2, y: seed.y2 }];
    const arrowTips = tipsOf(seed);

    let extended = true;
    while (extended) {
      extended = false;
      const head = pts[0];
      const tail = pts[pts.length - 1];
      for (let i = 0; i < unused.length; i++) {
        const s = unused[i];
        if (dist(tail.x, tail.y, s.x1, s.y1) <= cornerTol) {
          pts.push({ x: s.x2, y: s.y2 });
          arrowTips.push(...tipsOf(s));
          unused.splice(i, 1);
          extended = true;
          break;
        }
        if (dist(tail.x, tail.y, s.x2, s.y2) <= cornerTol) {
          pts.push({ x: s.x1, y: s.y1 });
          arrowTips.push(...tipsOf(s));
          unused.splice(i, 1);
          extended = true;
          break;
        }
        if (dist(head.x, head.y, s.x2, s.y2) <= cornerTol) {
          pts.unshift({ x: s.x1, y: s.y1 });
          arrowTips.push(...tipsOf(s));
          unused.splice(i, 1);
          extended = true;
          break;
        }
        if (dist(head.x, head.y, s.x1, s.y1) <= cornerTol) {
          pts.unshift({ x: s.x2, y: s.y2 });
          arrowTips.push(...tipsOf(s));
          unused.splice(i, 1);
          extended = true;
          break;
        }
      }
    }
    chains.push({ pts, arrowTips });
  }

  const out: SolvedConnector[] = [];
  const usedLabels = new Set<number>();

  for (const ch of chains) {
    const startPt = ch.pts[0];
    const endPt = ch.pts[ch.pts.length - 1];
    const startSnap = snapPointToNode(startPt.x, startPt.y, nodes, snapDist);
    const endSnap = snapPointToNode(endPt.x, endPt.y, nodes, snapDist);
    if (!startSnap || !endSnap || startSnap.nodeId === endSnap.nodeId) continue;

    // Reverse if an arrowhead tip sits at startPt rather than endPt
    const arrowAtStart = ch.arrowTips.some((t) => dist(t.x, t.y, startPt.x, startPt.y) <= cornerTol);
    const arrowAtEnd = ch.arrowTips.some((t) => dist(t.x, t.y, endPt.x, endPt.y) <= cornerTol);
    const reverse = arrowAtStart && !arrowAtEnd;
    const fromSnap = reverse ? endSnap : startSnap;
    const toSnap = reverse ? startSnap : endSnap;
    const points = reverse ? [...ch.pts].reverse() : ch.pts;

    let attachedLabel: string | undefined;
    let bestLabelD = labelDist;
    floatingLabels.forEach((lbl, li) => {
      if (usedLabels.has(li)) return;
      const cx = lbl.x + lbl.w / 2;
      const cy = lbl.y + lbl.h / 2;
      for (let k = 0; k + 1 < points.length; k++) {
        const d = pointToSegDist(cx, cy, points[k].x, points[k].y, points[k + 1].x, points[k + 1].y);
        if (d < bestLabelD) {
          bestLabelD = d;
          attachedLabel = lbl.text.trim();
        }
      }
    });
    if (attachedLabel) {
      const idx = floatingLabels.findIndex((l) => l.text.trim() === attachedLabel);
      if (idx >= 0) usedLabels.add(idx);
    }

    out.push({
      from: fromSnap.nodeId,
      to: toSnap.nodeId,
      fromPort: fromSnap.port,
      toPort: toSnap.port,
      ...(attachedLabel ? { label: attachedLabel } : {}),
      points,
    });
  }

  return out;
}
