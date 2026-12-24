/**
 * Start the AWS artwork download, and redraw what was built before it landed.
 *
 * `awsArtStore.ts` keeps ~700 AWS icons out of the main bundle. A word whose
 * artwork is in that chunk, used in the second or so before the chunk has
 * arrived — typed into the code pane, pasted, or named by the copilot — is
 * built with the catalogue stand-in (or no icon), and `vendorMarks.ts`
 * remembers the word. When the chunk lands, every node on the page that names
 * one of those words through `meta.iconWord` gets the real icon, in one undo
 * step labelled for what it is. Nodes whose picture the user has since
 * replaced are left alone: a picture placed from the panel or an upload is an
 * `asset:` reference, and only a missing image or an inline SVG data URL (what
 * the DSL and the copilot write) is upgraded.
 */
import type { Doc } from '../../engine/types';
import { useEditor } from '../../engine/store';
import { resolveIcon } from '../../dsl/icons.ts';
import { normaliseIconWord } from '../../dsl/vocab.ts';
import { awsArtLoaded, loadAwsArt, onAwsArt, warmAwsArt } from './awsArtStore.ts';
import { pendingAwsWords } from './vendorMarks.ts';

let started = false;

/** Called once from the app shell. Idempotent. */
export function startAwsArt(): void {
  if (started) return;
  started = true;
  onAwsArt(upgradePendingAwsIcons);
  warmAwsArt();
}

/**
 * Rehydrate AWS icon artwork on a loaded/reopened document without marking it dirty.
 * If lazy AWS artwork hasn't loaded yet, kicks off `loadAwsArt()` so `onAwsArt`
 * upgrades it when the chunk arrives.
 */
export function rehydrateAwsIconsInDoc(doc: Doc): number {
  let count = 0;
  let needLazy = false;
  for (const n of Object.values(doc.nodes)) {
    const rawWord = typeof n.meta?.iconWord === 'string' ? n.meta.iconWord
      : (typeof n.meta?.iconId === 'string' && n.meta.iconId.startsWith('cloud:aws-') ? n.meta.iconId.slice(6) : '');
    if (!rawWord) continue;
    const r = resolveIcon(rawWord);
    if (!r) continue;
    if (r.fallback) {
      if (!awsArtLoaded()) needLazy = true;
      continue;
    }
    if (n.image?.src === r.src) continue;
    if (n.image?.src && !n.image.src.startsWith('data:image/svg+xml')) continue;
    n.image = { ...(n.image ?? { fit: 'contain', naturalW: 24, naturalH: 24 }), src: r.src, alt: r.name };
    count++;
  }
  if (needLazy) void loadAwsArt();
  return count;
}

/** Swap stand-ins for the real AWS artwork on the active page. Exported for tests. */
export function upgradePendingAwsIcons(): number {
  const pending = pendingAwsWords();
  const st = useEditor.getState();
  const targets: { id: string; src: string; alt: string }[] = [];
  for (const n of Object.values(st.doc.nodes)) {
    const rawWord = typeof n.meta?.iconWord === 'string' ? n.meta.iconWord
      : (typeof n.meta?.iconId === 'string' && n.meta.iconId.startsWith('cloud:aws-') ? n.meta.iconId.slice(6) : '');
    const word = rawWord ? normaliseIconWord(rawWord) : '';
    if (!word || (pending.size > 0 && !pending.has(word))) continue;
    const r = resolveIcon(rawWord);
    if (!r || r.fallback || n.image?.src === r.src) continue;
    // a picture the user chose since is not ours to replace: only a missing
    // image or a plain data URL (what a DSL build writes) is upgraded
    if (n.image?.src && !n.image.src.startsWith('data:image/svg+xml')) continue;
    targets.push({ id: n.id, src: r.src, alt: r.name });
  }
  if (!targets.length) return 0;
  st.mutate('Load AWS icons', (d) => {
    for (const t of targets) {
      const n = d.nodes[t.id];
      if (!n) continue;
      n.image = { ...(n.image ?? { fit: 'contain', naturalW: 24, naturalH: 24 }), src: t.src, alt: t.alt };
    }
  });
  return targets.length;
}
