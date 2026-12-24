/**
 * Force-directed layout (Fruchterman-Reingold) with a deterministic seed.
 *
 * Two things make this usable on a diagram rather than a point cloud:
 *   - repulsion is bucketed on a grid, so 500 shapes cost roughly O(n) a step
 *     instead of O(n^2);
 *   - a separation pass afterwards pushes overlapping *boxes* apart, because
 *     shapes here have real width and height, not a radius.
 *
 * The same seed and the same input always give the same output.
 */
import type { LayoutEdge, LayoutNode, Placement, SpacingOptions } from '../types.ts';

export interface ForceInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  spacing: SpacingOptions;
  originX: number;
  originY: number;
  seed: number;
  iterations?: number;
  /** start from where the shapes already are (preserve-intent path) */
  warmStart?: boolean;
}

/** mulberry32 - small, fast, and identical across runs. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface P { id: string; x: number; y: number; w: number; h: number; fx: number; fy: number }

/** Push overlapping boxes apart until they clear, or the pass budget runs out. */
export function separate(items: P[], gap: number, passes = 60): void {
  for (let pass = 0; pass < passes; pass++) {
    let hit = 0;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const ox = (a.w + b.w) / 2 + gap - Math.abs(a.x - b.x);
        const oy = (a.h + b.h) / 2 + gap - Math.abs(a.y - b.y);
        if (ox <= 0 || oy <= 0) continue;
        hit++;
        if (ox < oy) {
          const s = (a.x <= b.x ? -1 : 1) * ox / 2;
          a.x += s; b.x -= s;
        } else {
          const s = (a.y <= b.y ? -1 : 1) * oy / 2;
          a.y += s; b.y -= s;
        }
      }
    }
    if (!hit) return;
  }
}

export function force(input: ForceInput): { placements: Placement[] } {
  const { nodes, spacing } = input;
  const n = nodes.length;
  if (!n) return { placements: [] };
  const rnd = prng(input.seed);

  const avgW = nodes.reduce((s, x) => s + x.w, 0) / n;
  const avgH = nodes.reduce((s, x) => s + x.h, 0) / n;
  const k = Math.max(60, Math.sqrt((avgW + spacing.nodeGap) * (avgH + spacing.nodeGap)));
  const radius = k * Math.sqrt(n) * 0.6;

  const items: P[] = nodes.map((no, i) => {
    if (input.warmStart) return { id: no.id, x: no.x + no.w / 2, y: no.y + no.h / 2, w: no.w, h: no.h, fx: 0, fy: 0 };
    const a = (i / n) * Math.PI * 2;
    return {
      id: no.id,
      x: Math.cos(a) * radius + (rnd() - 0.5) * k,
      y: Math.sin(a) * radius + (rnd() - 0.5) * k,
      w: no.w, h: no.h, fx: 0, fy: 0,
    };
  });
  const index = new Map(items.map((p, i) => [p.id, i]));
  const links = input.edges
    .filter((e) => e.from !== e.to && index.has(e.from) && index.has(e.to))
    .map((e) => [index.get(e.from)!, index.get(e.to)!] as [number, number]);

  const iterations = input.iterations ?? Math.max(120, Math.min(400, Math.round(6000 / Math.sqrt(n))));
  const cell = k * 2.2;
  let temp = k * 1.6;
  const cool = temp / (iterations + 1);

  for (let step = 0; step < iterations; step++) {
    for (const p of items) { p.fx = 0; p.fy = 0; }

    // repulsion, restricted to neighbouring grid cells
    const buckets = new Map<string, P[]>();
    for (const p of items) {
      const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
      const b = buckets.get(key);
      if (b) b.push(p); else buckets.set(key, [p]);
    }
    for (const p of items) {
      const gx = Math.floor(p.x / cell);
      const gy = Math.floor(p.y / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const b = buckets.get(`${gx + dx},${gy + dy}`);
          if (!b) continue;
          for (const q of b) {
            if (q === p) continue;
            let ddx = p.x - q.x;
            let ddy = p.y - q.y;
            let d2 = ddx * ddx + ddy * ddy;
            if (d2 < 1e-6) { ddx = (rnd() - 0.5) * 0.1; ddy = (rnd() - 0.5) * 0.1; d2 = 0.01; }
            const d = Math.sqrt(d2);
            const f = (k * k) / d;
            p.fx += (ddx / d) * f;
            p.fy += (ddy / d) * f;
          }
        }
      }
    }

    // attraction along edges
    for (const [a, b] of links) {
      const p = items[a];
      const q = items[b];
      const ddx = p.x - q.x;
      const ddy = p.y - q.y;
      const d = Math.max(0.01, Math.hypot(ddx, ddy));
      const f = (d * d) / k;
      const ux = (ddx / d) * f;
      const uy = (ddy / d) * f;
      p.fx -= ux; p.fy -= uy;
      q.fx += ux; q.fy += uy;
    }

    // weak gravity keeps disconnected components from drifting away
    for (const p of items) {
      p.fx -= p.x * 0.012;
      p.fy -= p.y * 0.012;
      const d = Math.max(0.01, Math.hypot(p.fx, p.fy));
      const m = Math.min(d, temp);
      p.x += (p.fx / d) * m;
      p.y += (p.fy / d) * m;
    }
    temp -= cool;
  }

  separate(items, spacing.nodeGap * 0.6, n > 300 ? 20 : 60);

  let x0 = Infinity;
  let y0 = Infinity;
  for (const p of items) { x0 = Math.min(x0, p.x - p.w / 2); y0 = Math.min(y0, p.y - p.h / 2); }
  return {
    placements: items.map((p) => ({
      id: p.id,
      x: Math.round(input.originX + p.x - p.w / 2 - x0),
      y: Math.round(input.originY + p.y - p.h / 2 - y0),
      w: p.w,
      h: p.h,
    })),
  };
}
