/**
 * The contextual toolbar: the handful of actions that matter for whatever is
 * selected, floating beside the selection instead of across the room in a rail.
 *
 * It is chrome, not document: it lives in the canvas wrapper's DOM (not the
 * SVG), is positioned in viewport pixels by `placeToolbar`, and flips to the
 * other side of the selection rather than covering it. Nothing here writes to
 * the document directly — every button calls an action in `actions.ts`, so the
 * toolbar and the command palette do the same thing.
 */
import { useEffect, useMemo, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { useEditor } from '../engine/store';
import { useSettledView } from '../view/useCanvasRect';
import type { DNode, Rect, ShapeKind } from '../engine/types';
import * as TF from '../engine/transform';
import { SHAPES } from '../engine/shapes';
import { Icon } from '../ui/icons';
import { useUI } from '../ui/uiState';
import { deleteSelectionWithChoice } from '../ui/LayersPanel';
import { alignNodes, distributeNodes } from '../ui/arrange';
import { placeToolbar, type ToolbarPlacement } from './geometry';
import { selectionBox } from './selectionBox';
import {
  insertBetweenNodes, insertTarget, selectConnected, selectSimilar,
  setSelectionFill, swapSelectedKind, tidySelection,
} from './actions';
import { ShapeThumb } from '../ui/ShapePalette';

/** Kinds offered by the swap menu: the ones a flow shape is plausibly *also*. */
const SWAP_KINDS: ShapeKind[] = [
  'process', 'start', 'end', 'decision', 'gate', 'data', 'store', 'document',
  'note', 'card', 'rect', 'ellipse', 'cloud', 'database', 'queue', 'component', 'person',
];

type MenuName = 'align' | 'shape' | 'select' | 'colour' | null;

export function FloatingToolbar(): JSX.Element | null {
  const sel = useEditor((s) => s.sel);
  // Placed for the settled view, and hidden while the view moves: following
  // every zoom step re-laid-out the page, which costs a re-layout of every
  // label on a large chart (`useSettledView`).
  const live = useEditor((s) => s.view);
  const view = useSettledView();
  const moving = live !== view;
  const doc = useEditor((s) => s.doc);
  const editing = useEditor((s) => s.editingText);
  const avoid = useEditor((s) => s.avoidObstacles);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 240, h: 34 });
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const [menu, setMenu] = useState<MenuName>(null);
  const [gesture, setGesture] = useState(false);

  // the canvas wrapper is our positioning context and our viewport
  const host = el?.parentElement ?? null;
  useEffect(() => {
    if (!host) return;
    const read = (): void => {
      const r = host.getBoundingClientRect();
      setVp((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(host);
    return () => ro.disconnect();
  }, [host]);

  /**
   * Stand down for the duration of a canvas gesture.
   *
   * A drag, a resize or a marquee moves the selection under the pointer, and a
   * bar that chases it is both distracting and a hit-test hazard the moment
   * the shape passes under it.
   */
  useEffect(() => {
    if (!host) return;
    const down = (e: PointerEvent): void => {
      if (!bar || !bar.contains(e.target as Node)) setGesture(true);
    };
    const up = (): void => setGesture(false);
    host.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      host.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [host, bar]);

  // The bar's width changes with what the selection offers, and the placement
  // depends on that width — so measure it, do not assume it.
  useEffect(() => {
    if (!bar) return;
    const read = (): void => {
      const r = bar.getBoundingClientRect();
      setSize((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [bar]);

  // a click anywhere else closes an open menu; Escape does too
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent): void => {
      if (bar && !bar.contains(e.target as Node)) setMenu(null);
    };
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') setMenu(null); };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key);
    };
  }, [menu, bar]);

  const nodes = sel.nodes.map((i) => doc.nodes[i]).filter(Boolean) as DNode[];
  const multi = nodes.length >= 2;
  const single = nodes.length === 1 ? nodes[0] : null;
  const between = useMemo(() => insertTarget(doc, sel), [doc, sel]);
  const box = useMemo(() => selectionBox(doc, sel, avoid), [doc, sel, avoid]);

  // The label editor already owns the space right over the shape; two floating
  // panels on one shape is noise, so the bar stands down while it is open.
  if (!box || editing || gesture || (!sel.nodes.length && !sel.edges.length) || !vp.w) {
    return <div ref={setEl} hidden />;
  }

  const screen: Rect = {
    x: box.x * view.zoom + view.x,
    y: box.y * view.zoom + view.y,
    w: box.w * view.zoom,
    h: box.h * view.zoom,
  };
  // A contextual bar for something the user cannot see is not context, it is
  // clutter parked over whatever chrome happens to be at that corner — it
  // landed on the navigator when a selected shape was off screen. If none of
  // the selection is in view, the bar stands down until it is.
  const onScreen = screen.x < vp.w && screen.y < vp.h
    && screen.x + screen.w > 0 && screen.y + screen.h > 0;
  if (!onScreen) return <div ref={setEl} hidden />;

  const at: ToolbarPlacement = placeToolbar(screen, size, vp);
  const locked = nodes.length > 0 && nodes.every((n) => TF.isNodeLocked(n, doc.layers));

  const act = (fn: () => void) => (): void => { setMenu(null); fn(); };
  const st = useEditor.getState();

  const edgesOnly = nodes.length === 0 && sel.edges.length > 0;
  const setEdgeProp = (label: string, patch: { stroke?: string; routing?: 'orthogonal' | 'straight' | 'curved' | 'elbow'; strokeStyle?: 'solid' | 'dashed'; end?: 'arrow' | 'none' }) => {
    st.mutate(label, (d) => {
      for (const eid of sel.edges) {
        const ed = d.edges[eid];
        if (!ed) continue;
        if (patch.routing) ed.routing = patch.routing;
        if (patch.stroke !== undefined) ed.style = { ...(ed.style ?? {}), stroke: patch.stroke };
        if (patch.strokeStyle !== undefined) ed.style = { ...(ed.style ?? {}), strokeStyle: patch.strokeStyle };
        if (patch.end !== undefined) ed.style = { ...(ed.style ?? {}), end: patch.end };
      }
    });
  };

  return (
    <div ref={setEl}>
      <div
        ref={setBar}
        className="dg-float-bar"
        data-overlaps={at.overlaps ? 'true' : 'false'}
        data-side={at.side}
        data-testid="float-toolbar"
        style={{ left: at.x, top: at.y, visibility: moving ? 'hidden' : undefined }}
        // the bar is not part of the drawing: a press on it must not reach the
        // canvas and start a marquee or clear the selection it is acting on
        onPointerDown={(e) => e.stopPropagation()}
      >
        {nodes.length >= 2 && (
          <>
            <button type="button" className="dg-float-btn go" title="Tidy Up — lay out the selection"
                    onClick={act(tidySelection)} data-testid="float-tidy">
              <Icon name="distV" size={14} /><span style={{ marginLeft: 5 }}>Tidy</span>
            </button>
            <span className="dg-float-sep" />
          </>
        )}

        {!edgesOnly ? (
          <MenuButton
            open={menu === 'colour'} onToggle={() => setMenu(menu === 'colour' ? null : 'colour')}
            title="Fill colour" testid="float-colour" label={<Icon name="brand" size={14} />}
          >
            <div className="dg-float-head">Fill</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, padding: '2px 5px 6px', maxWidth: 168 }}>
              {doc.theme.palette.map((c) => (
                <button key={c} type="button" className="dg-float-swatch" title={c}
                        style={{ background: c }}
                        onClick={act(() => setSelectionFill(c))} />
              ))}
              <button type="button" className="dg-float-swatch" title="White"
                      style={{ background: '#FFFFFF' }}
                      onClick={act(() => setSelectionFill('#FFFFFF'))} />
            </div>
          </MenuButton>
        ) : (
          <>
            <MenuButton
              open={menu === 'colour'} onToggle={() => setMenu(menu === 'colour' ? null : 'colour')}
              title="Connector colour" testid="float-edge-colour" label={<Icon name="brand" size={14} />}
            >
              <div className="dg-float-head">Stroke</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, padding: '2px 5px 6px', maxWidth: 168 }}>
                {doc.theme.palette.map((c) => (
                  <button key={c} type="button" className="dg-float-swatch" title={c}
                          style={{ background: c }}
                          onClick={act(() => setEdgeProp('Connector colour', { stroke: c }))} />
                ))}
              </div>
            </MenuButton>
            <MenuButton
              open={menu === 'shape'} onToggle={() => setMenu(menu === 'shape' ? null : 'shape')}
              title="Connector routing" testid="float-edge-routing" label={<Icon name="connect" size={14} />}
            >
              <div className="dg-float-head">Routing</div>
              {(['orthogonal', 'elbow', 'curved', 'straight'] as const).map((r) => (
                <button key={r} type="button" onClick={act(() => setEdgeProp('Connector routing', { routing: r }))}>
                  <span style={{ textTransform: 'capitalize' }}>{r}</span>
                </button>
              ))}
              <div className="dg-float-head">Line</div>
              <button type="button" onClick={act(() => setEdgeProp('Solid line', { strokeStyle: 'solid' }))}>Solid</button>
              <button type="button" onClick={act(() => setEdgeProp('Dashed line', { strokeStyle: 'dashed' }))}>Dashed</button>
              <div className="dg-float-head">Arrowhead</div>
              <button type="button" onClick={act(() => setEdgeProp('Arrowhead', { end: 'arrow' }))}>Arrow</button>
              <button type="button" onClick={act(() => setEdgeProp('No arrowhead', { end: 'none' }))}>None</button>
            </MenuButton>
          </>
        )}

        <button type="button" className="dg-float-btn" title="Style — open the inspector"
                onClick={act(() => { if (!useUI.getState().inspectorOpen) useUI.getState().toggleInspector(); })}>
          <Icon name="stencil" size={14} />
        </button>

        {single && (
          <MenuButton
            open={menu === 'shape'} onToggle={() => setMenu(menu === 'shape' ? null : 'shape')}
            title="Change shape — connectors, label and style are kept"
            testid="float-swap" label={<Icon name="shape" size={14} />}
          >
            <div className="dg-float-head">Change shape</div>
            {SWAP_KINDS.map((k) => (
              <button key={k} type="button" data-swap={k}
                      onClick={act(() => swapSelectedKind(k))}>
                <ShapeThumb kind={k} w={26} h={18} />
                <span>{SHAPES[k].label}</span>
              </button>
            ))}
          </MenuButton>
        )}

        {multi && (
          <MenuButton
            open={menu === 'align'} onToggle={() => setMenu(menu === 'align' ? null : 'align')}
            title="Align and distribute" testid="float-align" label={<Icon name="alignLeft" size={14} />}
          >
            <div className="dg-float-head">Align</div>
            <button type="button" onClick={act(() => alignNodes(sel.nodes, 'left'))}><Icon name="alignLeft" size={14} />Left</button>
            <button type="button" onClick={act(() => alignNodes(sel.nodes, 'centreH'))}><Icon name="alignCenterH" size={14} />Centre</button>
            <button type="button" onClick={act(() => alignNodes(sel.nodes, 'right'))}><Icon name="alignRight" size={14} />Right</button>
            <button type="button" onClick={act(() => alignNodes(sel.nodes, 'top'))}><Icon name="alignTop" size={14} />Top</button>
            <button type="button" onClick={act(() => alignNodes(sel.nodes, 'middleV'))}><Icon name="alignMiddleV" size={14} />Middle</button>
            <button type="button" onClick={act(() => alignNodes(sel.nodes, 'bottom'))}><Icon name="alignBottom" size={14} />Bottom</button>
            <div className="dg-float-head">Distribute</div>
            <button type="button" onClick={act(() => distributeNodes(sel.nodes, 'h'))}><Icon name="distH" size={14} />Horizontally</button>
            <button type="button" onClick={act(() => distributeNodes(sel.nodes, 'v'))}><Icon name="distV" size={14} />Vertically</button>
          </MenuButton>
        )}

        {between && (
          <button type="button" className="dg-float-btn" data-testid="float-insert"
                  title="Insert a shape between these two"
                  onClick={act(() => insertBetweenNodes(between.a, between.b))}>
            <Icon name="plus" size={14} />
          </button>
        )}

        {nodes.length > 0 && (
          <MenuButton
            open={menu === 'select'} onToggle={() => setMenu(menu === 'select' ? null : 'select')}
            title="Select more" testid="float-select" label={<Icon name="select" size={13} />}
          >
            <div className="dg-float-head">Select</div>
            <button type="button" data-testid="float-connected" onClick={act(() => selectConnected())}>
              <Icon name="connect" size={14} />Connected shapes
            </button>
            <button type="button" data-testid="float-similar" onClick={act(() => selectSimilar('both'))}>
              <Icon name="copy" size={14} />Similar (kind and style)
            </button>
            <button type="button" onClick={act(() => selectSimilar('kind'))}>
              <Icon name="shape" size={14} />Same shape kind
            </button>
            <button type="button" onClick={act(() => selectSimilar('style'))}>
              <Icon name="brand" size={14} />Same style
            </button>
          </MenuButton>
        )}

        <span className="dg-float-sep" />

        {!edgesOnly && (
          <button type="button" className="dg-float-btn" title="Duplicate" disabled={locked}
                  onClick={act(() => st.duplicateSelection())}>
            <Icon name="copy" size={14} />
          </button>
        )}
        <button type="button" className="dg-float-btn danger" title="Delete" disabled={locked}
                data-testid="float-delete"
                onClick={act(() => { void deleteSelectionWithChoice(); })}>
          <Icon name="trash" size={14} />
        </button>
      </div>
    </div>
  );
}

function MenuButton({
  open, onToggle, title, label, testid, children,
}: {
  open: boolean; onToggle: () => void; title: string; testid: string;
  label: JSX.Element; children: ReactNode;
}): JSX.Element {
  return (
    <span style={{ position: 'relative' }}>
      <button type="button" className="dg-float-btn" title={title} data-testid={testid}
              aria-expanded={open} onClick={onToggle}>
        {label}<Icon name="chevronDown" size={10} />
      </button>
      {open && <div className="dg-float-menu">{children}</div>}
    </span>
  );
}
