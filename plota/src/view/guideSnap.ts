/**
 * Applies ruler-guide snapping to canvas drags without touching Canvas.tsx:
 * we watch the editor store, and when a pointer drag has just moved the
 * selection we nudge it onto the nearest guide with the same `mutateQuiet`
 * the canvas itself uses (so it folds into the drag's single history entry).
 */
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { GUIDE_TOL, resolveGuideSnap } from './guides';

let pointerDown = false;
let applying = false;
let stop: (() => void) | null = null;

export function startGuideSnapDriver(): () => void {
  if (stop) return stop;
  const down = () => { pointerDown = true; };
  const up = () => { pointerDown = false; };
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);

  const unsub = useEditor.subscribe((s, prev) => {
    if (applying || !pointerDown) return;
    if (s.doc === prev.doc) return;
    const ui = useUI.getState();
    if (!ui.snapGuides || !ui.viewGuides.length || ui.presenting) return;
    const ids = s.sel.nodes.filter((id) => s.doc.nodes[id] && prev.doc.nodes[id]);
    if (!ids.length) return;
    const moved = ids.some((id) =>
      s.doc.nodes[id].x !== prev.doc.nodes[id].x || s.doc.nodes[id].y !== prev.doc.nodes[id].y);
    if (!moved) return;

    const ns = ids.map((id) => s.doc.nodes[id]);
    const x = Math.min(...ns.map((n) => n.x));
    const y = Math.min(...ns.map((n) => n.y));
    const box = {
      x, y,
      w: Math.max(...ns.map((n) => n.x + n.w)) - x,
      h: Math.max(...ns.map((n) => n.y + n.h)) - y,
    };
    // the canvas has already grid-snapped the drag, so widen the window by
    // half a grid step — otherwise a guide sitting between two grid lines can
    // never be reached.
    const tol = GUIDE_TOL + (s.snap && s.gridSize > 0 ? s.gridSize / 2 : 0);
    const snap = resolveGuideSnap(box, ui.viewGuides, tol);
    if (!snap.dx && !snap.dy) return;

    applying = true;
    try {
      s.mutateQuiet((d) => {
        ids.forEach((id) => {
          const n = d.nodes[id];
          if (!n) return;
          n.x = Math.round(n.x + snap.dx);
          n.y = Math.round(n.y + snap.dy);
        });
      });
    } finally {
      applying = false;
    }
  });

  stop = () => {
    window.removeEventListener('pointerdown', down, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
    unsub();
    stop = null;
  };
  return stop;
}
