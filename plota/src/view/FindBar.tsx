/**
 * Ctrl/Cmd+F find-in-diagram. Plain incremental text matching over node text,
 * node body and edge labels — no AI involved. Enter / Shift+Enter step the
 * hits, each one is selected, centred and pulsed.
 */
import { useEffect, useMemo, useRef } from 'react';
import type { JSX } from 'react';
import type { Vec } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { Icon } from '../ui/icons';
import { findMatches, matchLabel, stepHit } from './find';
import type { FindHit } from './find';
import { useFind } from './findStore';
import { centreView } from './geometry';
import { animateView } from './zoom';
import { useCanvasWrap, useElementSize } from './useCanvasRect';

/** Document-space centre of whatever a hit points at. */
export function hitCentre(hit: FindHit): Vec | null {
  const { doc } = useEditor.getState();
  if (hit.kind === 'node') {
    const n = doc.nodes[hit.id];
    return n ? { x: n.x + n.w / 2, y: n.y + n.h / 2 } : null;
  }
  const e = doc.edges[hit.id];
  if (!e) return null;
  const pt = (end: typeof e.from): Vec | null => {
    if (end.node) {
      const n = doc.nodes[end.node];
      return n ? { x: n.x + n.w / 2, y: n.y + n.h / 2 } : null;
    }
    return end.point ?? null;
  };
  const a = pt(e.from), b = pt(e.to);
  if (!a || !b) return a ?? b;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function revealHit(hit: FindHit, canvas: { w: number; h: number }): void {
  const ed = useEditor.getState();
  ed.select(hit.kind === 'node' ? { nodes: [hit.id], edges: [] } : { nodes: [], edges: [hit.id] });
  const c = hitCentre(hit);
  if (c) {
    const target = { ...centreView(c, ed.view, canvas.w, canvas.h), zoom: ed.view.zoom };
    animateView(ed.view, target, (v) => useEditor.getState().setView(v), 200);
  }
  useFind.getState().set({ pulse: hit.id });
  window.setTimeout(() => {
    if (useFind.getState().pulse === hit.id) useFind.getState().set({ pulse: null });
  }, 1400);
}

export default function FindBar(): JSX.Element | null {
  const open = useUI((s) => s.findOpen);
  const setOpen = useUI((s) => s.setFindOpen);
  const query = useFind((s) => s.query);
  const hits = useFind((s) => s.hits);
  const index = useFind((s) => s.index);
  const doc = useEditor((s) => s.doc);
  const wrap = useCanvasWrap();
  const canvas = useElementSize(wrap);
  const inputRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(() => findMatches(doc, query), [doc, query]);

  // incremental: as the query changes, jump to and pulse the best match
  useEffect(() => {
    if (!open) return;
    const first = matches.length ? 0 : -1;
    useFind.getState().set({ hits: matches, index: first });
    if (first < 0) return;
    const id = window.setTimeout(
      () => revealHit(matches[0], { w: canvas.w || window.innerWidth, h: canvas.h || window.innerHeight }),
      140,
    );
    return () => window.clearTimeout(id);
  }, [matches, open, canvas.w, canvas.h]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
    else useFind.getState().set({ pulse: null, hits: [], index: -1 });
  }, [open]);

  if (!open) return null;

  const step = (dir: 1 | -1) => {
    const list = useFind.getState().hits;
    if (!list.length) return;
    const next = stepHit(list.length, useFind.getState().index, dir);
    useFind.getState().set({ index: next });
    revealHit(list[next], { w: canvas.w || window.innerWidth, h: canvas.h || window.innerHeight });
  };

  const current = index >= 0 ? hits[index] : undefined;

  return (
    <div className="findbar" role="search" aria-label="Find in diagram">
      <Icon name="search" size={13} />
      <input
        ref={inputRef}
        className="find-inp"
        type="search"
        value={query}
        placeholder="Find in diagram…"
        aria-label="Find in diagram"
        onChange={(e) => useFind.getState().set({ query: e.target.value })}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
        }}
      />
      <span className="find-count mono" data-count={hits.length} aria-live="polite">
        {query ? matchLabel(hits.length, index) : ''}
      </span>
      {current ? <span className="find-what">{current.kind === 'node' ? 'node' : 'edge'} · {current.field}</span> : null}
      <button type="button" className="find-btn" title="Previous match (⇧Enter)" disabled={!hits.length} onClick={() => step(-1)}>
        <Icon name="chevronUp" size={13} />
      </button>
      <button type="button" className="find-btn" title="Next match (Enter)" disabled={!hits.length} onClick={() => step(1)}>
        <Icon name="chevronDown" size={13} />
      </button>
      <button type="button" className="find-btn" title="Close (Esc)" onClick={() => setOpen(false)}>
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}

/** Canvas-layer overlay: pulse ring around the current hit. */
export function FindPulse(): JSX.Element | null {
  const pulse = useFind((s) => s.pulse);
  const doc = useEditor((s) => s.doc);
  if (!pulse) return null;
  const n = doc.nodes[pulse];
  if (n) {
    return (
      <rect className="find-pulse" x={n.x - 6} y={n.y - 6} width={n.w + 12} height={n.h + 12} rx={10}
            fill="none" pointerEvents="none" />
    );
  }
  const e = doc.edges[pulse];
  if (!e) return null;
  const c = hitCentre({ kind: 'edge', id: pulse, field: 'label', value: '', index: 0, score: 0 });
  if (!c) return null;
  return <circle className="find-pulse" cx={c.x} cy={c.y} r={26} fill="none" pointerEvents="none" />;
}
