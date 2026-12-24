/**
 * Canvas overlay that ghosts the pending proposal: additions in green, removals
 * in red, moves as an outline at the destination with a leader line, relabels
 * as a chip. Drawn inside the transformed <g>, so it lives in document
 * coordinates and follows pan/zoom for free.
 */
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { useSettledView } from '../view/useCanvasRect';
import { useCopilot } from './copilotStore.ts';

const GREEN = '#15803D';
const RED = '#B91C1C';
const BLUE = '#0F4C81';

export default function GhostPreview(): JSX.Element | null {
  const proposal = useCopilot((s) => s.proposal);
  // sized for the settled zoom, like the canvas's own handles (`useSettledView`)
  const zoom = useSettledView().zoom;
  const nodes = useEditor((s) => s.doc.nodes);
  if (!proposal) return null;
  const d = proposal.diff;
  const w = 1.6 / zoom;
  const dash = `${6 / zoom} ${4 / zoom}`;

  return (
    <g data-ai="ghost-preview" style={{ pointerEvents: 'none' }}>
      {d.added.map((n) => (
        <g key={'a' + n.id}>
          <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={8}
                fill={GREEN} fillOpacity={0.1} stroke={GREEN} strokeWidth={w} strokeDasharray={dash} />
          <text x={n.x + n.w / 2} y={n.y + n.h / 2 + 4} textAnchor="middle"
                fontSize={12} fill={GREEN} fontFamily="Inter, sans-serif">{n.text || n.kind}</text>
        </g>
      ))}
      {d.removed.map((n) => (
        <g key={'r' + n.id}>
          <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={8}
                fill={RED} fillOpacity={0.12} stroke={RED} strokeWidth={w} strokeDasharray={dash} />
          <line x1={n.x} y1={n.y} x2={n.x + n.w} y2={n.y + n.h} stroke={RED} strokeWidth={w} />
        </g>
      ))}
      {d.moved.map(({ before, after }) => (
        <g key={'m' + after.id}>
          <rect x={after.x} y={after.y} width={after.w} height={after.h} rx={8}
                fill="none" stroke={BLUE} strokeWidth={w} strokeDasharray={dash} />
          <line x1={before.x + before.w / 2} y1={before.y + before.h / 2}
                x2={after.x + after.w / 2} y2={after.y + after.h / 2}
                stroke={BLUE} strokeWidth={w} strokeDasharray={dash} opacity={0.6} />
        </g>
      ))}
      {d.relabelled.map(({ after }) => (
        <g key={'l' + after.id}>
          <rect x={after.x} y={after.y - 20 / zoom} width={Math.max(60, after.w)} height={16 / zoom}
                rx={4 / zoom} fill={BLUE} opacity={0.9} />
          <text x={after.x + 5 / zoom} y={after.y - 8 / zoom} fontSize={11 / zoom} fill="#fff"
                fontFamily="Inter, sans-serif">{after.text || after.kind}</text>
        </g>
      ))}
      {d.addedEdges.map((e) => {
        const a = e.from.node ? nodes[e.from.node] : undefined;
        const b = e.to.node ? nodes[e.to.node] : undefined;
        const ghostA = a ?? d.added.find((n) => n.id === e.from.node);
        const ghostB = b ?? d.added.find((n) => n.id === e.to.node);
        if (!ghostA || !ghostB) return null;
        return (
          <line key={'e' + e.id}
                x1={ghostA.x + ghostA.w / 2} y1={ghostA.y + ghostA.h / 2}
                x2={ghostB.x + ghostB.w / 2} y2={ghostB.y + ghostB.h / 2}
                stroke={GREEN} strokeWidth={w} strokeDasharray={dash} />
        );
      })}
    </g>
  );
}
