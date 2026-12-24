/**
 * The quiet inline affordance: when exactly one node is selected and the AI has
 * something specific to offer, a small ✦ chip appears at its top-right corner.
 * Clicking it opens at most three context-specific actions; each one applies as
 * a single undo entry. When there is nothing worth suggesting, nothing is
 * drawn at all.
 */
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { useSettledView } from '../view/useCanvasRect';
import { applyOpsNow, maybeVectors, useCopilot } from './copilotStore.ts';
import { nodeActions } from './nodeActions.ts';

const ACCENT = '#0F4C81';

export default function NodeActions(): JSX.Element | null {
  const sel = useEditor((s) => s.sel.nodes);
  const doc = useEditor((s) => s.doc);
  // sized for the settled zoom, like the canvas's own handles (`useSettledView`)
  const zoom = useSettledView().zoom;
  const editing = useEditor((s) => s.editingText);
  const proposal = useCopilot((s) => s.proposal);
  const [open, setOpen] = useState(false);
  const selId = sel.length === 1 ? sel[0] : '';
  useEffect(() => { setOpen(false); }, [selId]);

  if (sel.length !== 1 || editing || proposal) return null;
  const node = doc.nodes[sel[0]];
  if (!node) return null;
  const actions = nodeActions(doc, node.id, maybeVectors());
  if (!actions.length) return null;

  const s = 1 / zoom;
  const x = node.x + node.w + 8 * s;
  const y = node.y - 4 * s;
  const rowH = 22 * s;
  const panelW = 190 * s;

  return (
    <g data-ai="node-actions">
      <g transform={`translate(${x},${y})`} style={{ cursor: 'pointer' }}
         onPointerDown={(e) => { e.stopPropagation(); }}
         onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>
        <title>AI actions for this shape</title>
        <circle cx={9 * s} cy={9 * s} r={9 * s} fill={ACCENT} opacity={open ? 1 : 0.85} />
        <text x={9 * s} y={12.5 * s} textAnchor="middle" fontSize={9 * s} fontWeight={700} fill="#fff"
              fontFamily="Inter, sans-serif" style={{ pointerEvents: 'none' }}>AI</text>
      </g>

      {open ? (
        <g transform={`translate(${x},${y + 22 * s})`} data-ai="node-actions-menu">
          <rect width={panelW} height={rowH * actions.length + 6 * s} rx={6 * s}
                fill="#fff" stroke="#CBD5E1" strokeWidth={s} />
          {actions.map((a, i) => (
            <g key={a.id} transform={`translate(0,${3 * s + i * rowH})`} style={{ cursor: 'pointer' }}
               onPointerDown={(e) => { e.stopPropagation(); }}
               onClick={(e) => {
                 e.stopPropagation();
                 setOpen(false);
                 applyOpsNow(`AI: ${a.title}`, a.ops);
               }}>
              <title>{a.hint}</title>
              <rect width={panelW} height={rowH} fill="transparent" />
              <text x={9 * s} y={15 * s} fontSize={11.5 * s} fill="#0B1F3A" fontFamily="Inter, sans-serif">
                {a.title.length > 28 ? a.title.slice(0, 27) + '…' : a.title}
              </text>
            </g>
          ))}
        </g>
      ) : null}
    </g>
  );
}
