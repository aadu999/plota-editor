/**
 * The Stencils panel — searchable, categorised swatches for the BPMN, UML, ERD
 * and network libraries. Registered through `commandRegistry`, so the Shell
 * shows it as an extra left tab without knowing anything about it.
 *
 * Drag payload is exactly the one the built-in shape palette uses
 * (`application/x-shape`), so the canvas needs no changes; the drag also arms
 * `armNodeInit` with the stencil's default style, because the theme has no
 * entry for these kinds.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import type { Rect, ShapeKind } from '../engine/types.ts';
import { SHAPES } from '../engine/shapes.ts';
import { useEditor } from '../engine/store.ts';
import { Icon } from '../ui/icons.tsx';
import {
  STENCIL_CATEGORIES, STENCIL_KEYWORDS, stencilDefaultStyle, stencilDropPatch, type StencilKind,
} from './catalog.ts';
import ErdPanel from './ErdPanel.tsx';
import { armStencilDrag } from '../data/actions.ts';

export const SHAPE_DND_TYPE = 'application/x-shape';

function thumbRect(kind: StencilKind, w: number, h: number, pad = 5): Rect {
  const [nw, nh] = SHAPES[kind].size ?? [180, 84];
  const k = Math.min((w - pad * 2) / nw, (h - pad * 2) / nh);
  const rw = Math.max(8, nw * k), rh = Math.max(8, nh * k);
  return { x: (w - rw) / 2, y: (h - rh) / 2, w: rw, h: rh };
}

export function StencilThumb({ kind, w = 46, h = 32 }: { kind: StencilKind; w?: number; h?: number }): JSX.Element {
  const def = SHAPES[kind];
  const r = thumbRect(kind, w, h);
  const st = stencilDefaultStyle(kind) ?? {};
  const stroke = st.stroke && st.stroke !== 'none' ? st.stroke : '#7C93AB';
  return (
    <svg className="thumb" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <g stroke={stroke} strokeWidth={1.2} fill={st.fill && st.fill !== 'none' ? st.fill : 'transparent'}
         color={stroke} vectorEffect="non-scaling-stroke">
        <path d={def.path(r)} />
      </g>
      {def.decor ? (
        <g stroke={stroke} strokeWidth={0.9} fill="none" color={stroke}
           dangerouslySetInnerHTML={{ __html: def.decor(r) }} />
      ) : null}
    </svg>
  );
}

function StencilButton({ kind }: { kind: StencilKind }): JSX.Element {
  const setPendingShape = useEditor((s) => s.setPendingShape);
  const setTool = useEditor((s) => s.setTool);
  const pending = useEditor((s) => s.pendingShape);
  const tool = useEditor((s) => s.tool);
  const active = pending === kind && tool === 'shape';
  return (
    <button
      type="button"
      className={'shape-btn' + (active ? ' active' : '')}
      data-stencil={kind}
      title={`${SHAPES[kind].label} — click to arm, or drag onto the canvas`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SHAPE_DND_TYPE, kind);
        e.dataTransfer.setData('text/plain', kind);
        e.dataTransfer.effectAllowed = 'copy';
        armStencilDrag(kind as ShapeKind, stencilDropPatch(kind));
      }}
      onClick={() => { armStencilDrag(kind as ShapeKind, stencilDropPatch(kind)); setPendingShape(kind as ShapeKind); setTool('shape'); }}
    >
      <StencilThumb kind={kind} />
      <span className="shape-l">{SHAPES[kind].label}</span>
    </button>
  );
}

export default function StencilPanel(): JSX.Element {
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return STENCIL_CATEGORIES.map((c) => ({
      ...c,
      kinds: c.kinds.filter((k) => !needle
        || SHAPES[k].label.toLowerCase().includes(needle)
        || k.toLowerCase().includes(needle)
        || (STENCIL_KEYWORDS[k] ?? '').includes(needle)
        || c.title.toLowerCase().includes(needle)),
    })).filter((c) => c.kinds.length);
  }, [q]);

  return (
    <div className="palette" data-panel="stencils">
      <div className="panel-search">
        <Icon name="search" size={13} />
        <input className="inp" placeholder="Search stencils" value={q} data-testid="stencil-search"
               onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        {q ? (
          <button type="button" className="mini" onClick={() => setQ('')} title="Clear">
            <Icon name="close" size={11} />
          </button>
        ) : null}
      </div>

      <div className="panel-scroll">
        <ErdPanel />
        {groups.map((c) => (
          <section key={c.id} className="shape-group">
            <h3 className="group-t">{c.title}</h3>
            <div className="shape-grid">
              {c.kinds.map((k) => <StencilButton key={k} kind={k} />)}
            </div>
          </section>
        ))}
        {!groups.length ? <p className="empty">No stencils match “{q}”.</p> : null}
      </div>

      <footer className="panel-foot">BPMN · UML · ERD · network. Drag onto the canvas, or click to arm.</footer>
    </div>
  );
}
