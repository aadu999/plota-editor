/**
 * Canvas → code → canvas must never blank a node's picture.
 *
 * ### The bug this guards against
 *
 * `dslStore.ts`'s `applyDoc` replaces the whole node table with whatever the
 * freshly parsed source describes (`d.nodes = structuredClone(next.nodes)`):
 * editing the source is editing the *document*, not patching individual
 * fields, so a node the user renamed or restyled in text has to come back
 * exactly as typed. The cost is that anything the DSL text cannot describe
 * for a given node is **gone** the moment any edit is applied, because the
 * replacement does not know the difference between "the author removed this"
 * and "the printer never knew how to say this".
 *
 * `generate.ts` only ever prints `icon: <word>` from `DNode.meta.iconWord`.
 * Every node whose picture was attached some other way — a `set_node_data`
 * badge chip is unaffected (that is plain text), but an icon dropped on by
 * the AI/Copilot op pipeline before `iconWord` was threaded through, a
 * pasted image, or any future picture source that never sets `iconWord` —
 * prints no `icon:` attribute at all. The next `applyNow()` then rebuilds
 * that node with no `image`, the wholesale replacement lands it in the live
 * document with no `image`, and the picture is gone for good: closing and
 * reopening the Code pane cannot bring it back, because by then the document
 * it would re-describe no longer has it either. That is the reported bug —
 * "all the cloud icons go empty and never come back" — and fixing the one
 * code path that forgot `iconWord` (see `src/ai/ops.ts`) stops it
 * happening again, but does not un-blank a diagram some *other* unforeseen
 * path already blanked, and does not help a picture the grammar has no
 * attribute for at all (an arbitrary pasted image, say).
 *
 * The fix that covers every path at once: before the replacement lands, carry
 * the old picture forward onto any node that used to have one, lost it in
 * this rebuild, and is still — by its stable DSL identifier — the same node.
 * A node that keeps an `icon:` word, or that never had a picture, is
 * untouched; a node the author actually renamed away (a different DSL id)
 * does not match and is not resurrected. There is no DSL syntax for "no
 * icon", so there is no way to lose this that is not this bug.
 */
import type { DNode, Doc, ID } from '../engine/types.ts';
import { identsFor } from './generate.ts';

/**
 * `next` is the node table a fresh `codeToDoc()` just produced. Returns an
 * equivalent table where any node that lost its `image` in that rebuild, but
 * is recognisably the same node (by `identsFor`'s stable DSL identifier) as
 * one that had a picture in `oldDoc`, has it back — asset reference, icon
 * catalogue id and all.
 */
export function carryForwardArtwork(
  oldDoc: Doc,
  next: Record<ID, DNode>,
): Record<ID, DNode> {
  const ident = identsFor(oldDoc);
  const bySlug = new Map<string, DNode>();
  for (const [oldId, slug] of ident) {
    const old = oldDoc.nodes[oldId];
    if (old?.image) bySlug.set(slug, old);
  }
  if (!bySlug.size) return next;

  let changed = false;
  const out: Record<ID, DNode> = {};
  for (const [id, n] of Object.entries(next)) {
    const old = n.image ? undefined : bySlug.get(id);
    if (!old) { out[id] = n; continue; }
    changed = true;
    out[id] = {
      ...n,
      image: old.image,
      meta: {
        ...(n.meta ?? {}),
        ...(old.meta?.iconWord !== undefined ? { iconWord: old.meta.iconWord } : {}),
        ...(old.meta?.iconId !== undefined ? { iconId: old.meta.iconId } : {}),
      },
    };
  }
  return changed ? out : next;
}
