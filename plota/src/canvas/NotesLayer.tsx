/**
 * The notes layer on the canvas (NOTES-BADGES-2): exactly the markup the
 * export writes (`notes/svg.ts`), placed against the canvas's own connector
 * routes and label chips, so a note sits on screen where it sits in the file.
 *
 * Only the note elements take the pointer (the layer itself does not, so it
 * never blocks a shape): a click on a marker, badge or panel entry selects
 * what the note is on and opens the Notes panel on it; a double-click opens
 * its editor there too.
 */
import { memo, useEffect, useMemo, useRef } from 'react';
import type { JSX } from 'react';
import type { Doc } from '../engine/types';
import { useEditor } from '../engine/store';
import { PANEL_GAP, layoutNotes } from '../notes/layout';
import { notesSvg } from '../notes/svg';
import { markedNotes } from '../notes/model';
import { jumpToNote, openNotesPanel } from '../notes/notesUi';
import { edgeLabelChipRect, edgeLabelWeight } from '../style/edgeLabelGeometry';
import { resolveEdgeStyle, type ConnectorGeometry } from './connectorGeometry';

const noteOf = (target: EventTarget | null): string | null => {
  const el = (target as Element | null)?.closest?.('[data-note]');
  return el?.getAttribute('data-note') ?? null;
};

const isPanelDragHandle = (target: EventTarget | null): boolean =>
  Boolean((target as Element | null)?.closest?.('[data-notes-panel-drag]'));

const toWorld = (svg: SVGSVGElement | null, clientX: number, clientY: number): { x: number; y: number } => {
  if (!svg) return { x: clientX, y: clientY };
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: clientX, y: clientY };
  const pt = svg.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  const w = pt.matrixTransform(ctm.inverse());
  return { x: w.x, y: w.y };
};

export const NotesLayer = memo(function NotesLayer({ doc, geometry }: { doc: Doc; geometry: ConnectorGeometry }): JSX.Element | null {
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);
  const { html, lay } = useMemo(() => {
    if (!markedNotes(doc).length) return { html: '', lay: null };
    const layout = layoutNotes(doc, {
      route: (id) => geometry.routed.get(id)?.points,
      chip: (id) => {
        const e = doc.edges[id];
        const r = geometry.routed.get(id);
        if (!e?.label || !r || r.points.length < 2) return undefined;
        const spot = geometry.spots.get(id) ?? { t: e.labelPos ?? 0.5, dx: 0, dy: 0 };
        const s = resolveEdgeStyle(e, doc.theme);
        return edgeLabelChipRect(r.points, spot.t, e.label, s.fontSize ?? 11.5, edgeLabelWeight(s), spot);
      },
    });
    return { html: notesSvg(doc, layout, { interactive: true }), lay: layout };
  }, [doc, geometry]);
  if (!html) return null;
  return (
    <g
      className="dg-notes"
      data-layer="notes"
      style={{ pointerEvents: 'none' }}
      // acted on at the press, not the click: a press on a marker can re-render the layer (its
      // markup is replaced) or land the release on a hover handle, and the browser then sends
      // the click to a common ancestor — measured in the built editor, the click never arrived
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (isPanelDragHandle(e.target) && lay?.panel) {
          e.stopPropagation();
          e.preventDefault();
          if (e.detail >= 2) {
            useEditor.getState().mutate('Reset notes panel', (d) => {
              const o = { ...(d.notesPanel ?? {}) };
              delete o.side; delete o.x; delete o.y;
              d.notesPanel = Object.keys(o).length ? o : undefined;
            });
            return;
          }
          const svg = (e.currentTarget as SVGGElement).ownerSVGElement;
          const start = toWorld(svg, e.clientX, e.clientY);
          const origNotesPanel = useEditor.getState().doc.notesPanel;
          const origX = lay.panel.x;
          const origY = lay.panel.y;
          const pw = lay.panel.w;
          const ph = lay.panel.h;
          const B = lay.content;
          const pointerId = e.pointerId;
          let lastX = origX, lastY = origY, moved = false;
          const onMove = (ev: PointerEvent): void => {
            if (ev.pointerId !== pointerId) return;
            const cur = toWorld(svg, ev.clientX, ev.clientY);
            let nx = Math.round(origX + (cur.x - start.x));
            let ny = Math.round(origY + (cur.y - start.y));
            if (B) {
              const snap = (v: number, targets: number[]): number => {
                for (const t of targets) if (Math.abs(v - t) <= 12) return Math.round(t);
                return v;
              };
              nx = snap(nx, [B.x, B.x + B.w + PANEL_GAP, B.x - PANEL_GAP - pw, B.x + (B.w - pw) / 2, B.x + B.w - pw]);
              ny = snap(ny, [B.y, B.y + B.h + PANEL_GAP, B.y - PANEL_GAP - ph, B.y + (B.h - ph) / 2, B.y + B.h - ph]);
            }
            if (nx === lastX && ny === lastY) return;
            lastX = nx; lastY = ny; moved = true;
            useEditor.setState((s) => ({
              doc: { ...s.doc, notesPanel: { ...(origNotesPanel ?? {}), side: 'custom', x: nx, y: ny } },
            }));
          };
          const cleanup = (): void => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onCancel);
            if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
          };
          const onCancel = (ev: PointerEvent): void => {
            if (ev.pointerId !== pointerId) return;
            cleanup();
            if (moved) {
              useEditor.setState((s) => ({ doc: { ...s.doc, notesPanel: origNotesPanel } }));
            }
          };
          const onUp = (ev: PointerEvent): void => {
            if (ev.pointerId !== pointerId) return;
            cleanup();
            if (moved) {
              useEditor.setState((s) => ({ doc: { ...s.doc, notesPanel: origNotesPanel } }));
              useEditor.getState().mutate('Move notes panel', (d) => {
                d.notesPanel = { ...(origNotesPanel ?? {}), side: 'custom', x: lastX, y: lastY };
              });
            }
          };
          dragCleanupRef.current?.();
          dragCleanupRef.current = cleanup;
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onCancel);
          return;
        }
        const id = noteOf(e.target);
        if (!id) return;
        e.stopPropagation();
        e.preventDefault();
        if (e.detail >= 2) { openNotesPanel(id); return; }
        jumpToNote(id, false);
        openNotesPanel(id);
      }}
      onDoubleClick={(e) => { if (noteOf(e.target) || isPanelDragHandle(e.target)) e.stopPropagation(); }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
