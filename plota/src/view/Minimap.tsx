/**
 * Bottom-right navigator.
 *
 * Started as a minimap that could only pan, which meant it answered "where am
 * I" and nothing else. It now carries the whole navigation surface: zoom (the
 * buttons, the wheel, and the keyboard), fit to the content or to the paper,
 * three sizes, the selection painted where it actually is, a pointer to it
 * when it is off screen, click-to-select, and — the one thing no other view
 * shows — the shapes that have wandered off the page and will therefore be
 * dropped from every export.
 *
 * Redraws are rAF-throttled and sub-2px geometry is skipped, so a large
 * document stays cheap. Every decision it makes lives in `navigator.ts`,
 * unit-tested without a DOM.
 */
import { memo, useRef, useState } from 'react';
import type { JSX, PointerEvent as RPointerEvent } from 'react';
import type { DEdge, DNode, Doc, ID, Vec } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { useDevice } from '../ui/responsive';
import { Icon } from '../ui/icons';
import {
  boxToMini, centreView, contentBounds, fitToPanel, miniToWorld, nodesBounds, viewportBox,
} from './geometry';
import type { Box, MiniFit } from './geometry';
import { useCanvasWrap, useEditorFrame, useElementSize, useSettledView } from './useCanvasRect';
import {
  boxCentre, mapSize, nextMapSize, offPageIds, offscreenHint, pickAt,
  viewCentredOn, zoomStep, zoomToFit,
} from './navigator';
import type { MapFrame, MapSizeId } from './navigator';
/** anything thinner than this in panel space is not worth a DOM node */
const MIN_PX = 2;

const nodeFill = (n: DNode, theme: { node: Record<string, { fill?: string }> }): string => {
  const key = n.styleKey ?? n.kind;
  const fill = n.style?.fill ?? theme.node[key]?.fill ?? theme.node.process?.fill ?? '#94A3B8';
  return fill === 'none' ? 'rgba(148,163,184,.35)' : fill;
};

const endPoint = (end: DEdge['from'], nodes: Record<string, DNode>): Vec | null => {
  if (end.node) {
    const n = nodes[end.node];
    return n ? { x: n.x + n.w / 2, y: n.y + n.h / 2 } : null;
  }
  return end.point ?? null;
};

export default function Minimap(): JSX.Element | null {
  // On a tablet the overview would sit on the fitted drawing, so it starts
  // collapsed there and opening it is per visit (the saved desktop pref is kept).
  const tablet = useDevice((d) => d.ff === 'tablet');
  const [tabletOpen, setTabletOpen] = useState(false);
  const prefOpen = useUI((s) => s.minimapOpen);
  const togglePref = useUI((s) => s.toggleMinimap);
  const open = tablet ? tabletOpen : prefOpen;
  const toggle = tablet ? () => setTabletOpen((v) => !v) : togglePref;
  const presenting = useUI((s) => s.presenting);
  const st = useEditorFrame();
  // the viewport box and the percentage follow the view once it settles —
  // see `useSettledView`
  const settled = useSettledView();
  const wrap = useCanvasWrap();
  const canvas = useElementSize(wrap);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ fit: MiniFit; grab: Vec } | null>(null);
  const [sizeId, setSizeId] = useState<MapSizeId>('md');
  const [frame, setFrame] = useState<MapFrame>('content');
  const size = mapSize(sizeId);

  if (presenting) return null;

  const doc = st.doc;
  const page: Box = { x: 0, y: 0, w: doc.width, h: doc.height };
  // "content" frames everything drawn — including anything off the paper, which
  // is the only way the map can show it at all. "page" frames the paper, which
  // is what the export will contain.
  const framed = frame === 'page' ? page : contentBounds(doc);
  const fit = fitToPanel(framed, size.w, size.h, 7);
  const cw = canvas.w || size.w;
  const ch = canvas.h || size.h;
  const vp = viewportBox(settled, cw, ch);
  const vpMini = boxToMini(vp, fit);
  const pageMini = boxToMini(page, fit);

  const selNodes = st.sel.nodes.map((id) => doc.nodes[id]).filter(Boolean);
  const selBox: Box | null = selNodes.length ? nodesBounds(selNodes) : null;
  const hint = offscreenHint(selBox, vp);
  const offPage = offPageIds(doc);

  /** Panel-space coordinates of any mouse-ish event over the map. */
  const local = (e: { clientX: number; clientY: number }): Vec => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const panTo = (world: Vec) => {
    const ed = useEditor.getState();
    ed.setView(centreView(world, ed.view, cw, ch));
  };

  /** Zoom about the centre of what is on screen, the way the toolbar does. */
  const zoomBy = (dir: 1 | -1) => {
    const ed = useEditor.getState();
    ed.zoomTo(zoomStep(ed.view.zoom, dir), { x: cw / 2, y: ch / 2 });
  };

  const fitTo = (box: Box) => {
    const ed = useEditor.getState();
    const z = zoomToFit(box, cw, ch);
    ed.setView({ ...viewCentredOn(boxCentre(box), z, cw, ch), zoom: z });
  };

  const onDown = (e: RPointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const p = local(e);
    // A modified click selects the shape under it rather than panning: the map
    // shows the drawing, so it should be able to reach the drawing. Plain
    // click stays pan, because that is the gesture a map is expected to have.
    if (e.altKey || e.shiftKey) {
      const id = pickAt(doc, p, fit);
      if (id) {
        useEditor.getState().select({ nodes: [id], edges: [] });
        const n = doc.nodes[id];
        panTo({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
        return;
      }
    }
    const inside = p.x >= vpMini.x && p.x <= vpMini.x + vpMini.w
      && p.y >= vpMini.y && p.y <= vpMini.y + vpMini.h;
    const world = miniToWorld(p, fit);
    if (!inside) panTo(world);
    const centre = inside ? { x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 } : world;
    drag.current = { fit, grab: { x: world.x - centre.x, y: world.y - centre.y } };
  };

  const onMove = (e: RPointerEvent<SVGSVGElement>) => {
    if (!drag.current) return;
    const world = miniToWorld(local(e), drag.current.fit);
    panTo({ x: world.x - drag.current.grab.x, y: world.y - drag.current.grab.y });
  };

  const onUp = (e: RPointerEvent<SVGSVGElement>) => {
    drag.current = null;
    if ((e.currentTarget as Element).hasPointerCapture?.(e.pointerId)) {
      (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    }
  };

  const nudge = (dx: number, dy: number) => {
    const ed = useEditor.getState();
    ed.setView({ x: ed.view.x - dx, y: ed.view.y - dy });
  };

  if (!open) {
    return (
      <div className="mm collapsed">
        <button type="button" className="mm-toggle" title="Show navigator" onClick={toggle}>
          <Icon name="grid" size={13} />
          <span>Map</span>
        </button>
      </div>
    );
  }

  const pct = Math.round(settled.zoom * 100);

  return (
    <div className="mm" aria-label="Diagram navigator" data-map-size={sizeId}>
      <div className="mm-head">
        <span className="mm-t">Overview</span>
        <button
          type="button"
          className={'mm-b' + (frame === 'page' ? ' on' : '')}
          title={frame === 'page' ? 'Framing the page — click to frame everything' : 'Framing everything — click to frame the page'}
          data-map-frame={frame}
          onClick={() => setFrame((f) => (f === 'page' ? 'content' : 'page'))}
        >
          <Icon name="fit" size={11} />
        </button>
        <button
          type="button"
          className="mm-b"
          title={`Map size (${size.label}) — click to cycle`}
          data-map-size-btn
          onClick={() => setSizeId(nextMapSize)}
        >
          {size.label}
        </button>
        <button type="button" className="mm-x" title="Collapse navigator (M)" onClick={toggle}>
          <Icon name="chevronDown" size={12} />
        </button>
      </div>
      <svg
        ref={svgRef}
        className="mm-svg"
        width={size.w}
        height={size.h}
        role="application"
        aria-label={
          'Navigator — click or drag to pan, Alt-click a shape to select it, wheel to zoom. '
          + 'Arrow keys pan, plus and minus zoom, 0 resets, F fits.'
        }
        tabIndex={0}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onWheel={(e) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1 : -1); }}
        onDoubleClick={(e) => {
          const id = pickAt(doc, local(e), fit);
          if (id) useEditor.getState().select({ nodes: [id], edges: [] });
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 160 : 40;
          if (e.key === 'ArrowLeft') { e.preventDefault(); nudge(-step, 0); }
          else if (e.key === 'ArrowRight') { e.preventDefault(); nudge(step, 0); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); nudge(0, -step); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); nudge(0, step); }
          else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1); }
          else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(-1); }
          else if (e.key === '0') { e.preventDefault(); useEditor.getState().zoomTo(1, { x: cw / 2, y: ch / 2 }); }
          else if (e.key.toLowerCase() === 'f') { e.preventDefault(); fitTo(contentBounds(doc)); }
        }}
      >
        <rect x={pageMini.x} y={pageMini.y}
              width={Math.max(1, pageMini.w)} height={Math.max(1, pageMini.h)}
              className="mm-page" />
        <MiniDrawing doc={doc} fit={fit} offPage={offPage} />
        {selBox ? (() => {
          const r = boxToMini(selBox, fit);
          return (
            <rect className="mm-sel" x={r.x} y={r.y}
                  width={Math.max(3, r.w)} height={Math.max(3, r.h)} data-map-sel />
          );
        })() : null}
        <rect className="mm-vp" x={vpMini.x} y={vpMini.y}
              width={Math.max(6, vpMini.w)} height={Math.max(6, vpMini.h)} />
        {hint ? (() => {
          // an arrow on the edge of the viewport rectangle, pointing at a
          // selection that is somewhere else entirely
          const c = { x: vpMini.x + vpMini.w / 2, y: vpMini.y + vpMini.h / 2 };
          const rx = Math.max(6, vpMini.w / 2) + 6;
          const ry = Math.max(6, vpMini.h / 2) + 6;
          const tip = { x: c.x + hint.dx * rx, y: c.y + hint.dy * ry };
          const back = { x: tip.x - hint.dx * 7, y: tip.y - hint.dy * 7 };
          const nx = -hint.dy * 4;
          const ny = hint.dx * 4;
          return (
            <polygon
              className="mm-hint"
              data-map-hint
              points={`${tip.x},${tip.y} ${back.x + nx},${back.y + ny} ${back.x - nx},${back.y - ny}`}
            />
          );
        })() : null}
      </svg>
      <div className="mm-foot">
        <button type="button" className="mm-b" title="Zoom out" data-map-zoom="out"
                onClick={() => zoomBy(-1)}>
          <Icon name="zoomOut" size={11} />
        </button>
        <span className="mm-pct" data-map-zoom-pct>{pct}%</span>
        <button type="button" className="mm-b" title="Zoom in" data-map-zoom="in"
                onClick={() => zoomBy(1)}>
          <Icon name="zoomIn" size={11} />
        </button>
        <span className="mm-sep" />
        <button type="button" className="mm-b" title="Zoom to 100%" data-map-zoom="reset"
                onClick={() => useEditor.getState().zoomTo(1, { x: cw / 2, y: ch / 2 })}>
          1:1
        </button>
        <button type="button" className="mm-b" title="Fit the whole diagram" data-map-fit="content"
                onClick={() => fitTo(contentBounds(doc))}>
          Fit
        </button>
        <button type="button" className="mm-b" title="Fit the selection"
                data-map-fit="selection" disabled={!selBox}
                onClick={() => { if (selBox) fitTo(selBox); }}>
          Sel
        </button>
        {offPage.size ? (
          <button
            type="button"
            className="mm-b warn"
            data-map-offpage={offPage.size}
            title={`${offPage.size} shape${offPage.size === 1 ? '' : 's'} sit off the page and will be cut from exports — click to select them`}
            onClick={() => useEditor.getState().select({ nodes: [...offPage], edges: [] })}
          >
            <Icon name="warn" size={11} />
            {offPage.size}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The shapes and connectors, which only a document change (or a new map
 * size) can move. Memoised apart from the viewport rectangle so a zoom or a
 * pan redraws one rect, not the whole chart — the minimap was most of the
 * React work of a wheel zoom on a large document.
 */
const MiniDrawing = memo(function MiniDrawing({ doc, fit, offPage }: {
  doc: Doc; fit: MiniFit; offPage: Set<ID>;
}): JSX.Element {
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
  const edges = Object.values(doc.edges).filter((e) => !e.hidden);
  return (
    <>
      <g className="mm-edges">
        {edges.map((e) => {
          const a = endPoint(e.from, doc.nodes);
          const b = endPoint(e.to, doc.nodes);
          if (!a || !b) return null;
          const pa = boxToMini({ x: a.x, y: a.y, w: 0, h: 0 }, fit);
          const pb = boxToMini({ x: b.x, y: b.y, w: 0, h: 0 }, fit);
          if (Math.abs(pa.x - pb.x) < MIN_PX && Math.abs(pa.y - pb.y) < MIN_PX) return null;
          return <line key={e.id} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y} />;
        })}
      </g>
      <g className="mm-nodes">
        {nodes.map((n) => {
          const r = boxToMini({ x: n.x, y: n.y, w: n.w, h: n.h }, fit);
          if (r.w < MIN_PX && r.h < MIN_PX) return null;
          const off = offPage.has(n.id);
          return (
            <rect key={n.id} x={r.x} y={r.y}
                  width={Math.max(MIN_PX, r.w)} height={Math.max(MIN_PX, r.h)}
                  className={off ? 'off-page' : undefined}
                  data-off-page={off ? '1' : undefined}
                  fill={off ? 'rgba(229,163,61,.85)' : nodeFill(n, doc.theme)} />
          );
        })}
      </g>
    </>
  );
  // `offPage` is derived from `doc`, so the document's identity covers it
}, (a, b) => a.doc === b.doc && a.fit.scale === b.fit.scale && a.fit.ox === b.fit.ox && a.fit.oy === b.fit.oy);
