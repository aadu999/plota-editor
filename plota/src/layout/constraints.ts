/**
 * Constraint refinement: the pass that runs *after* an algorithm has placed the
 * shapes and before the result is accepted.
 *
 * Hard constraints are projected onto the placement and then re-checked; a hard
 * constraint the pass cannot satisfy is reported rather than silently dropped.
 * Soft preferences are applied as damped pulls, so a preference that fights a
 * hard constraint loses and one that fights another preference lands between
 * them. Overlap separation runs last and treats pinned shapes as immovable, so
 * "tidy the rest around what I fixed" actually works.
 */
import type {
  HardConstraint, LayoutNode, Placement, SoftPreference, SpacingOptions,
} from './types.ts';
import { weightOf } from './types.ts';

export interface RefineInput {
  nodes: LayoutNode[];
  placements: Placement[];
  hard: HardConstraint[];
  soft: SoftPreference[];
  spacing: SpacingOptions;
  /** id -> where the shape was before the run, for pins */
  origin: Map<string, { x: number; y: number }>;
  passes?: number;
}

export interface RefineResult {
  placements: Placement[];
  violations: string[];
}

const cx = (p: Placement): number => p.x + p.w / 2;
const cy = (p: Placement): number => p.y + p.h / 2;

/**
 * Neighbour pairs worth testing for overlap.
 *
 * Below a few hundred shapes the honest all-pairs loop is faster than building
 * an index; above it, boxes are bucketed onto a grid whose cell is the largest
 * shape, so only the 3x3 neighbourhood of each box is examined.
 */
export function candidatePairs(list: Placement[]): [Placement, Placement][] {
  const out: [Placement, Placement][] = [];
  if (list.length <= 220) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) out.push([list[i], list[j]]);
    return out;
  }
  const dims = list.map((p) => Math.max(p.w, p.h)).sort((a, b) => a - b);
  const p90 = dims[Math.min(dims.length - 1, Math.floor(dims.length * 0.9))] ?? 120;
  const cell = Math.max(40, p90);
  const buckets = new Map<string, Placement[]>();
  for (const p of list) {
    const x0 = Math.floor(p.x / cell);
    const x1 = Math.floor((p.x + p.w) / cell);
    const y0 = Math.floor(p.y / cell);
    const y1 = Math.floor((p.y + p.h) / cell);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const key = `${gx},${gy}`;
        const b = buckets.get(key);
        if (b) b.push(p); else buckets.set(key, [p]);
      }
    }
  }
  const seen = new Set<string>();
  for (const p of list) {
    const x0 = Math.floor(p.x / cell) - 1;
    const x1 = Math.floor((p.x + p.w) / cell) + 1;
    const y0 = Math.floor(p.y / cell) - 1;
    const y1 = Math.floor((p.y + p.h) / cell) + 1;
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        for (const q of buckets.get(`${gx},${gy}`) ?? []) {
          if (q === p) continue;
          const k = p.id < q.id ? `${p.id}|${q.id}` : `${q.id}|${p.id}`;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push([p, q]);
        }
      }
    }
  }
  return out;
}

/** Separation that never moves a pinned shape. */
export function separateBoxes(list: Placement[], frozen: Set<string>, gap: number, passes = 40): void {
  // the neighbourhood index is built once: a separation pass nudges boxes by a
  // fraction of their overlap, so who is near whom does not change under it,
  // and rebuilding the index every pass is what makes this quadratic in
  // practice rather than in theory
  const pairs = candidatePairs(list);
  for (let pass = 0; pass < passes; pass++) {
    let hit = 0;
    for (const [a, b] of pairs) {
      {
        const ox = (a.w + b.w) / 2 + gap - Math.abs(cx(a) - cx(b));
        const oy = (a.h + b.h) / 2 + gap - Math.abs(cy(a) - cy(b));
        if (ox <= 0 || oy <= 0) continue;
        const fa = frozen.has(a.id);
        const fb = frozen.has(b.id);
        if (fa && fb) continue;
        hit++;
        const share = fa || fb ? 1 : 0.5;
        if (ox < oy) {
          const s = (cx(a) <= cx(b) ? -1 : 1) * ox * share;
          if (!fa) a.x += s;
          if (!fb) b.x -= s;
        } else {
          const s = (cy(a) <= cy(b) ? -1 : 1) * oy * share;
          if (!fa) a.y += s;
          if (!fb) b.y -= s;
        }
      }
    }
    if (!hit) return;
  }
}

export function refine(input: RefineInput): RefineResult {
  const { spacing } = input;
  const list = input.placements.map((p) => ({ ...p }));
  const byId = new Map(list.map((p) => [p.id, p]));
  const passes = input.passes ?? 6;

  const pinned = new Set<string>();
  const childIds = new Set<string>();
  for (const n of input.nodes) if (n.parent) childIds.add(n.id);
  for (const c of input.hard) {
    if (c.type === 'pin') pinned.add(c.id);
    if (c.type === 'inContainer') childIds.add(c.id);
  }
  const topLevel = list.filter((p) => !childIds.has(p.id));

  const restorePins = (): void => {
    for (const id of pinned) {
      const p = byId.get(id);
      const o = input.origin.get(id);
      if (p && o) { p.x = o.x; p.y = o.y; }
    }
  };
  restorePins();

  for (let pass = 0; pass < passes; pass++) {
    const damp = 1 - pass / (passes + 1);

    // soft: alignment pulls
    for (const pref of input.soft) {
      if (pref.type !== 'alignRow' && pref.type !== 'alignColumn') continue;
      const members = pref.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
      if (members.length < 2) continue;
      const axis = pref.type === 'alignRow' ? 'y' : 'x';
      const centre = members.reduce((s, p) => s + (axis === 'y' ? cy(p) : cx(p)), 0) / members.length;
      const k = Math.min(0.9, 0.35 * weightOf(pref)) * damp;
      for (const p of members) {
        if (pinned.has(p.id)) continue;
        if (axis === 'y') p.y += (centre - cy(p)) * k;
        else p.x += (centre - cx(p)) * k;
      }
    }

    // soft: equal spacing along an axis
    for (const pref of input.soft) {
      if (pref.type !== 'equalSpacing') continue;
      const members = (pref.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[])
        .sort((a, b) => (pref.axis === 'x' ? a.x - b.x : a.y - b.y));
      if (members.length < 3) continue;
      const gaps: number[] = [];
      for (let i = 1; i < members.length; i++) {
        gaps.push(pref.axis === 'x'
          ? members[i].x - (members[i - 1].x + members[i - 1].w)
          : members[i].y - (members[i - 1].y + members[i - 1].h));
      }
      const want = gaps.reduce((s, g) => s + g, 0) / gaps.length;
      let cursor = pref.axis === 'x' ? members[0].x + members[0].w : members[0].y + members[0].h;
      const k = Math.min(0.9, 0.5 * weightOf(pref)) * damp;
      for (let i = 1; i < members.length; i++) {
        const p = members[i];
        const target = cursor + want;
        if (!pinned.has(p.id)) {
          if (pref.axis === 'x') p.x += (target - p.x) * k;
          else p.y += (target - p.y) * k;
        }
        cursor = (pref.axis === 'x' ? p.x + p.w : p.y + p.h);
      }
    }

    // soft: centring a group on its own bounding box
    for (const pref of input.soft) {
      if (pref.type !== 'centered') continue;
      const members = pref.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
      if (members.length < 2) continue;
      const lo = Math.min(...members.map((p) => (pref.axis === 'x' ? p.x : p.y)));
      const hi = Math.max(...members.map((p) => (pref.axis === 'x' ? p.x + p.w : p.y + p.h)));
      const mid = (lo + hi) / 2;
      const k = 0.2 * weightOf(pref) * damp;
      for (const p of members) {
        if (pinned.has(p.id)) continue;
        if (pref.axis === 'x') p.x += (mid - cx(p)) * k;
        else p.y += (mid - cy(p)) * k;
      }
    }

    // hard: ordering constraints, projected
    for (const c of input.hard) {
      if (c.type !== 'leftOf' && c.type !== 'above') continue;
      const a = byId.get(c.a);
      const b = byId.get(c.b);
      if (!a || !b) continue;
      const gap = c.gap ?? spacing.nodeGap;
      if (c.type === 'leftOf') {
        const over = a.x + a.w + gap - b.x;
        if (over <= 0) continue;
        applySplit(a, b, 'x', over, pinned);
      } else {
        const over = a.y + a.h + gap - b.y;
        if (over <= 0) continue;
        applySplit(a, b, 'y', over, pinned);
      }
    }

    // hard: exact alignment
    for (const c of input.hard) {
      if (c.type !== 'alignRow' && c.type !== 'alignColumn') continue;
      const members = c.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
      if (members.length < 2) continue;
      const anchor = members.find((p) => pinned.has(p.id));
      const axis = c.type === 'alignRow' ? 'y' : 'x';
      const centre = anchor
        ? (axis === 'y' ? cy(anchor) : cx(anchor))
        : members.reduce((s, p) => s + (axis === 'y' ? cy(p) : cx(p)), 0) / members.length;
      for (const p of members) {
        if (pinned.has(p.id)) continue;
        if (axis === 'y') p.y = centre - p.h / 2;
        else p.x = centre - p.w / 2;
      }
    }

    // hard: keep a `together` set contiguous by pulling it onto its centroid
    for (const c of input.hard) {
      if (c.type !== 'together') continue;
      const members = c.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
      if (members.length < 2) continue;
      const mx = members.reduce((s, p) => s + cx(p), 0) / members.length;
      const my = members.reduce((s, p) => s + cy(p), 0) / members.length;
      for (const p of members) {
        if (pinned.has(p.id)) continue;
        p.x += (mx - cx(p)) * 0.25 * damp;
        p.y += (my - cy(p)) * 0.25 * damp;
      }
    }

    restorePins();
    separateBoxes(topLevel, pinned, spacing.nodeGap * 0.5, 12);
    restorePins();
  }

  /**
   * Final hard projection.
   *
   * The damped loop ends with a separation pass, and separation moves boxes -
   * which is exactly what a *hard* alignment or ordering constraint forbids. So
   * the hard set is projected once more, unopposed, after the loop. Overlap
   * loses to a hard constraint by design; `violations` below reports whatever
   * still does not hold.
   */
  for (const c of input.hard) {
    if (c.type === 'leftOf') {
      const a = byId.get(c.a);
      const b = byId.get(c.b);
      if (!a || !b) continue;
      const over = a.x + a.w + (c.gap ?? spacing.nodeGap) - b.x;
      if (over > 0) applySplit(a, b, 'x', over, pinned);
    } else if (c.type === 'above') {
      const a = byId.get(c.a);
      const b = byId.get(c.b);
      if (!a || !b) continue;
      const over = a.y + a.h + (c.gap ?? spacing.nodeGap) - b.y;
      if (over > 0) applySplit(a, b, 'y', over, pinned);
    }
  }
  for (const c of input.hard) {
    if (c.type !== 'alignRow' && c.type !== 'alignColumn') continue;
    const members = c.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
    if (members.length < 2) continue;
    const anchorBox = members.find((p) => pinned.has(p.id));
    const axis = c.type === 'alignRow' ? 'y' : 'x';
    const centre = anchorBox
      ? (axis === 'y' ? cy(anchorBox) : cx(anchorBox))
      : members.reduce((s, p) => s + (axis === 'y' ? cy(p) : cx(p)), 0) / members.length;
    for (const p of members) {
      if (pinned.has(p.id)) continue;
      if (axis === 'y') p.y = centre - p.h / 2;
      else p.x = centre - p.w / 2;
    }
  }

  /**
   * Containment, clamped last so nothing can leave its frame.
   *
   * Clamping alone is not enough: two children squeezed back inside the same
   * frame can land on top of each other, so each frame's children are separated
   * among themselves and re-clamped a few times until both hold.
   */
  const byContainer = new Map<string, Placement[]>();
  for (const c of input.hard) {
    if (c.type !== 'inContainer') continue;
    const p = byId.get(c.id);
    if (!p) continue;
    const group = byContainer.get(c.container);
    if (group) group.push(p); else byContainer.set(c.container, [p]);
  }
  const clamp = (): void => {
    for (const [containerId, kids] of byContainer) {
      const frame = byId.get(containerId);
      if (!frame) continue;
      for (const p of kids) {
        p.x = Math.min(Math.max(p.x, frame.x + spacing.padding),
          Math.max(frame.x + spacing.padding, frame.x + frame.w - spacing.padding - p.w));
        p.y = Math.min(Math.max(p.y, frame.y + spacing.headerHeight),
          Math.max(frame.y + spacing.headerHeight, frame.y + frame.h - spacing.padding - p.h));
      }
    }
  };
  clamp();
  for (let round = 0; round < 4; round++) {
    let dirty = false;
    for (const kids of byContainer.values()) {
      if (kids.length < 2) continue;
      const before = kids.map((p) => `${p.x},${p.y}`).join('|');
      separateBoxes(kids, pinned, Math.max(6, spacing.nodeGap * 0.25), 10);
      if (kids.map((p) => `${p.x},${p.y}`).join('|') !== before) dirty = true;
    }
    clamp();
    if (!dirty) break;
  }
  restorePins();

  for (const p of list) { p.x = Math.round(p.x); p.y = Math.round(p.y); }

  // report what did not hold
  const violations: string[] = [];
  for (const c of input.hard) {
    switch (c.type) {
      case 'pin': {
        const p = byId.get(c.id);
        const o = input.origin.get(c.id);
        if (p && o && (p.x !== o.x || p.y !== o.y)) violations.push(`pin ${c.id} moved`);
        break;
      }
      case 'leftOf': {
        const a = byId.get(c.a);
        const b = byId.get(c.b);
        if (a && b && a.x + a.w > b.x + 1) violations.push(`${c.a} is not left of ${c.b}`);
        break;
      }
      case 'above': {
        const a = byId.get(c.a);
        const b = byId.get(c.b);
        if (a && b && a.y + a.h > b.y + 1) violations.push(`${c.a} is not above ${c.b}`);
        break;
      }
      case 'alignRow': {
        const m = c.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
        if (m.length > 1 && Math.max(...m.map(cy)) - Math.min(...m.map(cy)) > 1.5) {
          violations.push(`row ${c.ids.join(', ')} is not aligned`);
        }
        break;
      }
      case 'alignColumn': {
        const m = c.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
        if (m.length > 1 && Math.max(...m.map(cx)) - Math.min(...m.map(cx)) > 1.5) {
          violations.push(`column ${c.ids.join(', ')} is not aligned`);
        }
        break;
      }
      case 'inContainer': {
        const p = byId.get(c.id);
        const f = byId.get(c.container);
        if (p && f && (p.x < f.x - 1 || p.y < f.y - 1 ||
          p.x + p.w > f.x + f.w + 1 || p.y + p.h > f.y + f.h + 1)) {
          violations.push(`${c.id} escaped ${c.container}`);
        }
        break;
      }
      case 'together': {
        const m = c.ids.map((id) => byId.get(id)).filter(Boolean) as Placement[];
        if (m.length > 1) {
          const span = Math.max(...m.map((p) => Math.hypot(cx(p) - cx(m[0]), cy(p) - cy(m[0]))));
          const scale = Math.max(...m.map((p) => Math.max(p.w, p.h)));
          if (span > scale * (m.length + 2)) violations.push(`${c.ids.join(', ')} drifted apart`);
        }
        break;
      }
    }
  }
  return { placements: list, violations };
}

function applySplit(a: Placement, b: Placement, axis: 'x' | 'y', over: number, pinned: Set<string>): void {
  const fa = pinned.has(a.id);
  const fb = pinned.has(b.id);
  if (fa && fb) return;
  const sa = fa ? 0 : fb ? over : over / 2;
  const sb = fb ? 0 : fa ? over : over / 2;
  if (axis === 'x') { a.x -= sa; b.x += sb; } else { a.y -= sa; b.y += sb; }
}
