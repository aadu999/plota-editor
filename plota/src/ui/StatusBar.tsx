/** Bottom strip: counts, selection, cursor position, zoom, last history entry. */
import type { JSX } from 'react';
import { useSettledView } from '../view/useCanvasRect';
import { useEditor } from '../engine/store';
import { usePointerPosition } from '../canvas/pointerPosition';
import { SHAPES } from '../engine/shapes';
import { useDevice } from './responsive';
import { useUI } from './uiState';
import { Icon } from './icons';
import { LiveBadge } from '../live/LiveUI';

function selectionSummary(): string {
  const { sel, doc } = useEditor.getState();
  const n = sel.nodes.length;
  const e = sel.edges.length;
  if (!n && !e) return 'No selection';
  if (n === 1 && !e) {
    const node = doc.nodes[sel.nodes[0]];
    if (node) {
      const label = node.text?.trim();
      return `${SHAPES[node.kind]?.label ?? node.kind}${label ? ` · “${label.length > 34 ? label.slice(0, 33) + '…' : label}”` : ''} · ${Math.round(node.w)}×${Math.round(node.h)}`;
    }
  }
  if (!n && e === 1) {
    const edge = doc.edges[sel.edges[0]];
    if (edge) return `Edge · ${edge.routing}${edge.label ? ` · “${edge.label}”` : ''}`;
  }
  const parts: string[] = [];
  if (n) parts.push(`${n} node${n === 1 ? '' : 's'}`);
  if (e) parts.push(`${e} edge${e === 1 ? '' : 's'}`);
  return parts.join(' + ') + ' selected';
}

export default function StatusBar(): JSX.Element {
  const nodeCount = useEditor((s) => Object.keys(s.doc.nodes).length);
  const edgeCount = useEditor((s) => Object.keys(s.doc.edges).length);
  const sel = useEditor((s) => s.sel);
  // follows the view once it settles — see `useSettledView`
  const zoom = useSettledView().zoom;
  const tool = useEditor((s) => s.tool);
  const dirty = useEditor((s) => s.dirty);
  const lastLabel = useEditor((s) => (s.past.length ? s.past[s.past.length - 1].label : null));
  const undoDepth = useEditor((s) => s.past.length);
  const mouse = usePointerPosition((s) => s.at);
  const toast = useUI((s) => s.toast);
  const toastAction = useUI((s) => s.toastAction);
  const progress = useUI((s) => s.progress);
  const phone = useDevice((d) => d.ff === 'phone');
  // `sel` and `zoom` stay subscribed (`useSettledView` is pinned by camera tests).
  void sel;
  void zoom;

  return (
    <footer className="statusbar">
      <span className="st-item mono">{nodeCount} nodes · {edgeCount} edges</span>
      <span className="st-sep" />
      <span className="st-item grow">{selectionSummary()}</span>

      {mouse ? (
        <span className="st-item mono" title="Cursor position in document coordinates">
          x {Math.round(mouse.x)} · y {Math.round(mouse.y)}
        </span>
      ) : null}

      {phone ? null : <LiveBadge />}
      <span className="st-sep" />
      <span className="st-item mono" title="Active tool">{tool}</span>
      <span className="st-sep" />
      <span className="st-item" title={`${undoDepth} step${undoDepth === 1 ? '' : 's'} in the undo stack`}>
        <Icon name="history" size={12} /> {lastLabel ?? 'No edits'}{dirty ? ' •' : ''}
      </span>
      {progress ? (
        <span className="st-toast st-progress" role="status" aria-live="polite" aria-busy="true">
          <span>{progress.label}{progress.total > 1 ? ` · ${progress.done} / ${progress.total}` : '…'}</span>
          {progress.total > 1 ? (
            <progress max={progress.total} value={progress.done} style={{ width: 90, height: 8, marginLeft: 8 }} />
          ) : null}
        </span>
      ) : null}
      {toast && !progress ? (
        <span className="st-toast" role="status" aria-live="polite" aria-atomic="true">
          <span>{toast}</span>
          {toastAction ? (
            <button type="button" className="st-toast-action" onClick={() => { useUI.setState({ toast: null, toastAction: null }); toastAction.run(); }}>{toastAction.label}</button>
          ) : null}
        </span>
      ) : null}
    </footer>
  );
}
