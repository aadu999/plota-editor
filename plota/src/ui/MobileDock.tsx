/**
 * The phone's chrome: a dock of tools along the bottom edge, and the grip on
 * each bottom sheet.
 *
 * On a phone the two side panels are bottom sheets (see `responsive.css`) and
 * at most one is up at a time, so the drawing is never boxed in from both
 * sides. The dock is where the thumb already is: the four tools, a large Add
 * that raises the library, Style that raises the inspector, and View, which
 * hands the screen to the drawing (presentation mode — pinch, pan, page
 * through, nothing editable).
 */
import { useRef } from 'react';
import type { JSX } from 'react';
import type { Tool } from '../engine/types';
import { useEditor } from '../engine/store';
import { Icon } from './icons';
import type { IconName } from './icons';
import { useUI } from './uiState';
import { enterPresentation } from '../view/Presentation';
import { sheetShouldClose } from './responsive';

/** Which sheet is up. Raising one lowers the other. */
export function showSheet(which: 'left' | 'right' | null): void {
  const ui = useUI.getState();
  if (which === 'left') {
    if (ui.inspectorOpen) ui.toggleInspector();
    if (!ui.leftOpen) ui.toggleLeft();
  } else if (which === 'right') {
    if (ui.leftOpen) ui.toggleLeft();
    if (ui.rightTab !== 'inspector' && !ui.aiOpen) ui.setRightTab('inspector');
    if (!ui.inspectorOpen) ui.toggleInspector();
  } else {
    if (ui.leftOpen) ui.toggleLeft();
    if (ui.inspectorOpen) ui.toggleInspector();
  }
}

const TOOLS: { tool: Tool; icon: IconName; label: string }[] = [
  { tool: 'select', icon: 'select', label: 'Select' },
  { tool: 'pan', icon: 'pan', label: 'Pan' },
  { tool: 'connect', icon: 'connect', label: 'Connect' },
  { tool: 'text', icon: 'text', label: 'Text' },
];

export function MobileDock(): JSX.Element {
  const tool = useEditor((s) => s.tool);
  const setTool = useEditor((s) => s.setTool);
  const leftOpen = useUI((s) => s.leftOpen);
  const inspectorOpen = useUI((s) => s.inspectorOpen);
  const hasSel = useEditor((s) => s.sel.nodes.length + s.sel.edges.length > 0);
  return (
    <nav className="m-dock" aria-label="Tools">
      {TOOLS.map((t) => (
        <button key={t.tool} type="button" className={'m-dock-btn' + (tool === t.tool ? ' on' : '')}
                aria-pressed={tool === t.tool} aria-label={t.label}
                onClick={() => { setTool(t.tool); showSheet(null); }}>
          <Icon name={t.icon} size={20} />
          <span className="m-dock-l">{t.label}</span>
        </button>
      ))}
      <button type="button" className={'m-dock-btn m-dock-add' + (leftOpen ? ' on' : '')}
              aria-pressed={leftOpen} aria-label="Add a shape, icon or figure"
              onClick={() => showSheet(leftOpen ? null : 'left')}>
        <span className="m-dock-plus"><Icon name="plus" size={22} /></span>
        <span className="m-dock-l">Add</span>
      </button>
      <button type="button" className={'m-dock-btn' + (inspectorOpen ? ' on' : '') + (hasSel ? ' has-sel' : '')}
              aria-pressed={inspectorOpen} aria-label={hasSel ? 'Style the selection' : 'Document settings'}
              onClick={() => showSheet(inspectorOpen ? null : 'right')}>
        <Icon name="sliders" size={20} />
        <span className="m-dock-l">Style</span>
      </button>
      <button type="button" className="m-dock-btn" aria-label="View only — pinch, pan and page through"
              onClick={() => { showSheet(null); enterPresentation(); }}>
        <Icon name="eye" size={20} />
        <span className="m-dock-l">View</span>
      </button>
    </nav>
  );
}

/**
 * The handle along a sheet's top edge: tap it, or drag it down, to lower the
 * sheet. A drag past the threshold (or a quick flick) closes it; a shorter one
 * springs back.
 */
export function SheetGrip({ label, onClose }: { label: string; onClose: () => void }): JSX.Element {
  const drag = useRef<{ y: number; t: number; sheet: HTMLElement | null } | null>(null);
  const settle = (sheet: HTMLElement | null) => {
    if (!sheet) return;
    sheet.style.transform = '';
    sheet.style.transition = '';
  };
  return (
    <div
      className="sheet-grip"
      role="button"
      tabIndex={0}
      aria-label={`Close ${label}`}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); onClose(); } }}
      onPointerDown={(e) => {
        const sheet = (e.currentTarget as HTMLElement).closest<HTMLElement>('.left, .right');
        drag.current = { y: e.clientY, t: performance.now(), sheet };
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        if (sheet) sheet.style.transition = 'none';
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d?.sheet) return;
        const dy = Math.max(0, e.clientY - d.y);
        d.sheet.style.transform = `translateY(${dy}px)`;
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        const dy = e.clientY - d.y;
        const ms = performance.now() - d.t;
        settle(d.sheet);
        if (Math.abs(dy) < 6 || sheetShouldClose(dy, ms)) onClose();
      }}
      onPointerCancel={() => { settle(drag.current?.sheet ?? null); drag.current = null; }}
    >
      <span className="sheet-grip-bar" />
    </div>
  );
}
