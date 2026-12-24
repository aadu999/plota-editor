/**
 * Column-resize grips for the selected table. Registered as a canvas overlay,
 * so it is drawn inside the same transform the nodes use and needs no changes
 * to the canvas itself. Dragging is quiet (`mutateQuiet`) and sealed on release
 * into one undo step.
 */
import { useRef } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store.ts';
import { useSettledView } from '../view/useCanvasRect.ts';
import { readTable, tableGeometry } from './table.ts';
import { commitColumns, dragTableColumn } from '../data/actions.ts';

export default function TableOverlay(): JSX.Element | null {
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.sel.nodes);
  // grips sized for the settled zoom, like the canvas's own handles
  const zoom = useSettledView().zoom;
  const drag = useRef<{ id: string; i: number; startX: number; left: number; width: number } | null>(null);

  const node = sel.length === 1 ? doc.nodes[sel[0]] : undefined;
  if (!node || node.kind !== 'table' || node.locked) return null;

  const m = readTable(node);
  const g = tableGeometry({ x: node.x, y: node.y, w: node.w, h: node.h }, m);
  const grip = Math.max(3, 5 / Math.max(0.2, zoom));

  return (
    <g data-table-grips={node.id}>
      {g.xs.slice(1, -1).map((x, i) => (
        <rect
          key={i}
          data-table-grip={i}
          x={x - grip / 2} y={node.y} width={grip} height={node.h}
          fill="#0F4C81" opacity={0.16}
          style={{ cursor: 'col-resize' }}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            (e.target as Element).setPointerCapture?.(e.pointerId);
            drag.current = { id: node.id, i, startX: e.clientX, left: x, width: node.w };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            e.stopPropagation();
            const dx = (e.clientX - d.startX) / Math.max(0.05, useEditor.getState().view.zoom);
            dragTableColumn(d.id, d.i, (d.left + dx - node.x) / Math.max(1, d.width));
          }}
          onPointerUp={(e) => {
            if (!drag.current) return;
            e.stopPropagation();
            drag.current = null;
            commitColumns();
          }}
        />
      ))}
    </g>
  );
}
