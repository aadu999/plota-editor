import React from 'react';
import type { DEdge, DNode, Theme, EdgeStyle, EdgeFlow, Vec } from '../engine/types';
import { routeEdge, segmentsOf, type RouteResult } from '../engine/routing';
import { edgePathD } from '../routing/render';
import type { LabelSpot } from '../routing/labels';
import { isStencilHead, stencilMarkerBody } from '../stencils/arrowheads';
import {
  EDGE_LABEL_BASELINE, EDGE_LABEL_LH, EDGE_SEQ_BASELINE, EDGE_SEQ_FONT, edgeLabelChip,
  edgeSeqBadge, edgeSeqLabel, edgeChipPaint, edgeLabelWeight, edgeDashArray,
} from '../style/edgeLabelGeometry';
import { flowHue, flowSeqAnim, flowStepMarks, isBidirectionalEdge, isReturnEdge, resolveEdgeFlow, stepMarkWidth, type FlowSeqPart, type FlowStepMark } from '../style/edgeFlow';
import { handleSpots, pickEdgeHandle, type LabelRect } from './edgeHandleHit';
import { autoLabelPos, resolveEdgeStyle } from './connectorGeometry';

export { resolveEdgeStyle };

/** Stable marker id per (head, colour) pair so exports and canvas agree. */
export const markerId = (head: string, color: string) =>
  'mk_' + head + '_' + color.replace(/[^a-z0-9]/gi, '');

/** The size and weight the exporter's stylesheet gives a connector label. */
const labelFont = (s: EdgeStyle): { fs: number; weight: number } => {
  const fs = s.fontSize ?? 11.5;
  return { fs, weight: edgeLabelWeight(s) };
};

export function collectMarkers(edges: DEdge[], theme: Theme) {
  const out = new Map<string, { head: string; color: string }>();
  for (const e of edges) {
    const s = resolveEdgeStyle(e, theme);
    const c = s.stroke ?? '#456079';
    for (const h of [s.start, s.end]) {
      if (!h || h === 'none') continue;
      out.set(markerId(h, c), { head: h, color: c });
    }
  }
  return [...out.entries()];
}

/**
 * Arrow-head glyphs. `tip` is the x of the glyph's point in the 0..10 viewBox
 * and is used as `refX`, so the tip lands exactly on the path's end — which,
 * now that the path ends on the shape's outline rather than its bounding box,
 * is exactly where the shape is. Kept identical to `io/exportSvg.ts`.
 */
const ARROW_GLYPHS: Record<string, { d: string; tip: number; size: number; outline?: number }> = {
  arrow:    { d: 'M0,1.2 L9.8,5 L0,8.8 z', tip: 9.8, size: 8 },
  triangle: { d: 'M0.4,0.9 L9.8,5 L0.4,9.1 z', tip: 9.8, size: 8 },
  open:     { d: 'M0.6,1.4 L9.2,5 L0.6,8.6', tip: 9.2, size: 8, outline: 1.5 },
  diamond:  { d: 'M0.2,5 L5,1.6 L9.8,5 L5,8.4 z', tip: 9.8, size: 9 },
  circle:   { d: 'M2,5 a3.4,3.4 0 1 0 6.8,0 a3.4,3.4 0 1 0 -6.8,0', tip: 8.8, size: 7 },
  bar:      { d: 'M8.6,1 L8.6,9', tip: 8.6, size: 7, outline: 2 },
};

export function MarkerDefs({ markers }: { markers: [string, { head: string; color: string }][] }) {
  return (
    <>
      {markers.map(([id, { head, color }]) => {
        // UML / ERD heads share one definition with the exporter so the canvas
        // and every export agree on the glyph.
        if (isStencilHead(head as never)) {
          const body = stencilMarkerBody(head as never, color);
          return (
            <marker key={id} id={id} viewBox="0 0 10 10" refX={body.refX} refY={5}
                    markerWidth={body.size} markerHeight={body.size}
                    orient="auto-start-reverse"
                    dangerouslySetInnerHTML={{ __html: body.inner }} />
          );
        }
        // Geometry, size and refX are shared verbatim with `io/exportSvg.ts`
        // so the canvas and every export draw the same head, and refX is the
        // glyph's own tip: the connector already ends exactly on the shape's
        // outline, so putting the tip there is what makes the arrow touch the
        // shape instead of overlapping it or stopping short.
        const g = ARROW_GLYPHS[head] ?? ARROW_GLYPHS.arrow;
        return (
          <marker key={id} id={id} viewBox="0 0 10 10" refX={g.tip} refY={5}
                  markerWidth={g.size} markerHeight={g.size} orient="auto-start-reverse">
            <path d={g.d}
                  fill={g.outline ? 'none' : color}
                  stroke={g.outline ? color : 'none'}
                  strokeWidth={g.outline ?? 0} />
          </marker>
        );
      })}
    </>
  );
}

interface Props {
  edge: DEdge;
  /** routing inputs — only read when `routed` / `spot` are not supplied */
  nodes?: Record<string, DNode>;
  obstacles?: DNode[];
  avoid?: boolean;
  /**
   * This connector's route and label spot, already computed for the whole
   * document by `connectorGeometry`. Supplying them is what lets the canvas
   * memoise a connector on its own geometry: without them every render
   * re-asked the router and the label planner.
   */
  routed?: RouteResult;
  spot?: LabelSpot;
  theme: Theme;
  selected: boolean;
  hovered: boolean;
  onPointerDown?: (e: React.PointerEvent, id: string) => void;
  onDoubleClick?: (e: React.MouseEvent, id: string) => void;
  onContextMenu?: (e: React.MouseEvent, id: string) => void;
  onPointerEnter?: (id: string) => void;
  onPointerLeave?: (id: string) => void;
  onWaypointDown?: (e: React.PointerEvent, edgeId: string, index: number) => void;
  onSegmentDown?: (e: React.PointerEvent, edgeId: string, index: number, axis: 'h' | 'v') => void;
  onEndpointDown?: (e: React.PointerEvent, edgeId: string, end: 'from' | 'to') => void;
  onLabelDown?: (e: React.PointerEvent, edgeId: string) => void;
  /** client → document coordinates, so the label chip can hand a pointer that
      lands on a handle underneath it to that handle (see `edgeHandleHit.ts`) */
  toDoc?: (e: { clientX: number; clientY: number }) => Vec;
  /** the document's whole edge set, so routing can distribute ports and
      separate lanes across every connector at once */
  allEdges?: DEdge[];
  /** current canvas zoom, so handles keep a constant size on screen */
  zoom?: number;
  /** other routed polylines, for crossing hops */
  crossings?: Vec[][];
  jumps?: boolean;
  /** Document-level flow animation mode (`Doc.flow`), overridden by `edge.style.flow`. */
  docFlow?: Exclude<EdgeFlow, 'off'>;
  /** comet colours (`Doc.flowPalette`) */
  flowPalette?: 'spectrum' | 'edge';
  /** True when the 250-edge animation budget is exceeded for this edge. */
  flowCapped?: boolean;
  /** This connector's step in the document's step plan when `flowMode === 'sequential'`. */
  flowTiming?: { stage: number; plan: { maxStage: number; cycleSec: number } };
  /** The presenter steps the flow by hand: this connector's step is told, being told, or still to come. */
  flowStep?: { state: 'done' | 'now' | 'later'; stage: number };
  /**
   * Which half of the connector to paint.
   *
   * A connector's LINE belongs under the shapes (or over them, when `edge.z`
   * lifts it); its LABEL does not, because type painted beneath a filled
   * container is simply gone — nineteen labels in the bundled gallery were
   * hidden that way. `Canvas.tsx` paints every line in its z-group and then
   * every label in one layer above the shapes, and `io/exportSvg.ts` orders
   * the same four groups identically.
   */
  part: 'line' | 'label';
  /**
   * The colour around a label chip (`colour/transparency.groundUnder` over the
   * document): the chip is painted in it, as the exporter paints it, so a
   * label inside a tinted frame does not sit on a page-coloured patch.
   */
  groundAt?: (r: { x: number; y: number; w: number; h: number }) => string;
}

/**
 * Edge handles live in their own overlay ABOVE the nodes. Edges paint under
 * nodes, so handles rendered inside the edge group were being swallowed by the
 * node hit rectangles — endpoints in particular, since they sit exactly on a
 * node border.
 */

export const EdgeHandles = React.memo(function EdgeHandles({
  edge, nodes = {}, obstacles, avoid, theme, allEdges, zoom = 1, toDoc, routed, spot,
  onWaypointDown, onSegmentDown, onEndpointDown, onLabelDown, onContextMenu,
}: Pick<Props, 'edge' | 'nodes' | 'obstacles' | 'avoid' | 'theme' | 'allEdges' | 'zoom' | 'toDoc' |
    'routed' | 'spot' |
    'onContextMenu' | 'onWaypointDown' | 'onSegmentDown' | 'onEndpointDown' | 'onLabelDown'>) {
  if (edge.hidden) return null;
  // Handles are drawn in document space but must stay a constant size on
  // SCREEN. A figure page is ~1050x3500, so zoom-to-fit lands near 0.23 —
  // at which a fixed 12-unit grab radius is under 3 real pixels and the
  // endpoint is, for all practical purposes, not there.
  const k = 1 / Math.max(0.05, zoom);
  const { points } = routed ?? routeEdge(edge, nodes, { obstacles, avoid, edges: allEdges });
  const s = resolveEdgeStyle(edge, theme);
  const lt = spot ?? autoLabelPos(edge, nodes, theme, allEdges,
    (x) => routeEdge(x, nodes, { obstacles, avoid, edges: allEdges }).points);
  // The grab footprint has to be the chip the user can actually see, which is
  // the exporter's chip — a char-count estimate of it missed by up to 20px on
  // a long label and sat 10px below a short one.
  const chip = edge.label ? edgeLabelChip(points, lt.t, edge.label, labelFont(s).fs, labelFont(s).weight, lt).rect : null;

  const segs = segmentsOf(points);
  const waypoints = edge.waypoints ?? [];
  const labelRect: LabelRect | null = chip
    ? { x: chip.x - 4 * k, y: chip.y - 2 * k, w: chip.w + 8 * k, h: chip.h + 5 * k }
    : null;
  const spots = handleSpots(points, segs, waypoints, k);

  /**
   * The chip is ~200 units wide and centred on the same point as the middle
   * segment's pill, so painting one over the other is unavoidable — the fix is
   * to route by geometry rather than by z-order. The chip takes the pointer
   * (it is on top) and immediately hands it to whichever precise handle owns
   * the spot, if any; everywhere else on the chip the label keeps the drag.
   */
  const delegateFromLabel = (e: React.PointerEvent): void => {
    e.stopPropagation();
    const p = toDoc?.(e);
    const pick = p ? pickEdgeHandle(spots, p, labelRect) : null;
    if (pick && pick.kind === 'segment') { onSegmentDown?.(e, edge.id, pick.index, pick.axis ?? 'h'); return; }
    if (pick && pick.kind === 'waypoint') { onWaypointDown?.(e, edge.id, pick.index); return; }
    if (pick && pick.kind === 'endpoint') { onEndpointDown?.(e, edge.id, pick.end ?? 'from'); return; }
    onLabelDown?.(e, edge.id);
  };

  /** Show the cursor of whatever the chip would actually hand the drag to. */
  const cursorFromLabel = (e: React.PointerEvent): void => {
    const g = e.currentTarget as SVGGElement;
    const p = toDoc?.(e);
    const pick = p ? pickEdgeHandle(spots, p, labelRect) : null;
    g.style.cursor =
      !pick || pick.kind === 'label' ? 'move'
        : pick.kind === 'segment' ? (pick.axis === 'h' ? 'ns-resize' : 'ew-resize')
        : pick.kind === 'waypoint' ? 'grab' : 'crosshair';
  };

  return (
    // the overlay sits above the nodes, so it must forward the context menu
    // itself — otherwise a right-click on a handle falls through to the canvas
    <g data-edge-handles={edge.id}
       onContextMenu={(e) => onContextMenu?.(e, edge.id)}>
      {/* segment handles — perpendicular drag only */}
      {segs.filter((sg) => sg.movable).map((sg) => (
        <g key={'s' + sg.index}
           style={{ cursor: sg.axis === 'h' ? 'ns-resize' : 'ew-resize' }}
           onPointerDown={(e) => { e.stopPropagation(); onSegmentDown?.(e, edge.id, sg.index, sg.axis); }}>
          <line x1={sg.a.x} y1={sg.a.y} x2={sg.b.x} y2={sg.b.y}
                stroke="transparent" strokeWidth={12 * k} />
          {sg.axis === 'h' ? (
            <rect x={sg.mid.x - 9 * k} y={sg.mid.y - 3.5 * k} width={18 * k} height={7 * k} rx={3.5 * k}
                  fill="#fff" stroke="#2C7BE5" strokeWidth={1.6 * k} />
          ) : (
            <rect x={sg.mid.x - 3.5 * k} y={sg.mid.y - 9 * k} width={7 * k} height={18 * k} rx={3.5 * k}
                  fill="#fff" stroke="#2C7BE5" strokeWidth={1.6 * k} />
          )}
        </g>
      ))}

      {/* existing waypoints stay draggable */}
      {waypoints.map((w, i) => (
        <circle key={'w' + i} cx={w.x} cy={w.y} r={5 * k}
                fill="#fff" stroke="#2C7BE5" strokeWidth={2 * k}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => { e.stopPropagation(); onWaypointDown?.(e, edge.id, i); }} />
      ))}

      {/* endpoints — drag to re-attach */}
      {([['from', points[0]], ['to', points[points.length - 1]]] as const).map(([end, p]) => (
        <g key={end} style={{ cursor: 'crosshair' }}
           onPointerDown={(e) => { e.stopPropagation(); onEndpointDown?.(e, edge.id, end); }}>
          <circle cx={p.x} cy={p.y} r={12 * k} fill="transparent" />
          <circle cx={p.x} cy={p.y} r={5.5 * k}
                  fill={edge[end].node ? '#2C7BE5' : '#fff'}
                  stroke="#2C7BE5" strokeWidth={2 * k} />
        </g>
      ))}

      {/* The label chip is painted last so it stays visible over a segment's
          hit line, but it no longer *owns* everything it covers: the pointer
          is resolved geometrically in `delegateFromLabel`. */}
      {edge.label && labelRect && (
        <g data-edge-label-handle={edge.id} style={{ cursor: 'move' }}
           onPointerDown={delegateFromLabel}
           onPointerMove={cursorFromLabel}>
          <rect x={labelRect.x} y={labelRect.y} width={labelRect.w} height={labelRect.h} rx={4 * k}
                fill="transparent" stroke="#2C7BE5" strokeWidth={1 * k}
                strokeDasharray={`${3 * k} ${2 * k}`} opacity={0.85} />
        </g>
      )}
    </g>
  );
});

export const EdgeView = React.memo(function EdgeView({
  edge, nodes = {}, obstacles, avoid, theme, selected, hovered, allEdges, routed: given, spot,
  onPointerDown, onDoubleClick, onContextMenu, onPointerEnter, onPointerLeave,
  crossings, jumps, part, groundAt, docFlow, flowPalette, flowCapped, flowTiming, flowStep,
}: Props) {
  if (edge.hidden) return null;
  // an unlabelled connector has no label half at all, and skipping it here is
  // what keeps the second pass from re-routing every edge in the document
  if (part === 'label' && !edge.label) return null;
  const s = resolveEdgeStyle(edge, theme);
  const routed = given ?? routeEdge(edge, nodes, { obstacles, avoid, edges: allEdges });
  const points = routed.points;
  const color = s.stroke ?? '#456079';

  if (part === 'label') {
    const lt = spot ?? autoLabelPos(edge, nodes, theme, allEdges,
      (x) => routeEdge(x, nodes, { obstacles, avoid, edges: allEdges }).points);
    const seq = edgeSeqLabel(edge.meta);
    const { fs, weight } = labelFont(s);
    // The chip is the exporter's chip, wrapping and all: drawing an approximation
    // of it here put every connector label 10px below where the SVG file has it.
    const chip = edge.label ? edgeLabelChip(points, lt.t, edge.label, fs, weight, lt) : null;
    const badge = edge.label && seq !== null
      ? edgeSeqBadge(points, lt.t, edge.label, fs, weight, lt)
      : { cx: 0, cy: 0, r: 0 };
    const badgeFill = theme.node.process?.stroke ?? '#0F4C81';
    const chipPaint = edgeChipPaint(s, chip && groundAt ? groundAt(chip.rect) : theme.canvasBg);
    return (
      // never interactive: the connector's own group below owns the pointer,
      // and the label chip has always passed clicks through to it
      <g data-edge-label={edge.id} style={{ pointerEvents: 'none' }}>
        {chip && (
          <>
            {/* the chip is a connector's only fill, so it is the thing
                `labelFill: 'none'` turns off; `edgeChipPaint` states the paint
                once for this and for the exporter */}
            {chipPaint && (
              <rect x={chip.rect.x} y={chip.rect.y} width={chip.rect.w} height={chip.rect.h} rx={2}
                    fill={chipPaint.fill} opacity={chipPaint.opacity} />
            )}
            <text textAnchor="middle" fontSize={fs} fontWeight={weight}
                  fontFamily="Inter, sans-serif" fill={s.color ?? '#33465A'}>
              {chip.lines.map((l, i) => (
                <tspan key={i} x={chip.rect.x + chip.rect.w / 2}
                       y={chip.rect.y + EDGE_LABEL_BASELINE + i * EDGE_LABEL_LH}>{l}</tspan>
              ))}
            </text>
          </>
        )}
        {/* A sequence figure numbers its messages. The exporter has always drawn
            `edge.meta.seq`; the canvas did not, so a sequence diagram looked
            different on screen and in the file. The badge's position comes from
            the shared `edgeSeqBadge`, which states the exporter's own
            arithmetic, and `tests/figkitParity.test.mjs` asserts the two agree. */}
        {seq !== null && (
          <>
            <circle cx={badge.cx} cy={badge.cy} r={badge.r} fill={badgeFill} />
            <text x={badge.cx} y={badge.cy + EDGE_SEQ_BASELINE} textAnchor="middle"
                  fontSize={EDGE_SEQ_FONT} fontWeight={800}
                  fontFamily="Inter, sans-serif" fill="#FFFFFF">
              {seq}
            </text>
          </>
        )}
      </g>
    );
  }

  // the hop rule lives with the exporter's copy of it — see `edgePathD`.
  // Not memoised: a hook after the early returns above breaks the rules of
  // hooks, and `routed` is rebuilt every render anyway, so a memo keyed on it
  // never hit.
  const d = edgePathD(edge, routed, crossings, !!jumps);
  const dash = edgeDashArray(s.strokeStyle, s.strokeWidth ?? 2);

  const w = s.strokeWidth ?? 2;
  const flow = flowCapped ? 'off' : resolveEdgeFlow(edge, theme, docFlow ? { flow: docFlow } : undefined);
  const bidir = flow !== 'off' && isBidirectionalEdge(s);
  const ret = flow !== 'off' && isReturnEdge(edge);
  const flowSuffix = `${bidir ? ' dg-flow-bidir' : ''}${ret ? ' dg-flow-ret' : ''}`;
  // the dash keeps marching; in step order it is only visible during its step
  const dashSeq = (on?: { animationName: string; animationDuration: string }) =>
    on ? { animation: `dg-flow-dash 0.9s linear infinite, ${on.animationName} ${on.animationDuration} linear infinite` } : undefined;
  const seq = (part: FlowSeqPart) => (flowTiming ? flowSeqAnim(flowTiming.plan, part, flowTiming.stage) : undefined);

  return (
    <g
      data-edge-id={edge.id}
      onPointerDown={(e) => onPointerDown?.(e, edge.id)}
      onDoubleClick={(e) => onDoubleClick?.(e, edge.id)}
      onContextMenu={(e) => onContextMenu?.(e, edge.id)}
      onPointerEnter={() => onPointerEnter?.(edge.id)}
      onPointerLeave={() => onPointerLeave?.(edge.id)}
      style={{ cursor: 'pointer' }}
    >
      {/* fat invisible hit line */}
      <path d={d} fill="none" stroke="transparent" strokeWidth={14} />

      {(selected || hovered) && (
        <path d={d} fill="none" stroke={selected ? '#2C7BE5' : '#9CC8F0'}
              strokeWidth={w + 5} opacity={selected ? 0.28 : 0.22}
              strokeLinecap="round" />
      )}

      <path
        d={d} fill="none" stroke={color}
        strokeWidth={w}
        strokeDasharray={dash}
        strokeLinecap="round" strokeLinejoin="round"
        opacity={s.opacity ?? 1}
        markerStart={s.start && s.start !== 'none' ? `url(#${markerId(s.start, color)})` : undefined}
        markerEnd={s.end && s.end !== 'none' ? `url(#${markerId(s.end, color)})` : undefined}
      />

      {flow !== 'off' && flowStep && flowStep.state !== 'later' && (() => {
        // stepped by hand in the connector's own flow style: a comet runs once, a dash marches,
        // a pulse glows along, packets travel; a told step keeps its lit wire
        const hue = flowHue(flowStep.stage, flowPalette, color);
        const end = points[points.length - 1];
        const { marks, ripple } = flowStepMarks(flow, flowStep.state === 'now');
        const ink = (m: FlowStepMark) => (m.ink === 'hue' ? hue : m.ink === 'white' ? '#FFFFFF' : m.ink === 'gap' ? 'var(--dg-flow-gap, #FFFFFF)' : color);
        return (
          <g key={flowStep.state}>
            {marks.map((m, i) => (
              <path key={i} d={d} pathLength={m.len ? 100 : undefined} fill="none" stroke={ink(m)}
                    strokeWidth={stepMarkWidth(m, w)} strokeLinecap="round" className={m.cls} />
            ))}
            {ripple && end && <circle cx={end.x} cy={end.y} r={2} stroke={hue} className="dg-step-ripple" />}
          </g>
        );
      })()}

      {!flowStep && flow === 'dash' && (s.strokeStyle === 'dashed' || s.strokeStyle === 'dotted' ? (
        <path d={d} pathLength={100} fill="none" stroke={color} strokeWidth={w + 1.5}
              strokeOpacity={0.48} strokeLinecap="round"
              className={`${flowTiming ? 'dg-flow-pulse-seq' : 'dg-flow-pulse'}${flowSuffix}`}
              style={seq('pulse')} />
      ) : (
        <path d={d} fill="none" stroke="var(--dg-flow-gap, #FFFFFF)" strokeWidth={w}
              strokeOpacity={0.72} strokeLinecap="round"
              className={`dg-flow-dash${flowSuffix}`} style={dashSeq(seq('on'))} />
      ))}

      {!flowStep && flow === 'pulse' && (
        <path d={d} pathLength={100} fill="none" stroke={color} strokeWidth={w + 2.2}
              strokeOpacity={0.38} strokeLinecap="round"
              className={`${flowTiming ? 'dg-flow-pulse-seq' : 'dg-flow-pulse'}${flowSuffix}`}
              style={seq('pulse')} />
      )}

      {!flowStep && flow === 'comet' && (() => {
        // the step decides the colour; with no step plan ("all at once") the
        // id spreads the spectrum so neighbours still differ
        const stage = flowTiming
          ? flowTiming.stage
          : [...edge.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7);
        const hue = flowHue(stage, flowPalette, color);
        const free = flowTiming ? '' : ' dg-flow-free';
        const end = points[points.length - 1];
        return (
          <>
            {flowTiming && (
              <path d={d} fill="none" stroke={hue} strokeWidth={w + 1.2} strokeLinecap="round"
                    className="dg-flow-wire" style={seq('wire')} />
            )}
            <path d={d} pathLength={100} fill="none" stroke={hue} strokeWidth={w + 8}
                  strokeLinecap="round" className={`dg-flow-comet-trail${free}`} style={seq('trail')} />
            <path d={d} pathLength={100} fill="none" stroke={hue} strokeWidth={w + 3.2}
                  strokeLinecap="round" className={`dg-flow-comet-head${free}`} style={seq('head')} />
            <path d={d} pathLength={100} fill="none" stroke="#FFFFFF" strokeWidth={Math.max(1, w * 0.55)}
                  strokeLinecap="round" className={`dg-flow-comet-head${free}`} style={seq('head')} />
            {flowTiming && end && (
              <>
                <circle cx={end.x} cy={end.y} r={2} stroke={hue} className="dg-flow-ripple" style={seq('ripple')} />
                <circle cx={end.x} cy={end.y} r={0} fill={hue} className="dg-flow-spark" style={seq('spark')} />
              </>
            )}
          </>
        );
      })()}

      {!flowStep && flow === 'packets' && (
        <>
          <path d={d} pathLength={100} fill="none" stroke={color} strokeWidth={Math.max(4.5, w * 2.3)}
                strokeLinecap="round"
                className={`${flowTiming ? 'dg-flow-pkt-seq' : 'dg-flow-pkt'}${ret && !flowTiming ? ' dg-flow-ret' : ''}`}
                style={seq('pkt')} />
          {bidir && (
            <path d={d} pathLength={100} fill="none" stroke={color} strokeWidth={Math.max(4, w * 2)}
                  strokeOpacity={0.72} strokeLinecap="round" className={`dg-flow-pkt-rev${ret ? ' dg-flow-ret' : ''}`} />
          )}
        </>
      )}

    </g>
  );
});
