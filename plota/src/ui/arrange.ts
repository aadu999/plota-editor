/** Align and distribute — computed here, applied through the store's `mutate`
 * so the whole operation is a single undo step. */
import type { DNode, ID } from '../engine/types';
import { useEditor } from '../engine/store';

type AlignMode = 'left' | 'centreH' | 'right' | 'top' | 'middleV' | 'bottom';

export function alignNodes(ids: ID[], mode: AlignMode): void {
  const doc = useEditor.getState().doc;
  const ns = ids.map((i) => doc.nodes[i]).filter(Boolean) as DNode[];
  if (ns.length < 2) return;
  const minX = Math.min(...ns.map((n) => n.x));
  const maxX = Math.max(...ns.map((n) => n.x + n.w));
  const minY = Math.min(...ns.map((n) => n.y));
  const maxY = Math.max(...ns.map((n) => n.y + n.h));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  useEditor.getState().mutate('Align', (d) => {
    for (const src of ns) {
      const n = d.nodes[src.id];
      if (!n || n.locked) continue;
      if (mode === 'left') n.x = Math.round(minX);
      else if (mode === 'right') n.x = Math.round(maxX - n.w);
      else if (mode === 'centreH') n.x = Math.round(cx - n.w / 2);
      else if (mode === 'top') n.y = Math.round(minY);
      else if (mode === 'bottom') n.y = Math.round(maxY - n.h);
      else n.y = Math.round(cy - n.h / 2);
    }
  });
}

export function distributeNodes(ids: ID[], axis: 'h' | 'v'): void {
  const doc = useEditor.getState().doc;
  const ns = (ids.map((i) => doc.nodes[i]).filter(Boolean) as DNode[])
    .slice()
    .sort((a, b) => (axis === 'h' ? (a.x + a.w / 2) - (b.x + b.w / 2) : (a.y + a.h / 2) - (b.y + b.h / 2)));
  if (ns.length < 3) return;
  const first = ns[0];
  const last = ns[ns.length - 1];
  const c0 = axis === 'h' ? first.x + first.w / 2 : first.y + first.h / 2;
  const c1 = axis === 'h' ? last.x + last.w / 2 : last.y + last.h / 2;
  const step = (c1 - c0) / (ns.length - 1);
  useEditor.getState().mutate('Distribute', (d) => {
    ns.forEach((src, i) => {
      if (i === 0 || i === ns.length - 1) return;
      const n = d.nodes[src.id];
      if (!n || n.locked) return;
      const target = c0 + step * i;
      if (axis === 'h') n.x = Math.round(target - n.w / 2);
      else n.y = Math.round(target - n.h / 2);
    });
  });
}
