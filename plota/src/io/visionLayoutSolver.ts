/**
 * Post-AutoFit Vision Layout & Spacing Solver.
 *
 * Runs deterministically after node sizing inside `specToImportedDiagram` so
 * resized nodes, 2x2 micro-tile cohorts, hierarchical containers, cross-tier
 * Availability Zone overlays, and top-banner clearance never undo earlier
 * spacing or overlap each other.
 *
 * Pure TypeScript — zero DOM, Node `fs`, network, or LLM imports.
 */

import type { DNode } from '../engine/types.ts';

export class VisionLayoutError extends Error {
  readonly code: 'CYCLIC_CONTAINER_PARENT' | 'INVALID_NODE_GEOMETRY';
  readonly details: Record<string, unknown>;

  constructor(
    code: 'CYCLIC_CONTAINER_PARENT' | 'INVALID_NODE_GEOMETRY',
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(`${code}: ${message}`);
    this.name = 'VisionLayoutError';
    this.code = code;
    this.details = details;
  }
}

export interface PostAutoFitOptions {
  /** Minimum top Y (e.g. 112 for visionPipeline below BANNER_H 92). */
  minTopY?: number;
  /** Minimum horizontal/vertical gap between sibling regular containers. */
  containerGap?: number;
  /** Minimum horizontal/vertical gap between sibling leaf nodes. */
  leafGap?: number;
  /** Horizontal inner padding for container auto-fit. */
  padX?: number;
  /** Bottom inner padding for container auto-fit. */
  padBottom?: number;
  /** Header height reserved at top of container. */
  headerH?: number;
  /** Trim excess empty YOLO overhang when fitting containers. */
  tightenContainers?: boolean;
  /** Explicit cross-tier container IDs (e.g. Availability Zones). */
  crossTierIds?: ReadonlySet<string>;
  /** Snap sibling leaves with centers within this many px onto shared rows/columns (default 12, 0 disables). */
  snapThreshold?: number;
}

const MAX_PASSES = 4;

/**
 * Deterministic post-AutoFit layout and spacing solver for vision-imported diagrams.
 */
export function solvePostAutoFitLayout(
  nodes: Record<string, DNode>,
  order: string[],
  opts: PostAutoFitOptions = {},
): void {
  const containerGap = opts.containerGap ?? 20;
  const leafGap = opts.leafGap ?? 14;
  const padX = opts.padX ?? 16;
  const padBottom = opts.padBottom ?? 16;
  const headerH = opts.headerH ?? 28;
  const tighten = opts.tightenContainers ?? false;

  const allNodes = Object.values(nodes);
  if (!allNodes.length) return;

  // Phase 1: Validate geometry, normalize dangling parents, detect cycles
  for (const n of allNodes) {
    if (
      !Number.isFinite(n.x) ||
      !Number.isFinite(n.y) ||
      !Number.isFinite(n.w) ||
      !Number.isFinite(n.h) ||
      n.w <= 0 ||
      n.h <= 0
    ) {
      throw new VisionLayoutError(
        'INVALID_NODE_GEOMETRY',
        `Node "${n.id}" has invalid geometry (${n.x}, ${n.y}, ${n.w}, ${n.h})`,
        { nodeId: n.id, x: n.x, y: n.y, w: n.w, h: n.h },
      );
    }
    if (n.parent && !nodes[n.parent]) {
      delete n.parent;
    }
  }

  // 3-color DFS cycle detection across parent chains
  const color = new Map<string, 0 | 1 | 2>();
  for (const n of allNodes) {
    if (color.get(n.id) === 2) continue;
    const chain: string[] = [];
    let cur: DNode | undefined = n;
    while (cur) {
      const c = color.get(cur.id) ?? 0;
      if (c === 1) {
        const idx = chain.indexOf(cur.id);
        throw new VisionLayoutError(
          'CYCLIC_CONTAINER_PARENT',
          `Cyclic container parent reference detected: ${chain.slice(idx).concat(cur.id).join(' -> ')}`,
          { nodeId: cur.id, cycle: chain.slice(idx).concat(cur.id) },
        );
      }
      if (c === 2) break;
      color.set(cur.id, 1);
      chain.push(cur.id);
      cur = cur.parent ? nodes[cur.parent] : undefined;
    }
    for (const id of chain) color.set(id, 2);
  }

  // Identify cross-tier containers (Availability Zones / dashed vertical column overlays)
  const containers = allNodes.filter((n) => n.kind === 'group');
  const crossTierSet = new Set<string>(opts.crossTierIds ?? []);
  for (const c of containers) {
    if (crossTierSet.has(c.id)) continue;
    if (/\b(?:availability\s*zone|az\s*[a-z0-9]?)\b/i.test(c.text ?? '')) {
      crossTierSet.add(c.id);
      continue;
    }
    if ((c.style?.strokeStyle ?? 'dashed') === 'dashed') {
      const spannedTiers = containers.filter((t) => {
        if (t.id === c.id || crossTierSet.has(t.id)) return false;
        if (t.w <= c.w * 1.25 || c.h <= t.h * 1.15) return false;
        const iy1 = Math.max(c.y, t.y);
        const iy2 = Math.min(c.y + c.h, t.y + t.h);
        return iy2 > iy1 && (iy2 - iy1) >= t.h * 0.4;
      });
      if (spannedTiers.length >= 2) {
        crossTierSet.add(c.id);
      }
    }
  }

  // Snapshot pre-solver membership for cross-tier overlays and fix accidental AZ leaf parenting
  const azLeaves = new Map<string, DNode[]>();
  const azTiers = new Map<string, DNode[]>();
  const regularContainers = containers.filter((c) => !crossTierSet.has(c.id));

  for (const az of containers) {
    if (!crossTierSet.has(az.id)) continue;
    const members = allNodes.filter((n) => {
      if (n.kind === 'group') return false;
      const cx = n.x + n.w / 2;
      const cy = n.y + n.h / 2;
      return cx >= az.x - 8 && cx <= az.x + az.w + 8 && cy >= az.y - 8 && cy <= az.y + az.h + 8;
    });
    azLeaves.set(az.id, members);

    const tiers = regularContainers.filter((t) => {
      if (az.h <= t.h * 1.05) return false;
      const ix = Math.max(0, Math.min(az.x + az.w, t.x + t.w) - Math.max(az.x, t.x));
      const iy = Math.max(0, Math.min(az.y + az.h, t.y + t.h) - Math.max(az.y, t.y));
      return ix >= Math.min(az.w, t.w) * 0.35 && iy >= t.h * 0.35;
    });
    azTiers.set(az.id, tiers);

    // Prefer horizontal tier ownership over cross-tier AZ ownership when a leaf lies in both
    for (const leaf of members) {
      if (leaf.parent === az.id) {
        const lcx = leaf.x + leaf.w / 2;
        const lcy = leaf.y + leaf.h / 2;
        const enclosingTier = tiers
          .filter((t) => lcx >= t.x - 8 && lcx <= t.x + t.w + 8 && lcy >= t.y - 8 && lcy <= t.y + t.h + 8)
          .sort((a, b) => a.w * a.h - b.w * b.h)[0];
        if (enclosingTier) {
          leaf.parent = enclosingTier.id;
        }
      }
    }
  }

  // Build parent -> children index
  const depthOf = (id: string): number => {
    let d = 0;
    let cur = nodes[id]?.parent;
    const seen = new Set<string>();
    while (cur && nodes[cur] && !seen.has(cur)) {
      d++;
      seen.add(cur);
      cur = nodes[cur].parent;
    }
    return d;
  };

  const childrenByParent = new Map<string, DNode[]>();
  for (const n of allNodes) {
    if (!n.parent || n.parent === n.id) continue;
    const list = childrenByParent.get(n.parent) ?? [];
    list.push(n);
    childrenByParent.set(n.parent, list);
  }

  const collectSubtree = (rootId: string): DNode[] => {
    const res: DNode[] = [];
    const stack = [rootId];
    const visited = new Set<string>();
    while (stack.length) {
      const id = stack.pop()!;
      if (visited.has(id) || !nodes[id]) continue;
      visited.add(id);
      res.push(nodes[id]);
      for (const n of childrenByParent.get(id) ?? []) {
        if (!visited.has(n.id)) stack.push(n.id);
      }
    }
    return res;
  };

  const shiftSubtree = (rootId: string, dx: number, dy: number): void => {
    if (dx === 0 && dy === 0) return;
    for (const n of collectSubtree(rootId)) {
      n.x += dx;
      n.y += dy;
    }
  };

  // Phase 2: Intra-container leaf alignment, 2x2 micro-tile grid normalization, and leaf separation
  const parentBuckets = new Map<string, DNode[]>();
  for (const n of allNodes) {
    if (n.kind === 'group') continue;
    const pid = n.parent ?? '';
    const list = parentBuckets.get(pid) ?? [];
    list.push(n);
    parentBuckets.set(pid, list);
  }

  for (const [, leaves] of parentBuckets.entries()) {
    // 2A: Compact micro-tile cohort grid normalization
    const microCohort = leaves.filter(
      (n) =>
        n.kind === 'process' &&
        ((n.w <= 145 && n.h <= 64) || String(n.style?.fill ?? '').toLowerCase() === '#fff2cc'),
    );
    const microIds = new Set(microCohort.map((n) => n.id));
    if (microCohort.length >= 3) {
      const sortedMicro = [...microCohort].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
      const rows: DNode[][] = [];
      for (const tile of sortedMicro) {
        const lastRow = rows[rows.length - 1];
        if (lastRow) {
          const ref = lastRow[0];
          const ovY = Math.min(ref.y + ref.h, tile.y + tile.h) - Math.max(ref.y, tile.y);
          if (ovY >= 0.45 * Math.min(ref.h, tile.h)) {
            lastRow.push(tile);
            continue;
          }
        }
        rows.push([tile]);
      }
      const maxCols = Math.max(...rows.map((r) => r.length));
      if (rows.length >= 2 && maxCols >= 2) {
        const cellW = Math.min(136, Math.max(96, ...microCohort.map((n) => n.w)));
        const cellH = Math.min(52, Math.max(40, ...microCohort.map((n) => n.h)));
        const originX = Math.min(...microCohort.map((n) => n.x));
        const originY = Math.min(...microCohort.map((n) => n.y));
        const TILE_GAP_X = 14;
        const TILE_GAP_Y = 12;
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r].sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
          for (let c = 0; c < row.length; c++) {
            row[c].w = cellW;
            row[c].h = cellH;
            row[c].x = Math.round(originX + c * (cellW + TILE_GAP_X));
            row[c].y = Math.round(originY + r * (cellH + TILE_GAP_Y));
          }
        }
      }
    }

    // 2B: Post-resize row/column snapping for non-micro leaves
    const stdLeaves = leaves.filter((n) => !microIds.has(n.id));
    const snapAxis = (axis: 'x' | 'y', tol: number) => {
      const sorted = [...stdLeaves].sort((a, b) => {
        const ca = axis === 'x' ? a.x + a.w / 2 : a.y + a.h / 2;
        const cb = axis === 'x' ? b.x + b.w / 2 : b.y + b.h / 2;
        return ca - cb || a.id.localeCompare(b.id);
      });
      let s = 0;
      while (s < sorted.length) {
        let e = s + 1;
        const base = axis === 'x' ? sorted[s].x + sorted[s].w / 2 : sorted[s].y + sorted[s].h / 2;
        while (e < sorted.length) {
          const cur = axis === 'x' ? sorted[e].x + sorted[e].w / 2 : sorted[e].y + sorted[e].h / 2;
          if (cur - base > tol) break;
          e++;
        }
        if (e - s >= 2) {
          const centers = sorted.slice(s, e).map((n) => (axis === 'x' ? n.x + n.w / 2 : n.y + n.h / 2));
          const med = centers[Math.floor(centers.length / 2)];
          for (const n of sorted.slice(s, e)) {
            if (axis === 'x') {
              const candX = Math.round(med - n.w / 2);
              const collides = stdLeaves.some(
                (o) =>
                  o.id !== n.id &&
                  !(n.y >= o.y + o.h + leafGap || o.y >= n.y + n.h + leafGap) &&
                  !(candX >= o.x + o.w + leafGap || o.x >= candX + n.w + leafGap),
              );
              if (!collides) n.x = candX;
            } else {
              const candY = Math.round(med - n.h / 2);
              const collides = stdLeaves.some(
                (o) =>
                  o.id !== n.id &&
                  !(candY >= o.y + o.h + leafGap || o.y >= candY + n.h + leafGap) &&
                  !(n.x >= o.x + o.w + leafGap || o.x >= n.x + n.w + leafGap),
              );
              if (!collides) n.y = candY;
            }
          }
        }
        s = e;
      }
    };
    snapAxis('y', 20);
    snapAxis('x', 28);

    // 2C: Sweep-line same-parent leaf separation
    separateLeaves(leaves);
  }

  function separateLeaves(leaves: DNode[]): void {
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      const sorted = [...leaves].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
      for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i];
        for (let j = i + 1; j < sorted.length; j++) {
          const b = sorted[j];
          if (b.y >= a.y + a.h + leafGap) {
            if (!moved) break;
            continue;
          }
          if (b.x >= a.x + a.w + leafGap || a.x >= b.x + b.w + leafGap) continue;
          moved = true;
          const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const preferY = ovX >= 0.55 * Math.min(a.w, b.w);
          const penX = a.x + a.w + leafGap - b.x;
          const penY = a.y + a.h + leafGap - b.y;
          if (preferY || penY < penX) {
            b.y += penY;
          } else {
            b.x += penX;
          }
        }
      }
      if (!moved) break;
    }
  }

  // Helper: Fit regular container around its direct non-cross-tier children
  const fitContainer = (cId: string, allowShrink: boolean): void => {
    const c = nodes[cId];
    if (!c || c.kind !== 'group' || crossTierSet.has(cId)) return;
    const direct = (childrenByParent.get(cId) ?? []).filter((n) => !crossTierSet.has(n.id));
    if (!direct.length) return;
    const minX = Math.min(...direct.map((ch) => ch.x));
    const minY = Math.min(...direct.map((ch) => ch.y));
    const maxX = Math.max(...direct.map((ch) => ch.x + ch.w));
    const maxY = Math.max(...direct.map((ch) => ch.y + ch.h));
    const topClear = (c.image ? 34 : headerH) + 10;
    const oldRight = c.x + c.w;
    const oldBottom = c.y + c.h;

    if (minX - padX < c.x) {
      c.x = minX - padX;
    } else if (allowShrink && minX - padX > c.x + 28) {
      c.x = minX - padX;
    }
    if (minY - topClear < c.y) {
      c.y = minY - topClear;
    }
    const targetRight = maxX + padX;
    const targetBottom = maxY + padBottom;
    if (allowShrink) {
      c.w = Math.max(80, targetRight - c.x);
      c.h = Math.max(60, targetBottom - c.y);
    } else {
      c.w = Math.max(oldRight, targetRight) - c.x;
      c.h = Math.max(oldBottom, targetBottom) - c.y;
    }
  };

  // Phase 3: Deepest-first hierarchical Auto-Fit
  const regularDeepToShallow = [...regularContainers].sort(
    (a, b) => depthOf(b.id) - depthOf(a.id) || a.id.localeCompare(b.id),
  );
  for (const c of regularDeepToShallow) {
    fitContainer(c.id, tighten);
  }

  // Phase 4: Bottom-up sibling regular-container separation (GAP = containerGap)
  const parentLevels = Array.from(
    new Set(['', ...regularContainers.map((c) => c.id)]),
  ).sort((a, b) => {
    const da = a === '' ? -1 : depthOf(a);
    const db = b === '' ? -1 : depthOf(b);
    return db - da || a.localeCompare(b);
  });

  for (const pid of parentLevels) {
    const siblings = regularContainers.filter((c) => (c.parent ?? '') === pid);
    if (siblings.length >= 2) {
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        let moved = false;
        // Horizontal sweep (side-by-side containers)
        const byX = [...siblings].sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id));
        for (let i = 0; i < byX.length; i++) {
          const a = byX[i];
          for (let j = i + 1; j < byX.length; j++) {
            const b = byX[j];
            if (b.x >= a.x + a.w + containerGap) continue;
            if (b.y >= a.y + a.h + containerGap || a.y >= b.y + b.h + containerGap) continue;
            const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
            const ovY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
            const minW = Math.max(1, Math.min(a.w, b.w));
            const minH = Math.max(1, Math.min(a.h, b.h));
            const horizFrac = ovX / minW;
            const vertFrac = ovY / minH;
            const penX = a.x + a.w + containerGap - b.x;
            const penY = a.y + a.h + containerGap - b.y;
            if ((vertFrac >= 0.45 && horizFrac < 0.45) || penX <= penY) {
              shiftSubtree(b.id, penX, 0);
              moved = true;
            }
          }
        }
        // Vertical sweep (stacked tiers like APPLICATION vs DATABASE vs Data Lake)
        const byY = [...siblings].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
        for (let i = 0; i < byY.length; i++) {
          const a = byY[i];
          for (let j = i + 1; j < byY.length; j++) {
            const b = byY[j];
            if (b.y >= a.y + a.h + containerGap) continue;
            if (b.x >= a.x + a.w + containerGap || a.x >= b.x + b.w + containerGap) continue;
            const dy = a.y + a.h + containerGap - b.y;
            if (dy > 0) {
              shiftSubtree(b.id, 0, dy);
              moved = true;
            }
          }
        }
        if (!moved) break;
      }
    }
    if (pid !== '') {
      fitContainer(pid, tighten);
    }
  }

  // Phase 4b: Separate regular containers from overlapping sibling leaf nodes (e.g. header-title collisions)
  const sortedContainers = [...regularContainers].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  const leavesByPid = new Map<string, DNode[]>();
  for (const n of allNodes) {
    if (n.kind === 'group') continue;
    const pid = n.parent ?? '';
    const arr = leavesByPid.get(pid);
    if (arr) arr.push(n);
    else leavesByPid.set(pid, [n]);
  }
  for (const arr of leavesByPid.values()) arr.sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  const dirtyPids = new Set<string>();
  for (const c of sortedContainers) {
    const pid = c.parent ?? '';
    const sibLeaves = leavesByPid.get(pid);
    if (!sibLeaves?.length) continue;
    const parentNode = pid !== '' ? nodes[pid] : undefined;
    const minAllowedY = parentNode
      ? Math.max(opts.minTopY ?? 0, parentNode.y + headerH + 8)
      : (opts.minTopY ?? 0);
    for (const n of sibLeaves) {
      if (n.y >= c.y + c.h + containerGap) continue;
      if (n.x >= c.x + c.w + containerGap || c.x >= n.x + n.w + containerGap) continue;
      if (c.y >= n.y + n.h + containerGap) continue;
      const nCy = n.y + n.h / 2;
      const cCy = c.y + c.h / 2;
      if (nCy < cCy && n.y + n.h + containerGap > c.y) {
        const needed = Math.ceil(n.y + n.h + containerGap - c.y);
        const upRoom = Math.max(0, Math.floor(n.y - minAllowedY));
        const moveUp = Math.min(needed, upRoom);
        if (moveUp > 0) n.y = Math.round(n.y - moveUp);
        const rem = needed - moveUp;
        if (rem > 0) shiftSubtree(c.id, 0, rem);
        dirtyPids.add(pid);
      } else if (nCy >= cCy && c.y + c.h + containerGap > n.y) {
        n.y = Math.round(c.y + c.h + containerGap);
        dirtyPids.add(pid);
      }
    }
  }
  for (const pid of [...dirtyPids].sort((a, b) => a.localeCompare(b))) {
    const leaves = (childrenByParent.get(pid) ?? []).filter((n) => n.kind !== 'group');
    if (leaves.length >= 2) separateLeaves(leaves);
    const siblings = regularContainers.filter((c) => (c.parent ?? '') === pid);
    if (siblings.length >= 2) {
      const byY = [...siblings].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
      for (let i = 0; i < byY.length; i++) {
        const a = byY[i];
        for (let j = i + 1; j < byY.length; j++) {
          const b = byY[j];
          if (b.y >= a.y + a.h + containerGap) continue;
          if (b.x >= a.x + a.w + containerGap || a.x >= b.x + b.w + containerGap) continue;
          shiftSubtree(b.id, 0, a.y + a.h + containerGap - b.y);
        }
      }
    }
    if (pid !== '') fitContainer(pid, tighten);
  }

  // Phase 5: Cross-tier Availability Zone alignment, tier clearance, and uniform styling
  const azList = containers
    .filter((c) => crossTierSet.has(c.id))
    .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));

  if (azList.length) {
    const validStrokes = azList.map((az) => az.style?.stroke).filter((s): s is string => Boolean(s));
    const sharedStroke = validStrokes[0] ?? '#64748b';

    for (const az of azList) {
      az.style = {
        ...az.style,
        stroke: sharedStroke,
        strokeStyle: 'dashed',
        fillOpacity: 0.03,
      };
      delete az.style.fill;

      const members = azLeaves.get(az.id) ?? [];
      const tiers = azTiers.get(az.id) ?? [];
      if (members.length) {
        const minX = Math.min(...members.map((m) => m.x));
        const maxX = Math.max(...members.map((m) => m.x + m.w));
        az.x = Math.round(minX - 14);
        az.w = Math.max(80, Math.round(maxX + 14 - az.x));
      }
      if (tiers.length || members.length) {
        const topY = tiers.length
          ? Math.min(...tiers.map((t) => t.y + 26))
          : Math.min(...members.map((m) => m.y - 30));
        const botFromMembers = members.length ? Math.max(...members.map((m) => m.y + m.h + 12)) : 0;
        const botFromTiers = tiers.length ? Math.max(...tiers.map((t) => t.y + t.h - 6)) : 0;
        const botY = Math.max(botFromMembers, botFromTiers);
        az.y = Math.round(topY);
        az.h = Math.max(100, Math.round(botY - az.y));
      }
    }

    // Ensure sibling AZ horizontal separation (>= 16px)
    for (let k = 1; k < azList.length; k++) {
      const prev = azList[k - 1];
      const cur = azList[k];
      const overlap = prev.x + prev.w + 16 - cur.x;
      if (overlap > 0) {
        const prevMaxMem = Math.max(prev.x + 40, ...((azLeaves.get(prev.id) ?? []).map((m) => m.x + m.w)));
        const curMinMem = Math.min(cur.x + cur.w - 40, ...((azLeaves.get(cur.id) ?? []).map((m) => m.x)));
        const mid = Math.round((prevMaxMem + curMinMem) / 2);
        if (curMinMem - prevMaxMem >= 16) {
          prev.w = Math.max(80, mid - 8 - prev.x);
          const oldRight = cur.x + cur.w;
          cur.x = mid + 8;
          cur.w = Math.max(80, oldRight - cur.x);
        } else {
          cur.x = prev.x + prev.w + 16;
        }
      }
    }

    // Unify sibling AZ vertical span and push non-spanned lower containers below AZs
    const minAzY = Math.min(...azList.map((az) => az.y));
    const maxAzBot = Math.max(...azList.map((az) => az.y + az.h));
    for (const az of azList) {
      az.y = minAzY;
      az.h = Math.max(100, maxAzBot - minAzY);
    }

    const spannedIds = new Set<string>();
    for (const az of azList) {
      for (const t of azTiers.get(az.id) ?? []) spannedIds.add(t.id);
    }
    const lowerNonSpanned = regularContainers
      .filter((c) => {
        if (spannedIds.has(c.id)) return false;
        if (azList.some((az) => az.parent === c.id)) return false;
        return azList.some((az) => {
          const ovX = Math.min(az.x + az.w, c.x + c.w) - Math.max(az.x, c.x);
          return ovX > 0 && c.y >= az.y;
        });
      })
      .sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));

    for (const low of lowerNonSpanned) {
      const dy = maxAzBot + containerGap - low.y;
      if (dy > 0) {
        shiftSubtree(low.id, 0, dy);
      }
    }
  }

  // Phase 5.5: Overlap-safe row/column snap-alignment for sibling leaves
  const snapThresh = opts.snapThreshold ?? 12;
  if (snapThresh > 0 && allNodes.length <= 300) {
    const containerIds = new Set(containers.map((c) => c.id));
    const leavesByParent = new Map<string, DNode[]>();
    for (const n of allNodes) {
      if (containerIds.has(n.id)) continue;
      const pid = n.parent ?? '';
      const arr = leavesByParent.get(pid) ?? [];
      arr.push(n);
      leavesByParent.set(pid, arr);
    }
    const overlapsAny = (cand: DNode, nx: number, ny: number, peers: DNode[]): boolean => {
      for (const p of peers) {
        if (p.id === cand.id) continue;
        if (nx < p.x + p.w + leafGap && nx + cand.w + leafGap > p.x && ny < p.y + p.h + leafGap && ny + cand.h + leafGap > p.y) {
          return true;
        }
      }
      return false;
    };
    const snapAxis = (peers: DNode[], axis: 'x' | 'y') => {
      const center = (n: DNode) => (axis === 'x' ? n.x + n.w / 2 : n.y + n.h / 2);
      const sorted = [...peers].sort((a, b) => center(a) - center(b) || a.id.localeCompare(b.id));
      let i = 0;
      while (i < sorted.length) {
        let j = i + 1;
        while (j < sorted.length && Math.abs(center(sorted[j]) - center(sorted[i])) <= snapThresh) j++;
        if (j - i >= 2) {
          const band = sorted.slice(i, j);
          const med = band[Math.floor(band.length / 2)];
          const targetCenter = center(med);
          for (const n of band) {
            const nx = axis === 'x' ? Math.round(targetCenter - n.w / 2) : n.x;
            const ny = axis === 'y' ? Math.round(targetCenter - n.h / 2) : n.y;
            if (!overlapsAny(n, nx, ny, peers)) {
              n.x = nx;
              n.y = ny;
            }
          }
        }
        i = j;
      }
    };
    for (const peers of leavesByParent.values()) {
      if (peers.length < 2 || peers.length > 150) continue;
      snapAxis(peers, 'y');
      snapAxis(peers, 'x');
    }
  }

  // Phase 6: Final ancestor Auto-Fit and top-banner clearance
  for (const c of regularDeepToShallow) {
    fitContainer(c.id, tighten);
  }
  // Ensure outer ancestors (e.g. AWS Cloud) also wrap any cross-tier AZs inside them
  for (const c of regularDeepToShallow) {
    const azChildren = azList.filter((az) => az.parent === c.id);
    if (!azChildren.length) continue;
    const minX = Math.min(c.x + padX, ...azChildren.map((az) => az.x));
    const maxX = Math.max(c.x + c.w - padX, ...azChildren.map((az) => az.x + az.w));
    const maxY = Math.max(c.y + c.h - padBottom, ...azChildren.map((az) => az.y + az.h));
    const oldRight = c.x + c.w;
    const oldBottom = c.y + c.h;
    if (minX - padX < c.x) c.x = minX - padX;
    c.w = Math.max(oldRight, maxX + padX) - c.x;
    c.h = Math.max(oldBottom, maxY + padBottom) - c.y;
  }

  // Rebuild deterministic paint/hit order: regular containers shallow->deep, then cross-tier AZs, then leaves
  const regularOrdered = [...regularContainers]
    .sort((a, b) => depthOf(a.id) - depthOf(b.id) || a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
    .map((c) => c.id);
  const azOrdered = azList.map((az) => az.id);
  const containerSet = new Set(containers.map((c) => c.id));
  const leafOrdered = order.filter((id) => !containerSet.has(id) && Boolean(nodes[id]));
  order.length = 0;
  order.push(...regularOrdered, ...azOrdered, ...leafOrdered);

  const minAllX = Math.min(...allNodes.map((n) => n.x));
  const minAllY = Math.min(...allNodes.map((n) => n.y));
  const targetTop = opts.minTopY ?? Math.max(108, minAllY);
  const shiftX = minAllX < 0 ? 24 - minAllX : 0;
  const shiftY = minAllY < targetTop ? targetTop - minAllY : 0;
  if (shiftX !== 0 || shiftY !== 0) {
    for (const n of allNodes) {
      n.x += shiftX;
      n.y += shiftY;
    }
  }
}
