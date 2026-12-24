/**
 * Which node a connector endpoint attaches to.
 *
 * Pure geometry, deliberately outside `Canvas.tsx`: node's type stripping does
 * not parse JSX, so anything that lives in the .tsx cannot be unit tested.
 */
import type { DNode, ID, Vec } from '../engine/types';
import * as TF from '../engine/transform.ts';

/**
 * The node a connector endpoint should attach to at `p`.
 *
 * Two tiers, because a container is both a shape you connect to and a backdrop
 * you connect *across*:
 *
 *  - **contents first** — the topmost ordinary shape under the pointer wins, so
 *    dropping on a box inside a swimlane attaches to the box, never the lane.
 *  - **containers as a fallback** — a `group`/`lane`/`plane`/`fragment` (and a
 *    `lifeline`, which is a full-height hairline) is returned only when nothing
 *    else is under the pointer. These kinds used to be skipped outright, so a
 *    connector dropped on a lane silently fell through to "empty space" and
 *    spawned a stray process box instead of attaching. Being transparent to the
 *    *router* (`PASSTHROUGH_KINDS`) is about obstacle avoidance and says nothing
 *    about whether a user may connect to them.
 */
export function hitNode(nodes: DNode[], p: Vec, exclude?: ID): DNode | null {
  let fallback: DNode | null = null;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.id === exclude || n.hidden) continue;
    // respect the rotated frame, not the axis-aligned bounding box
    if (!TF.hitTestNode(n, p, dropSlop(n))) continue;
    if (TF.isContainerKind(n.kind) || n.kind === 'lifeline') {
      if (onContainerFrame(n, p)) fallback ??= n;
      continue;
    }
    return n;
  }
  return fallback;
}

/**
 * Extra tolerance when aiming a connector at a shape, in doc units.
 *
 * A `lifeline` is two pixels wide and an `activation` bar barely more: with an
 * exact hit test they are unhittable, so the drop fell through to empty space
 * and spawned a stray node instead of attaching. Only hairline shapes get the
 * help — a normal box stays exact, so releasing just outside one still means
 * "put a new node here".
 */
export function dropSlop(n: DNode): number {
  const thin = Math.min(n.w, n.h);
  return thin >= 12 ? 0 : (12 - thin) / 2;
}

/** How close to a container's outline counts as "on the frame", in doc units. */
export const FRAME_BAND = 14;

/**
 * Is `p` on the frame of container `n` rather than in its open interior?
 *
 * A swimlane or architecture plane is mostly empty backdrop, and dragging a
 * connector into that empty space to spawn the next box is a core gesture — so
 * the interior must stay "empty space". Its border, on the other hand, is the
 * container itself: that is where its hover ports sit and where a user aims to
 * attach. A `lifeline` is a hairline with no interior, so the whole of it is
 * frame.
 */
export function onContainerFrame(n: DNode, p: Vec, band = FRAME_BAND): boolean {
  if (!TF.hitTestNode(n, p, dropSlop(n))) return false;
  const q = TF.localPoint(n, p);
  const b = Math.min(band, n.w / 2, n.h / 2);
  return q.x <= n.x + b || q.x >= n.x + n.w - b ||
         q.y <= n.y + b || q.y >= n.y + n.h - b;
}
