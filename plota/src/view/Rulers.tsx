/**
 * Horizontal / vertical rulers with pointer tracking, plus the persistent
 * guide lines dragged off them. Guides live in `uiState.viewGuides`; the
 * snapping itself is in `guideSnap.ts` so the canvas needs no changes.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX, PointerEvent as RPointerEvent } from 'react';
import type { Vec } from '../engine/types';
import { useUI } from '../ui/uiState';
import { newGuideId } from './guides';
import type { ViewGuide } from './guides';
import { docToScreen } from './geometry';
import { useCanvasWrap, useEditorFrame, useElementSize } from './useCanvasRect';
import { ticksFor } from './rulerTicks';

export const RULER = 18;

interface DragState {
  id: string;
  axis: 'x' | 'y';
}

export default function Rulers(): JSX.Element | null {
  const on = useUI((s) => s.rulersOn);
  const presenting = useUI((s) => s.presenting);
  const guides = useUI((s) => s.viewGuides);
  const st = useEditorFrame();
  const wrap = useCanvasWrap();
  const size = useElementSize(wrap);
  const [pointer, setPointer] = useState<Vec | null>(null);
  const drag = useRef<DragState | null>(null);
  const view = st.view;

  // pointer marker on both rulers
  useEffect(() => {
    if (!on || !wrap) return;
    const move = (e: PointerEvent) => {
      const r = wrap.getBoundingClientRect();
      setPointer({ x: e.clientX - r.left, y: e.clientY - r.top });
    };
    const leave = () => setPointer(null);
    wrap.addEventListener('pointermove', move);
    wrap.addEventListener('pointerleave', leave);
    return () => { wrap.removeEventListener('pointermove', move); wrap.removeEventListener('pointerleave', leave); };
  }, [on, wrap]);

  // one global drag handler for both new and existing guides
  useEffect(() => {
    if (!wrap) return;
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const r = wrap.getBoundingClientRect();
      const local = { x: e.clientX - r.left, y: e.clientY - r.top };
      const at = d.axis === 'x' ? (local.x - view.x) / view.zoom : (local.y - view.y) / view.zoom;
      useUI.getState().moveGuide(d.id, Math.round(at));
    };
    const up = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      const r = wrap.getBoundingClientRect();
      const local = { x: e.clientX - r.left, y: e.clientY - r.top };
      const backOnRuler = d.axis === 'x' ? local.x < RULER : local.y < RULER;
      const outside = local.x < 0 || local.y < 0 || local.x > r.width || local.y > r.height;
      if (backOnRuler || outside) {
        useUI.getState().removeGuide(d.id);
        useUI.getState().notify('Guide removed');
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [wrap, view.x, view.y, view.zoom]);

  if (!on || presenting) return null;

  const docAt = (local: Vec, axis: 'x' | 'y'): number =>
    axis === 'x' ? (local.x - view.x) / view.zoom : (local.y - view.y) / view.zoom;

  const startNew = (axis: 'x' | 'y') => (e: RPointerEvent) => {
    e.preventDefault();
    const r = wrap!.getBoundingClientRect();
    const local = { x: e.clientX - r.left, y: e.clientY - r.top };
    const g: ViewGuide = { id: newGuideId(), axis, at: Math.round(docAt(local, axis)) };
    useUI.getState().addGuide(g);
    drag.current = { id: g.id, axis };
  };

  const startExisting = (g: ViewGuide) => (e: RPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    drag.current = { id: g.id, axis: g.axis };
  };

  const xTicks = ticksFor(view, size.w || 0, 'x');
  const yTicks = ticksFor(view, size.h || 0, 'y');

  return (
    <div className="rulers" aria-hidden={false}>
      <div className="rl-corner" title="Rulers — drag from a ruler to add a guide" />

      <div
        className="rl rl-h"
        role="separator"
        aria-label="Horizontal ruler — drag down to create a guide"
        onPointerDown={startNew('y')}
      >
        <svg width="100%" height={RULER}>
          {xTicks.map((v) => {
            const sx = docToScreen({ x: v, y: 0 }, view).x;
            return (
              <g key={v} transform={`translate(${sx},0)`}>
                <line x1={0} y1={RULER - 6} x2={0} y2={RULER} className="rl-tick" />
                <text x={3} y={9} className="rl-lab">{v}</text>
              </g>
            );
          })}
          {pointer ? <line x1={pointer.x} y1={0} x2={pointer.x} y2={RULER} className="rl-cursor" /> : null}
        </svg>
      </div>

      <div
        className="rl rl-v"
        role="separator"
        aria-label="Vertical ruler — drag right to create a guide"
        onPointerDown={startNew('x')}
      >
        <svg width={RULER} height="100%">
          {yTicks.map((v) => {
            const sy = docToScreen({ x: 0, y: v }, view).y;
            return (
              <g key={v} transform={`translate(0,${sy})`}>
                <line x1={RULER - 6} y1={0} x2={RULER} y2={0} className="rl-tick" />
                <text x={4} y={12} className="rl-lab rl-lab-v" transform="rotate(-90)">{v}</text>
              </g>
            );
          })}
          {pointer ? <line x1={0} y1={pointer.y} x2={RULER} y2={pointer.y} className="rl-cursor" /> : null}
        </svg>
      </div>

      <div className="rl-guides">
        {guides.map((g) => {
          const p = docToScreen({ x: g.at, y: g.at }, view);
          const style = g.axis === 'x'
            ? { left: `${p.x}px`, top: 0, bottom: 0, width: '1px' }
            : { top: `${p.y}px`, left: 0, right: 0, height: '1px' };
          return (
            <div
              key={g.id}
              className={'rl-guide ' + (g.axis === 'x' ? 'v' : 'h')}
              style={style}
              data-guide={g.id}
              data-at={g.at}
              title={`Guide at ${g.axis} = ${g.at} — drag onto the ruler to remove`}
              onPointerDown={startExisting(g)}
              onDoubleClick={() => useUI.getState().removeGuide(g.id)}
            />
          );
        })}
      </div>
    </div>
  );
}
