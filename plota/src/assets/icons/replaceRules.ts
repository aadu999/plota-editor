/**
 * The two rules a replace has to get right, as pure functions.
 *
 * They live apart from `replace.ts` because that module reaches the store to
 * apply the change, and the rules are worth testing without one - and worth
 * being reachable from anything that only wants to ask "would a replace do
 * anything here?" (the icon panel asks exactly that, every render).
 */
import type { Doc, ID } from '../../engine/types';

/**
 * Which of `ids` a replace would act on: the ones that actually carry a
 * picture. A shape with no image is not a failed replace, it is a different
 * shape — offering to "replace" its icon would be a lie, so the UI asks this
 * first and stays quiet when the answer is empty.
 */
export function replaceableIconIds(doc: Doc, ids: readonly ID[]): ID[] {
  const out: ID[] = [];
  for (const id of ids) {
    const n = doc.nodes?.[id];
    if (!n) continue;
    if (n.locked) continue;
    if (!n.image?.src) continue;
    out.push(id);
  }
  return out;
}

/**
 * The label the node should end up with.
 *
 * A node whose text is still the icon's own name is captioned by its picture,
 * so the caption follows the picture. Anything the author typed is theirs and
 * survives the swap. Comparison ignores case and surrounding space, because
 * that is how the same name arrives from a template versus a hand edit.
 */
export function nextIconLabel(current: string | undefined, oldName: string | undefined, newName: string): string | undefined {
  const cur = (current ?? '').trim();
  if (!cur) return current;
  const prev = (oldName ?? '').trim();
  if (prev && cur.toLowerCase() === prev.toLowerCase()) return newName;
  return current;
}


/**
 * Should dropping an icon on this node replace its picture?
 *
 * The same test as a selection replace — the node has to already carry a
 * picture — with one addition: a locked node is not a target, so dragging
 * across a locked backdrop cannot silently repaint it. A node with no picture
 * is deliberately NOT a target: dropping an icon on a plain box should add the
 * icon as its own node, which is what the palette has always done, rather than
 * quietly turning somebody's process box into a service tile.
 */
export function iconDropTarget(node: SliceLikeNode | undefined | null): boolean {
  if (!node) return false;
  if (node.locked) return false;
  return !!node.image?.src;
}

/** The little of a node `iconDropTarget` looks at. */
export interface SliceLikeNode {
  locked?: boolean;
  image?: { src?: string };
}
