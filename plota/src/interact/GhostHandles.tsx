/**
 * Two canvas affordances that live in document space, drawn inside the
 * canvas's own transform so they scale and pan with the drawing:
 *
 *   ghosts   a faint "+" just off each side of the single selected shape;
 *            clicking one drops a connected sibling in that direction
 *   grips    a handle in the gap between aligned shapes; dragging it re-spaces
 *            the whole run at once
 *
 * Both are overlay only — they are registered through the command registry and
 * never enter `io/exportSvg`, so nothing here can change what a diagram looks
 * like when it is printed.
 */
import { useEffect, useState } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { useEditor } from '../engine/store';
import { useSettledView } from '../view/useCanvasRect';
import type { Vec } from '../engine/types';
import * as TF from '../engine/transform';
import { commitRespace, quickAdd, respaceQuiet, selectionRun } from './actions';
import { DIRS, MIN_RUN_GAP, gapRects, type Dir, type SpacingRun } from './geometry';

/** Gap between a shape's outline and the centre of its ghost, screen px. */
const GHOST_OFFSET = 20;
const GHOST_R = 10;

const DIR_TITLE: Record<Dir, string> = {
  n: 'Add a connected shape above',
  e: 'Add a connected shape to the right',
  s: 'Add a connected shape below',
  w: 'Add a connected shape to the left',
};

/** Document point for a pointer event inside the canvas SVG. */
function docPoint(e: ReactPointerEvent, view: { x: number; y: number; zoom: number }): Vec {
  const svg = (e.currentTarget as Element).closest('.dg-svg');
  const r = svg?.getBoundingClientRect();
  const left = r?.left ?? 0, top = r?.top ?? 0;
  return { x: (e.clientX - left - view.x) / view.zoom, y: (e.clientY - top - view.y) / view.zoom };
}

export function GhostHandles(): JSX.Element | null {
  const sel = useEditor((s) => s.sel);
  const doc = useEditor((s) => s.doc);
  // sized for the settled zoom, like the canvas's own handles (`useSettledView`)
  const zoom = useSettledView().zoom;
  const editing = useEditor((s) => s.editingText);
  const connect = useEditor((s) => s.connect);
  const [hot, setHot] = useState<Dir | null>(null);
  const [hotGrip, setHotGrip] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ run: SpacingRun; gap: number; from: number } | null>(null);

  // a spacing drag owns the pointer until it is released, wherever it goes
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent): void => {
      const v = useEditor.getState().view;
      const svg = document.querySelector('.dg-canvas-wrap .dg-svg');
      const r = svg?.getBoundingClientRect();
      const at = drag.run.axis === 'h'
        ? (e.clientX - (r?.left ?? 0) - v.x) / v.zoom
        : (e.clientY - (r?.top ?? 0) - v.y) / v.zoom;
      respaceQuiet(drag.run, Math.max(MIN_RUN_GAP, drag.gap + (at - drag.from)));
    };
    const up = (): void => { commitRespace(); setDrag(null); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [drag]);

  if (editing || connect) return null;
  const k = 1 / zoom;

  const single = sel.nodes.length === 1 ? doc.nodes[sel.nodes[0]] : null;
  const ghostable = single && !TF.isNodeLocked(single, doc.layers) && !TF.isContainer(single)
    ? single : null;

  // spacing grips follow the selection's run; they are what "drag in the gap"
  // is discoverable through, so they only appear once something is selected
  const run = sel.nodes.length ? selectionRun() : null;
  const grips = run ? gapRects(run, doc.nodes) : [];

  if (!ghostable && !grips.length) return null;

  return (
    <g data-interact="handles">
      {ghostable && DIRS.map((dir) => {
        const off = GHOST_OFFSET * k;
        const c: Vec =
          dir === 'n' ? { x: ghostable.x + ghostable.w / 2, y: ghostable.y - off } :
          dir === 's' ? { x: ghostable.x + ghostable.w / 2, y: ghostable.y + ghostable.h + off } :
          dir === 'e' ? { x: ghostable.x + ghostable.w + off, y: ghostable.y + ghostable.h / 2 } :
                        { x: ghostable.x - off, y: ghostable.y + ghostable.h / 2 };
        const r = GHOST_R * k;
        const on = hot === dir;
        const arm = r * 0.52;
        return (
          <g key={dir} data-ghost={dir} style={{ cursor: 'pointer' }}
             onPointerEnter={() => setHot(dir)} onPointerLeave={() => setHot(null)}
             onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); }}
             onClick={(e) => { e.stopPropagation(); quickAdd(ghostable.id, dir); }}>
            <title>{DIR_TITLE[dir]}</title>
            {/* a generous invisible target: the visible dot is 20px across, and
                a 20px click target is a miss waiting to happen */}
            <circle cx={c.x} cy={c.y} r={r * 1.8} fill="transparent" />
            <circle cx={c.x} cy={c.y} r={r}
                    fill={on ? '#2C7BE5' : '#FFFFFF'} fillOpacity={on ? 1 : 0.86}
                    stroke="#2C7BE5" strokeWidth={1.4 * k} strokeOpacity={on ? 1 : 0.45} />
            <path d={`M${c.x - arm},${c.y} H${c.x + arm} M${c.x},${c.y - arm} V${c.y + arm}`}
                  stroke={on ? '#FFFFFF' : '#2C7BE5'} strokeWidth={1.7 * k}
                  strokeLinecap="round" strokeOpacity={on ? 1 : 0.7} />
          </g>
        );
      })}

      {run && grips.map(({ index, rect }) => {
        const horiz = run.axis === 'h';
        const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
        const half = Math.min(11 * k, (horiz ? rect.h : rect.w) / 3);
        const live = drag?.run === run || hotGrip === index;
        return (
          <g key={'gap' + index} data-grip={index}
             style={{ cursor: horiz ? 'col-resize' : 'row-resize' }}
             onPointerEnter={() => setHotGrip(index)}
             onPointerLeave={() => setHotGrip(null)}
             onPointerDown={(e) => {
               e.stopPropagation();
               const p = docPoint(e, useEditor.getState().view);
               setDrag({ run, gap: run.gaps[index], from: horiz ? p.x : p.y });
             }}>
            <title>{`Drag to re-space all ${run.ids.length} shapes in this run (gap ${Math.round(run.gaps[index])}px)`}</title>
            <rect x={horiz ? cx - 7 * k : rect.x} y={horiz ? rect.y : cy - 7 * k}
                  width={horiz ? 14 * k : rect.w} height={horiz ? rect.h : 14 * k}
                  fill="transparent" />
            <rect x={cx - (live ? 4 : 3) * k} y={cy - half} width={(live ? 8 : 6) * k} height={half * 2}
                  transform={horiz ? undefined : `rotate(90 ${cx} ${cy})`}
                  rx={3 * k} fill={live ? '#2C7BE5' : '#7EA6D8'} fillOpacity={live ? 0.95 : 0.4} />
          </g>
        );
      })}
    </g>
  );
}
