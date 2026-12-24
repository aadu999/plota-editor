/** Style mutation helper shared by the inspector sections and the commands. */
import type { ID, NodeStyle } from '../engine/types';
import { useEditor } from '../engine/store';

/** One patch for the whole selection = one history entry. */
export function patchStyle(ids: ID[], patch: Partial<NodeStyle>, label: string): void {
  if (!ids.length) return;
  useEditor.getState().mutate(label, (d) => {
    for (const id of ids) {
      const n = d.nodes[id];
      if (!n) continue;
      const s: Record<string, unknown> = { ...(n.style ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete s[k];
        else s[k] = v;
      }
      n.style = s as NodeStyle;
    }
  });
}
