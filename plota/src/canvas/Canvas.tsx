import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { wheelViewport } from '../view/zoomActions';
import { VIEW_SETTLE_MS, cachedClientRect } from '../view/useCanvasRect';
import { cameraTransform, initialView } from '../view/zoom';
import { useEditor, nodeList, edgeList, peekNodeInit } from '../engine/store';
import { ICON_DND_TYPE } from '../ui/ShapePalette';
import { findIcon } from '../assets/icons';
import { iconDropTarget, replaceIconOnNodes, replaceIconSrcOnNodes } from '../assets/icons/replace';
import type { DEdge, DNode, ID, PortSide, Vec, ShapeKind, Rect, Theme, EdgeFlow } from '../engine/types';
import { FLOW_STEP_CSS, MAX_ANIMATED_EDGES, computeFlowStages, flowSeqCss, flowStepState, resolveEdgeFlow } from '../style/edgeFlow';
import { PORT_SIDES, portPoint, bestSide } from '../engine/types';
import { NodeView, resolveNodeStyle } from './NodeView';
import { NotesLayer } from './NotesLayer';
import { groundUnder } from '../colour/transparency';
import { isHex, luminance, mix } from '../colour/space';
import { EdgeView, EdgeHandles, MarkerDefs, collectMarkers } from './EdgeView';
import { snapMove, snapPoint } from '../engine/snap';
import { nearestOnPath, routeEdge, moveSegment } from '../engine/routing';
import { TextEditor } from './TextEditor';
import { wrapText } from '../io/text';
import { QuickInsertPopover, type QuickInsertState } from './QuickInsertPopover';
import EmptyCanvasState from './EmptyCanvasState';
import { publishPointer } from './pointerPosition';
import { beginCanvasGesture, endCanvasGesture } from './gesture';
import { useTouchGestures } from './useTouchGestures';
import { pastSlop } from './touchGesture';
import {
  connectorGeometry, previewGeometry, resolveEdgeStyle, type ConnectorGeometry, type SettledGeometry,
} from './connectorGeometry';
import { edgeLabelChipRect, edgeLabelWeight } from '../style/edgeLabelGeometry';
import { useContextMenu } from '../ui/ContextMenu';
import { listOverlays, subscribeRegistry } from '../ui/commandRegistry';
import * as TF from '../engine/transform';
import {
  applyWaypoints, rotateAbout, scaleInto, snapshotWaypoints, translateBy, translateWaypoints,
  type WaypointSnapshot,
} from '../engine/edgeGeometry';
import { computePageResizeFit } from '../engine/pageResize';
import { reflowForCanvas } from '../layout/tidyWhole';
import { TransformOverlay, DropTargetHighlight, LockedHint, type HandleId } from './Transform';
import { hitNode } from './hitTest';
import { PORT_HIT_PX, PORT_HIT_TOUCH_PX, portHandleSizes } from './portHandles';
import { useDevice } from '../ui/responsive';
import {
  NO_PRESSES, doubleOnBackground, movedEnough, onBackground, pressed, type PressPair,
} from './surfacePress';
import {
  SPACE_PAN_IDLE, spacePanCancel, spacePanDown, spacePanUp,
  type SpacePanResult, type SpacePanState,
} from './spacePan';
import {
  DEFAULT_CANVAS_BACKGROUND, DOT_MIN_PX, DOT_PITCH_MULTIPLE, gridCss, gridGeometry, gridInk, gridPitch, isCanvasBackground,
  type CanvasBackground,
} from '../view/canvasBackground';
import { cycleCanvasBackground } from '../view/canvasBackgroundActions';
import { edgesOnTop, splitEdgeLayers } from '../view/edgeLayers';
import { initTransformFeature, deleteSelectionWithChoice } from '../ui/LayersPanel';
import { initInteractionFeatures } from '../interact/feature';
import { FloatingToolbar } from '../interact/FloatingToolbar';
import { edgeAtPoint, EDGE_DROP_TOL, type EdgeHit } from '../interact/edgeDrop';
import { dropOnEdge, quickAdd } from '../interact/actions';
import type { Dir } from '../interact/geometry';
import { useUI } from '../ui/uiState';
import { inferShape } from '../ai';
import { HOUSE_TITLE_BAR, titleBarInks, titleBarStops } from '../branding/titleBar';

type Mode =
  | { t: 'idle' }
  | { t: 'pan'; sx: number; sy: number; vx: number; vy: number;
      /** a finger on bare canvas: a tap that never moved clears the selection */
      touch?: boolean; moved?: boolean }
  | { t: 'move'; start: Vec; orig: Record<ID, Vec>; roots: ID[]; moved: boolean; dropParent: ID | null;
      wp: WaypointSnapshot;
      /** where a finger went down, in client px: a finger only drags past the tap slop */
      touchAt?: Vec }
  | { t: 'resize'; ids: ID[]; handle: HandleId; start: Vec; box: Rect;
      origs: Record<ID, Rect>; frameRot: number; wp: WaypointSnapshot }
  | { t: 'rotate'; ids: ID[]; centre: Vec; startAngle: number;
      origs: Record<ID, DNode>; angle: number; delta: number; snapped: boolean; wp: WaypointSnapshot }
  | { t: 'connect'; from: ID; port: PortSide; at: Vec }
  | { t: 'marquee'; a: Vec; b: Vec; additive: boolean }
  | { t: 'waypoint'; edge: ID; index: number }
  | { t: 'segment'; edge: ID; index: number; axis: 'h' | 'v'; base: Vec[]; at: Vec; moved?: boolean }
  | { t: 'endpoint'; edge: ID; end: 'from' | 'to'; at: Vec }
    | { t: 'label'; edge: ID }
    | {
        t: 'pageResize';
        axis: 'width' | 'height' | 'both';
        start: Vec;
        width: number;
        height: number;
        origNodes: Record<ID, Rect>;
        wp: WaypointSnapshot;
      };

export default function Canvas() {
  const svgRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>({ t: 'idle' });
  const [portHint, setPortHint] = useState<{ node: ID; port: PortSide } | null>(null);
  const hoverTimer = useRef<number | null>(null);
  /** Whether each of the last two presses landed on bare page background. */
  const presses = useRef<PressPair>(NO_PRESSES);

  const st = useEditor();
  // pinch, long press, double tap; and in presentation, look-but-don't-touch
  useTouchGestures(svgRef, {
    abort: () => abortRef.current(),
    readOnly: () => useUI.getState().presenting,
  });

  /** Hover with a grace period: the ports render just outside the node, so a
   *  naive pointerleave would unmount them the moment you reach for one. */
  const hoverOn = useCallback((id: ID) => {
    if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
    useEditor.getState().setHover(id);
  }, []);
  const hoverOff = useCallback(() => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      const s2 = useEditor.getState();
      if (!s2.connect) s2.setHover(null);
      hoverTimer.current = null;
    }, 260);
  }, []);
  useEffect(() => () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); }, []);
  const {
    doc, sel, view, tool, snap, gridSize, showGrid, avoidObstacles,
    hoverNode, hoverEdge, connect, endpoint, guides, editingText, edgeJumps,
  } = st;
  const [bannerEdit, setBannerEdit] = useState<'kicker' | 'title' | 'badge' | 'footer' | null>(null);
  const [bannerDraft, setBannerDraft] = useState('');
  const presenting = useUI((u) => u.presenting);
  const presentStep = useUI((u) => u.presentStep);
  useEffect(() => { setBannerEdit(null); }, [doc.id]);
  const menu = useContextMenu();
  const darkCanvas = useUI((u) => u.darkCanvas);
  /** a finger is the pointer: handles and ports get touch-sized targets */
  const coarse = useDevice((d) => d.coarse);
  /** device pixels per CSS pixel — the grid rounds onto this lattice */
  const dpr = useDevicePixelRatio();
  const activeBg: CanvasBackground = !showGrid
    ? 'plain'
    : isCanvasBackground(doc.canvasBackground) ? doc.canvasBackground : DEFAULT_CANVAS_BACKGROUND;
  const snapStep = activeBg === 'dots'
    ? gridPitch(Math.max(1, gridSize) * DOT_PITCH_MULTIPLE, view.zoom, DOT_MIN_PX)
    : gridSize;

  // feature modules contribute canvas/screen overlays through the registry
  const [, forceOverlays] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeRegistry(() => forceOverlays()), []);
  const showJumps = edgeJumps;

  // feature commands + Layers panel register themselves once
  useEffect(() => { initTransformFeature(); initInteractionFeatures(); }, []);
  // The store's very first view is computed before `.dg-canvas` has ever been
  // measured (module init runs ahead of the first paint), so `initialView`
  // fell back to the whole window instead of the box beside the side panels —
  // an empty canvas centred on the wrong rectangle is still off-centre once
  // the chrome has taken its space. Once mounted, if nothing has been drawn
  // yet, re-centre on the canvas's real, now-measurable box.
  useEffect(() => {
    const ed = useEditor.getState();
    const hasShapes = Object.values(ed.doc.nodes).some((n) => !n.hidden);
    if (hasShapes) return;
    ed.setView(initialView(ed.doc));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** connector under an in-flight palette drag — highlighted as a drop target */
  const [dropEdge, setDropEdge] = useState<EdgeHit | null>(null);
  /** node the dragged icon would repaint if released now */
  const [dropIcon, setDropIcon] = useState<ID | null>(null);
  const [quickInsert, setQuickInsert] = useState<QuickInsertState | null>(null);

  const allNodes = useMemo(() => nodeList(doc), [doc]);
  /** what renders, hit-tests, marquees and blocks the router */
  const nodes = useMemo(
    () => TF.visibleNodes(allNodes, doc.layers, doc.nodes),
    [allNodes, doc.layers, doc.nodes],
  );
  const edges = useMemo(
    () => edgeList(doc).filter((e) => TF.isEdgeVisible(e, doc.layers)),
    [doc],
  );
  const lockedOf = useCallback(
    (id: ID) => !!doc.nodes[id] && TF.isNodeLocked(doc.nodes[id], doc.layers),
    [doc.nodes, doc.layers],
  );
  const markers = useMemo(() => collectMarkers(edges, doc.theme), [edges, doc.theme]);

  // Connectors paint under the shapes by default, which is what a flow diagram
  // wants. `edge.z > 0` lifts one above them — the only way to show a link that
  // deliberately crosses over a container or a card — and `doc.edgesOnTop`
  // lifts every one of them at once, for the reported case where a connector
  // vanishes under an opaque `group`. The split itself lives in
  // `view/edgeLayers.ts` because `io/exportSvg.ts` has to make exactly the
  // same one; see `tests/edgeLayerPaintOrder.test.mjs`.
  const allOnTop = edgesOnTop(doc);
  const edgeLayers = useMemo(() => splitEdgeLayers(edges, allOnTop), [edges, allOnTop]);
  const edgesUnder = edgeLayers.under;
  const edgesOver = edgeLayers.over;
  // A connector's label is not a connector: it is type, and it goes in its own
  // layer above the shapes whatever the line's z says (see the label group in
  // the tree below). Only labelled edges are in it, so an unlabelled connector
  // is not routed twice.
  const labelledEdges = useMemo(() => edges.filter((e) => !!e.label), [edges]);
  // what a label chip sits on (a frame's tint, or the page) — shared with the exporter
  const groundAt = useMemo(() => (r: { x: number; y: number; w: number; h: number }) => groundUnder(doc, r), [doc]);

  /**
   * Every connector's route, label spot and hop set — keyed on the document
   * only. A zoom, a pan or a hover must never re-route or re-measure anything;
   * see `connectorGeometry.ts`.
   */
  //
  // While a shape is dragged, resized or rotated the canvas draws a preview
  // instead: only the connectors that touch what moved are re-routed, one by
  // one, and everything else keeps its settled geometry (`previewGeometry`).
  // On release the gesture ends, and this goes back to the full whole-graph
  // routing — the drawing the document actually has.
  const gesture = mode.t === 'move' ? mode.orig : mode.t === 'resize' || mode.t === 'rotate' ? mode.origs : null;
  const settled = useRef<SettledGeometry | null>(null);
  const geometry = useMemo(() => {
    const args = {
      edges, nodes: doc.nodes, obstacles: nodes, avoid: avoidObstacles, theme: doc.theme, jumps: showJumps,
    };
    const base = settled.current;
    if (gesture && base) return previewGeometry(base, args);
    return connectorGeometry(args);
  }, [edges, doc.nodes, nodes, avoidObstacles, doc.theme, showJumps, gesture]);
  if (!gesture) settled.current = { geometry, nodes: doc.nodes, edges: doc.edges };
  // the side panels hold still for the gesture — see `gesture.ts`
  useEffect(() => {
    if (!gesture) return;
    beginCanvasGesture();
    return endCanvasGesture;
  }, [gesture]);
  const selNodes = useMemo(() => new Set(sel.nodes), [sel.nodes]);
  const selEdges = useMemo(() => new Set(sel.edges), [sel.edges]);

  /**
   * The frame the transform handles hang off.
   *   box      — what a scale gesture maps out of, in the frame's own axes
   *   outer    — world-space AABB, used as the rotation pivot
   *   rotation — non-zero only for a single rotated node
   */
  const selectionFrame = useMemo(() => {
    const ns = sel.nodes.map((i) => doc.nodes[i]).filter(Boolean) as DNode[];
    if (!ns.length) return null;
    const single = ns.length === 1 ? ns[0] : null;
    const box = single ? TF.rectOfNode(single) : TF.bboxOf(ns.map(TF.rotatedBounds))!;
    const outer = single ? TF.rotatedBounds(single) : box;
    return {
      box, outer,
      rotation: single?.rotation ?? 0,
      count: ns.length,
      locked: ns.every((n) => TF.isNodeLocked(n, doc.layers)),
    };
  }, [sel.nodes, doc.nodes, doc.layers]);

  /**
   * Take the pointer on the *SVG root*, not on `e.target`.
   *
   * Ports, transform handles and connector endpoints are ephemeral: they
   * unmount the moment `hoverNode` or the selection changes, which happens
   * during the very gesture they started. A capture held by a node that
   * unmounts mid-drag is released, and the rest of the gesture (including the
   * pointerup that would have attached the connector) is delivered somewhere
   * else — the drag simply dies. The SVG lives for the whole session, so
   * capturing there keeps every move and the final up on this component.
   */
  const grabPointer = useCallback((e: React.PointerEvent) => {
    (svgRef.current ?? (e.currentTarget as Element)).setPointerCapture?.(e.pointerId);
  }, []);

  // ── coordinate helpers ────────────────────────────────────────
  /**
   * Chrome starts a native HTML5 drag from an SVG child as soon as a text
   * selection exists anywhere on the page. That drag fires `pointercancel`,
   * after which no pointermove and no pointerup reach us — the single biggest
   * reason a connector "would not connect": the gesture froze mid-flight and
   * the shape under the cursor was never attached. Nothing inside the canvas
   * is ever a drag *source* (palette drags start in the side panels), so
   * refuse them all. `onDragOver`/`onDrop` keep the canvas a drop *target*.
   */
  const noNativeDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const toDoc = useCallback((e: { clientX: number; clientY: number }): Vec => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.zoom, y: (e.clientY - r.top - view.y) / view.zoom };
  }, [view]);

  // ── pan & zoom ────────────────────────────────────────────────
  // A modified wheel (a pinch) is taken by Shell's window listener before it
  // gets here; both feed the same per-frame coalescer, `wheelZoom.ts`.
  const onWheel = useCallback((e: React.WheelEvent) => {
    const r = cachedClientRect(svgRef.current!);
    wheelViewport({
      deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, zoom: e.ctrlKey || e.metaKey,
      at: { x: e.clientX - r.left, y: e.clientY - r.top },
    });
  }, []);

  // ── pointer down on empty canvas ──────────────────────────────
  const onSurfaceDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    // Every piece of canvas chrome stops propagation, so arriving here *is* the
    // proof that the press was on background — see `surfacePress.ts`.
    presses.current = onBackground(presses.current);
    const p = toDoc(e);
    grabPointer(e);

    // Clicking away ends the edit. `TextEditor`'s unmount flush is written on
    // the assumption that this happens ("A click on empty canvas clears
    // `editingText`, which unmounts us") — but nothing here did it, so the
    // editor stayed open over the canvas with the draft uncommitted until the
    // user found another way out. The flush is latched and only writes when
    // the text actually changed, so it cannot double-commit against the blur
    // that may follow; and this deliberately does not return, so the marquee
    // still starts on the very same press.
    if (editingText) st.setEditingText(null);

    if (tool === 'pan' || e.button === 1 || e.altKey) {
      setMode({ t: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
      return;
    }
    if (tool === 'shape') {
      const id = st.addNode(st.pendingShape, snapPoint(p, snapStep, snap));
      st.select({ nodes: [id], edges: [] });
      st.setEditingText(id);
      st.setTool('select');
      return;
    }
    if (tool === 'text') {
      const id = st.addNode('text', snapPoint(p, snapStep, snap), '');
      st.select({ nodes: [id], edges: [] });
      st.setEditingText(id);
      st.setTool('select');
      return;
    }
    // One finger on bare canvas pans, as it does in every touch canvas app; a
    // marquee is a mouse gesture. The selection clears on a tap, not on the
    // press, so panning to look at something keeps what was selected.
    if (e.pointerType === 'touch') {
      setMode({ t: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, touch: true, moved: false });
      return;
    }
    setMode({ t: 'marquee', a: p, b: p, additive: e.shiftKey });
    if (!e.shiftKey) st.clearSel();
  };

  // ── node interactions ─────────────────────────────────────────
  const onNodeDown = (e: React.PointerEvent, id: ID) => {
    if (e.button === 2) return;
    e.stopPropagation();
    const n = doc.nodes[id];
    if (!n || TF.isNodeLocked(n, doc.layers)) return;
    grabPointer(e);

    // Panning has to work from anywhere on the canvas, including over a shape.
    // Without this, holding Space and dragging on a node moved the NODE, which
    // is both surprising and the exact opposite of what the gesture is for.
    if (tool === 'pan' || e.altKey || e.button === 1) {
      setMode({ t: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
      return;
    }

    if (tool === 'connect') {
      const p = toDoc(e);
      setMode({ t: 'connect', from: id, port: bestSide(n, p), at: p });
      st.setConnect({ fromNode: id, fromPort: bestSide(n, p), to: p });
      return;
    }

    const already = selNodes.has(id);
    if (e.shiftKey) st.select({ nodes: [id] }, true);
    else if (!already) st.select({ nodes: [id], edges: [] });

    const ids = e.shiftKey || already ? [...new Set([...sel.nodes, id])] : [id];
    // a container carries its whole subtree, and a node that is both selected
    // and a descendant of a selected container must move exactly once
    const roots = TF.topLevelSelection(doc.nodes, ids).filter((i) => !lockedOf(i));
    const moving = TF.expandSelection(doc.nodes, roots);
    const orig: Record<ID, Vec> = {};
    moving.forEach((i) => { const nn = doc.nodes[i]; if (nn) orig[i] = { x: nn.x, y: nn.y }; });
    setMode({
      t: 'move', start: toDoc(e), orig, roots, moved: false, dropParent: null,
      wp: snapshotWaypoints(doc.edges, moving),
      touchAt: e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : undefined,
    });
  };

  const onPortDown = (e: React.PointerEvent, id: ID, port: PortSide) => {
    e.stopPropagation();
    grabPointer(e);
    const p = toDoc(e);
    setMode({ t: 'connect', from: id, port, at: p });
    st.setConnect({ fromNode: id, fromPort: port, to: p });
  };

  /**
   * Scale gesture. One node or many: the selection bounding box is the thing
   * being resized and every member is mapped proportionally into the new box.
   * A container also carries its subtree unless Ctrl/Cmd is held.
   */
  const onHandleDown = (e: React.PointerEvent, handle: HandleId) => {
    e.stopPropagation();
    grabPointer(e);
    const roots = TF.topLevelSelection(doc.nodes, sel.nodes).filter((i) => !lockedOf(i));
    if (!roots.length) return;
    const keepChildren = !(e.ctrlKey || e.metaKey);
    const ids = (keepChildren ? TF.expandSelection(doc.nodes, roots) : roots)
      .filter((i) => !lockedOf(i));
    const frame = selectionFrame;
    if (!frame) return;
    const origs: Record<ID, Rect> = {};
    ids.forEach((i) => { origs[i] = TF.rectOfNode(doc.nodes[i]); });
    setMode({ t: 'resize', ids, handle, start: toDoc(e), box: frame.box, origs,
              frameRot: frame.rotation, wp: snapshotWaypoints(doc.edges, ids) });
  };

  /** Rotate gesture about the selection centre; Shift snaps to 15°. */
  const onRotateDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    grabPointer(e);
    const ids = TF.topLevelSelection(doc.nodes, sel.nodes).filter((i) => !lockedOf(i));
    const frame = selectionFrame;
    if (!ids.length || !frame) return;
    const centre = TF.centreOfRect(frame.outer);
    const origs: Record<ID, DNode> = {};
    ids.forEach((i) => { origs[i] = { ...doc.nodes[i] }; });
    setMode({
      t: 'rotate', ids, centre, startAngle: TF.angleOf(centre, toDoc(e)), origs,
      angle: ids.length === 1 ? (doc.nodes[ids[0]].rotation ?? 0) : 0, delta: 0, snapped: false,
      wp: snapshotWaypoints(doc.edges, ids),
    });
  };

  const onPageResizeDown = (e: React.PointerEvent, axis: 'width' | 'height' | 'both') => {
    e.stopPropagation();
    grabPointer(e);
    // Alt-drag also fits the shapes into the new page. It moves shapes one by
    // one, so it is offered only where that cannot break anything: no
    // containers (children would leave their frames) and nothing locked.
    const origNodes: Record<ID, Rect> = {};
    const all = Object.values(doc.nodes);
    const fitSafe = !all.some((n) => n.parent || TF.isNodeLocked(n, doc.layers));
    if (fitSafe) {
      for (const [id, n] of Object.entries(doc.nodes)) {
        if (!n.hidden) origNodes[id] = { x: n.x, y: n.y, w: n.w, h: n.h };
      }
    }
    setMode({
      t: 'pageResize',
      axis,
      start: toDoc(e),
      width: doc.width,
      height: doc.height,
      origNodes,
      wp: snapshotWaypoints(doc.edges, Object.keys(doc.nodes)),
    });
  };

  const onWaypointDown = (e: React.PointerEvent, edgeId: ID, index: number) => {
    grabPointer(e);
    setMode({ t: 'waypoint', edge: edgeId, index });
  };

  /**
   * Segment drag. The run moves perpendicular to itself and nowhere else, and
   * the point COUNT never changes: on the first drag of an auto-routed edge we
   * materialise the route it already has, then move two of those points.
   * New points are only ever added from the context menu.
   */
  const onSegmentDown = (e: React.PointerEvent, edgeId: ID, index: number, axis: 'h' | 'v') => {
    grabPointer(e);
    const edge = doc.edges[edgeId];
    if (!edge) return;
    const { points } = routeEdge(edge, doc.nodes, { obstacles: nodes, avoid: avoidObstacles, edges });
    // The route the gesture works on is frozen at pointer-down; materialization happens in the first
    // moved `mutateQuiet` frame so a click never records a bogus undo entry.
    setMode({ t: 'segment', edge: edgeId, index, axis, base: points, at: toDoc(e) });
  };

  const onEndpointDown = (e: React.PointerEvent, edgeId: ID, end: 'from' | 'to') => {
    grabPointer(e);
    const p = toDoc(e);
    setMode({ t: 'endpoint', edge: edgeId, end, at: p });
    st.setEndpoint({ edge: edgeId, end, to: p });
  };

  const onLabelDown = (e: React.PointerEvent, edgeId: ID) => {
    grabPointer(e);
    setMode({ t: 'label', edge: edgeId });
  };

  // ── shape drag, one step per frame ────────────────────────────
  /**
   * A shape drag is applied at most once per animation frame: the pointer can
   * report several moves in one frame, and each one used to snap, write the
   * document and re-route. The latest position wins; `flushMove` applies a
   * pending step at once, so the release always lands where the pointer is.
   */
  const pendingMove = useRef<Vec | null>(null);
  const moveFrame = useRef(0);
  const applyMove = useRef<(p: Vec) => { dropParent: ID | null } | null>(() => null);
  applyMove.current = (p: Vec) => {
    if (mode.t !== 'move') return null;
    const rawdx = p.x - mode.start.x, rawdy = p.y - mode.start.y;
    const ids = Object.keys(mode.orig);
    if (!ids.length) return null;
    const x0 = Math.min(...ids.map((i) => mode.orig[i].x)) + rawdx;
    const y0 = Math.min(...ids.map((i) => mode.orig[i].y)) + rawdy;
    const x1 = Math.max(...ids.map((i) => mode.orig[i].x + doc.nodes[i].w)) + rawdx;
    const y1 = Math.max(...ids.map((i) => mode.orig[i].y + doc.nodes[i].h)) + rawdy;
    const others = nodes.filter((n) => !mode.orig[n.id]);
    const { dx: sdx, dy: sdy, guides: g } =
      snapMove({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, others, snapStep, snap);
    st.setGuides(g);
    st.mutateQuiet((d) => {
      ids.forEach((i) => {
        d.nodes[i].x = Math.round(mode.orig[i].x + rawdx + sdx);
        d.nodes[i].y = Math.round(mode.orig[i].y + rawdy + sdy);
      });
      // a connector with both feet in the selection travels with it, bends
      // and all — mapped from the pointer-down snapshot so the route cannot
      // drift over a long drag
      applyWaypoints(d.edges, mode.wp, translateBy(rawdx + sdx, rawdy + sdy));
      // A soft port keeps the face the layout chose and only slides along it.
      // Once a drag puts the other end *behind* that face, the connector would
      // have to loop back around the shape: only then does the soft end turn
      // to the side that faces its partner. Corner ports and hand-placed
      // (non-soft) ports are never touched.
      const movedSet = new Set(ids);
      const bestFace = (a: DNode, b: DNode): 'n' | 's' | 'e' | 'w' => {
        const dx = (b.x + b.w / 2) - (a.x + a.w / 2);
        const dy = (b.y + b.h / 2) - (a.y + a.h / 2);
        if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'e' : 'w';
        return dy >= 0 ? 's' : 'n';
      };
      const facesAway = (a: DNode, b: DNode, face: string): boolean => {
        const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
        return face === 'e' ? bx <= ax : face === 'w' ? bx >= ax : face === 's' ? by <= ay : face === 'n' ? by >= ay : false;
      };
      for (const e of Object.values(d.edges)) {
        if (e.waypoints?.length) continue;
        const nA = e.from.node ? d.nodes[e.from.node] : undefined;
        const nB = e.to.node ? d.nodes[e.to.node] : undefined;
        if (!nA || !nB) continue;
        if (!movedSet.has(nA.id) && !movedSet.has(nB.id)) continue;
        if (e.from.soft && e.from.port && facesAway(nA, nB, e.from.port)) e.from.port = bestFace(nA, nB);
        if (e.to.soft && e.to.port && facesAway(nB, nA, e.to.port)) e.to.port = bestFace(nB, nA);
      }
    });
    const drop = TF.findDropParent(doc.nodes, doc.order, p, ids, doc.layers);
    if (!mode.moved || drop !== mode.dropParent) {
      setMode({ ...mode, moved: true, dropParent: drop });
    }
    return { dropParent: drop };
  };
  const flushMove = (): { dropParent: ID | null } | null => {
    if (moveFrame.current) { cancelAnimationFrame(moveFrame.current); moveFrame.current = 0; }
    const p = pendingMove.current;
    pendingMove.current = null;
    return p ? applyMove.current(p) : null;
  };

  // ── global move / up ──────────────────────────────────────────
  const onMove = (e: React.PointerEvent) => {
    const p = toDoc(e);
    publishPointer(p);

    switch (mode.t) {
      case 'pan':
        st.setView({ x: mode.vx + (e.clientX - mode.sx), y: mode.vy + (e.clientY - mode.sy) });
        if (mode.touch && !mode.moved && pastSlop({ x: mode.sx, y: mode.sy }, { x: e.clientX, y: e.clientY })) {
          setMode({ ...mode, moved: true });
        }
        break;

      case 'move':
        // a finger's press wobbles: it is a tap (or the start of a long press)
        // until it has really travelled, and must not nudge the shape meanwhile
        if (mode.touchAt && !mode.moved && !pastSlop(mode.touchAt, { x: e.clientX, y: e.clientY })) break;
        pendingMove.current = p;
        if (!moveFrame.current) {
          moveFrame.current = requestAnimationFrame(() => {
            moveFrame.current = 0;
            const q = pendingMove.current;
            pendingMove.current = null;
            if (q) applyMove.current(q);
          });
        }
        break;

      case 'pageResize': {
        const dx = p.x - mode.start.x;
        const dy = p.y - mode.start.y;
        const snapValue = (value: number) => snap && snapStep > 0 ? Math.round(value / snapStep) * snapStep : value;
        const width = mode.axis === 'height' ? mode.width : Math.max(240, snapValue(mode.width + dx));
        const height = mode.axis === 'width' ? mode.height : Math.max(240, snapValue(mode.height + dy));
        // a plain drag only resizes the page; Alt-drag fits the shapes too
        const fit = e.altKey ? computePageResizeFit(mode.origNodes, !!doc.banner, width, height) : null;
        if (!e.altKey && width === st.doc.width && height === st.doc.height) break;
        st.mutateQuiet((d) => {
          d.width = width;
          d.height = height;
          if (d.autoPage?.on) {
            d.autoPage.baseW = Math.max(1, Math.round(width));
            d.autoPage.baseH = Math.max(1, Math.round(height));
          }
          // every frame starts from the pointer-down state, so releasing Alt mid-drag undoes the fit
          for (const [id, r] of Object.entries(mode.origNodes)) {
            if (d.nodes[id]) Object.assign(d.nodes[id], fit?.nodes[id] ?? r);
          }
          const moved = new Set<ID>();
          if (fit) {
            for (const [id, r] of Object.entries(fit.nodes)) {
              const o = mode.origNodes[id];
              if (o && (o.x !== r.x || o.y !== r.y || o.w !== r.w || o.h !== r.h)) moved.add(id);
            }
          }
          for (const [eid, wps] of Object.entries(mode.wp)) {
            const ed = d.edges[eid];
            if (!ed) continue;
            // a hand route whose shapes moved would point at where they were: drop it
            const stale = fit?.reflowed || (ed.from.node && moved.has(ed.from.node)) || (ed.to.node && moved.has(ed.to.node));
            ed.waypoints = stale ? [] : wps.map((pt) => ({ ...pt }));
          }
        }, { skipAutoPage: true });
        break;
      }

      case 'resize': {
        // a rotated frame is dragged in its own local axes
        let dx = p.x - mode.start.x, dy = p.y - mode.start.y;
        if (mode.frameRot) {
          const v = TF.rotatePoint({ x: dx, y: dy }, { x: 0, y: 0 }, -mode.frameRot);
          dx = v.x; dy = v.y;
        }
        let to = TF.resizeBox(mode.box, mode.handle, dx, dy, {
          aspect: e.shiftKey, fromCentre: e.altKey,
          minW: 28, minH: 24, grid: snap ? snapStep : 0,
        });
        if (mode.frameRot) {
          // keep the visual anchor put: the frame rotates about its own centre,
          // so moving that centre in local space has to be undone in world space
          const c0 = TF.centreOfRect(mode.box);
          const c1 = TF.centreOfRect(to);
          const c1w = TF.rotatePoint(c1, c0, mode.frameRot);
          to = { ...to, x: to.x + (c1w.x - c1.x), y: to.y + (c1w.y - c1.y) };
        }
        const plan = TF.scaleRectsPlan(mode.origs, mode.box, to, 8, 8);
        st.mutateQuiet((d) => {
          for (const [i, r] of Object.entries(plan)) if (d.nodes[i]) Object.assign(d.nodes[i], r);
          applyWaypoints(d.edges, mode.wp, scaleInto(mode.box, to));
        });
        break;
      }

      case 'rotate': {
        const cur = TF.angleOf(mode.centre, p);
        let delta = TF.angleDelta(mode.startAngle, cur);
        const single = mode.ids.length === 1 ? mode.origs[mode.ids[0]] : null;
        if (e.shiftKey) {
          delta = single
            ? TF.snapAngle((single.rotation ?? 0) + delta, 15) - (single.rotation ?? 0)
            : TF.snapAngle(delta, 15);
        }
        const plan = TF.rotationPlan(mode.origs, mode.ids, mode.centre, delta);
        st.mutateQuiet((d) => {
          for (const [i, patch] of Object.entries(plan)) if (d.nodes[i]) Object.assign(d.nodes[i], patch);
          applyWaypoints(d.edges, mode.wp, rotateAbout(mode.centre, delta));
        });
        const shown = single
          ? TF.normalizeAngle((single.rotation ?? 0) + delta)
          : TF.normalizeAngle(delta);
        setMode({ ...mode, angle: shown, delta, snapped: e.shiftKey });
        break;
      }

      case 'connect': {
        const over = hitNode(nodes, p, mode.from);
        st.setConnect({
          fromNode: mode.from, fromPort: mode.port, to: p,
          overNode: over?.id,
          overPort: over ? bestSide(over, portPoint(doc.nodes[mode.from], mode.port)) : undefined,
        });
        break;
      }

      case 'marquee':
        setMode({ ...mode, b: p });
        break;

      case 'waypoint':
        st.mutateQuiet((d) => {
          const wp = d.edges[mode.edge].waypoints ?? [];
          wp[mode.index] = snapPoint(p, snapStep, snap);
          d.edges[mode.edge].waypoints = wp;
        });
        break;

      case 'segment': {
        const edge = doc.edges[mode.edge];
        if (!edge) break;
        if (!mode.moved && !movedEnough(mode.at, p, view.zoom)) break;
        if (!mode.moved) setMode({ ...mode, moved: true });
        const points = mode.base;
        // constrain: a horizontal run only moves in y, a vertical run only in x
        const target = snapPoint(p, snapStep, snap);
        const constrained = mode.axis === 'h'
          ? { x: points[mode.index].x, y: target.y }
          : { x: target.x, y: points[mode.index].y };
        const wp = moveSegment(points, mode.index, mode.axis, constrained);
        st.mutateQuiet((d) => { d.edges[mode.edge].waypoints = wp; });
        break;
      }

      case 'endpoint': {
        const over = hitNode(nodes, p);
        const edge = doc.edges[mode.edge];
        const otherEnd = edge ? (mode.end === 'from' ? edge.to : edge.from) : undefined;
        const skip = otherEnd?.node;
        st.setEndpoint({
          edge: mode.edge, end: mode.end, to: p,
          overNode: over && over.id !== skip ? over.id : undefined,
          overPort: over && over.id !== skip ? bestSide(over, p) : undefined,
        });
        break;
      }

      case 'label': {
        const edge = doc.edges[mode.edge];
        if (!edge) break;
        const { points } = routeEdge(edge, doc.nodes, { obstacles: nodes, avoid: avoidObstacles, edges });
        const near = nearestOnPath(points, p);
        // convert the nearest point into a 0..1 position along the polyline
        let total = 0, upto = 0;
        for (let i = 1; i < points.length; i++) {
          const seg = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
          if (i < near.index) upto += seg;
          else if (i === near.index) {
            upto += Math.hypot(near.point.x - points[i - 1].x, near.point.y - points[i - 1].y);
          }
          total += seg;
        }
        const t = total ? Math.max(0.02, Math.min(0.98, upto / total)) : 0.5;
        st.mutateQuiet((d) => { d.edges[mode.edge].labelPos = t; });
        break;
      }
    }
  };

  /**
   * The browser can abort a pointer gesture on us: any HTML5 drag that starts
   * over the canvas fires `pointercancel`, and from then on no pointermove and
   * no pointerup are delivered. Before this was handled, a connector drag that
   * tripped a native drag froze with `connect` still set — the shape under the
   * cursor was never attached and the user saw a connector that "does not
   * connect". Treat a cancel as the end of the gesture: drop the in-flight
   * preview state and go back to idle without committing half a drag.
   */
  const onCancel = () => {
    // A drag preview owns no document change yet, so a cancel just drops it.
    if (mode.t === 'connect' || mode.t === 'endpoint') {
      st.setConnect(null);
      st.setEndpoint(null);
      st.setGuides([]);
      setMode({ t: 'idle' });
      return;
    }
    // Everything else has already been written by `mutateQuiet`; finishing the
    // gesture is what turns those quiet writes into one undo step. Bailing out
    // here would leave the document moved but uncommitted.
    onUp();
  };

  /**
   * A second finger, or a long press, takes over from whatever the first
   * finger started. A press that never moved ends as nothing at all; one that
   * did move ends the way a cancelled pointer does.
   */
  const abortForTouch = () => {
    if (mode.t === 'pan' || mode.t === 'marquee') { setMode({ t: 'idle' }); return; }
    if (mode.t === 'move' && !mode.moved && !pendingMove.current) { setMode({ t: 'idle' }); return; }
    onCancel();
  };
  const abortRef = useRef(abortForTouch);
  abortRef.current = abortForTouch;

  const onUp = () => {
    switch (mode.t) {
      case 'pan':
        if (mode.touch && !mode.moved) st.clearSel();
        break;
      case 'move': {
        // a step still waiting for its frame is applied before committing
        const late = flushMove();
        if (mode.moved || late) {
          // re-parent + container auto-grow happen inside the same quiet run,
          // so the whole gesture is one undo step
          const roots = mode.roots;
          const target = late ? late.dropParent : mode.dropParent;
          st.mutateQuiet((d) => {
            for (const r of roots) {
              const n = d.nodes[r];
              if (!n) continue;
              if (target && !TF.wouldCycle(d.nodes, r, target)) { n.parent = target; continue; }
              // no container under the pointer: keep the current parent while the
              // node still overlaps it (the container grows below), and only drop
              // out of it once the node is completely clear
              const cur = n.parent ? d.nodes[n.parent] : undefined;
              const clear = !cur || !TF.rectsOverlap(TF.rectOfNode(n), TF.rectOfNode(cur));
              if (clear) delete n.parent;
            }
          });
          st.autoFitAncestors(roots);
          st.commit('Move');
        }
        st.setGuides([]);
        break;
      }
      case 'resize':  st.commit('Resize'); break;
      case 'rotate':  if (mode.delta) st.commit('Rotate'); break;
      case 'waypoint': st.commit('Move waypoint'); break;
      case 'segment':  st.commit('Reshape connector'); break;
      case 'label':    st.commit('Move label'); break;
      case 'pageResize':
        st.mutateQuiet((d) => {
          reflowForCanvas(d);
          if (d.autoPage?.on) {
            d.autoPage.baseW = Math.max(1, Math.round(d.width));
            d.autoPage.baseH = Math.max(1, Math.round(d.height));
          }
        }, { skipAutoPage: true });
        st.commit('Resize canvas');
        break;
      case 'endpoint': {
        const ep = st.endpoint;
        if (ep && movedEnough(mode.at, ep.to, view.zoom)) {
          if (ep.overNode) st.setEdgeEnd(ep.edge, ep.end, { node: ep.overNode, port: ep.overPort });
          else st.setEdgeEnd(ep.edge, ep.end, { point: snapPoint(ep.to, gridSize, snap) });
        }
        st.setEndpoint(null);
        break;
      }
      case 'connect': {
        const c = st.connect;
        // A press on a port that never moved is a click, not a connector drawn
        // to nowhere; see `surfacePress.ts`.
        if (c && !movedEnough(mode.at, c.to, view.zoom)) {
          // A press that never became a drag is a click on the shape, not a
          // connector drawn to nowhere. It used to select nothing at all, and
          // because the port discs covered a small shape completely at low
          // zoom, that made the shape impossible to select or drag — it simply
          // did not respond.
          st.select({ nodes: [mode.from], edges: [] });
        }
        if (c && movedEnough(mode.at, c.to, view.zoom)) {
          if (c.overNode && c.overNode !== c.fromNode) {
            st.addEdge(
              { node: c.fromNode, port: c.fromPort, soft: true },
              { node: c.overNode, port: c.overPort, soft: true },
            );
          } else {
            // dropped on empty space → open QuickInsertPopover to pick target shape/icon/text and connect to it
            const at = snapPoint(c.to, gridSize, snap);
            const host = svgRef.current ? cachedClientRect(svgRef.current) : null;
            setQuickInsert({
              screenX: (host?.left ?? 0) + view.x + at.x * view.zoom,
              screenY: (host?.top ?? 0) + view.y + at.y * view.zoom,
              docPoint: at,
              connectFrom: { node: c.fromNode, port: c.fromPort },
            });
          }
        }
        st.setConnect(null);
        break;
      }
      case 'marquee': {
        const { a, b, additive } = mode;
        const r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
        if (r.w > 3 || r.h > 3) {
          const inR = (box: { x: number; y: number; w: number; h: number }) =>
            box.x < r.x + r.w && box.x + box.w > r.x && box.y < r.y + r.h && box.y + box.h > r.y;
          const encloses = (box: { x: number; y: number; w: number; h: number }) =>
            box.x >= r.x && box.y >= r.y && box.x + box.w <= r.x + r.w && box.y + box.h <= r.y + r.h;
          const hits = nodes.filter((n) => {
            const box = TF.rotatedBounds(n);
            return TF.isContainer(n) ? encloses(box) : inR(box);
          });
          // A connector's label is its own selectable object — a click on it
          // selects the connector (`onLabelDown`/`onEdgeDown`) — so a marquee
          // has to reach it the same way it reaches a shape: by the chip it is
          // actually painted in, not by the whole routed line.
          const edgeHits = edges.filter((e) => {
            if (!e.label) return false;
            const routedEdge = geometry.routed.get(e.id);
            if (!routedEdge) return false;
            const spot = geometry.spots.get(e.id) ?? { t: e.labelPos ?? 0.5, dx: 0, dy: 0 };
            const s = resolveEdgeStyle(e, doc.theme);
            const fs = s.fontSize ?? 11.5;
            const chip = edgeLabelChipRect(routedEdge.points, spot.t, e.label, fs, edgeLabelWeight(s), spot);
            return inR(chip);
          });
          st.select({ nodes: hits.map((n) => n.id), edges: edgeHits.map((e) => e.id) }, additive);
        }
        break;
      }
    }
    setMode({ t: 'idle' });
  };

  // ── double click ──────────────────────────────────────────────
  const onNodeDouble = (e: React.MouseEvent, id: ID) => { e.stopPropagation(); st.setEditingText(id); };
  const onEdgeDouble = (e: React.MouseEvent, id: ID) => {
    e.stopPropagation();
    void (async () => {
      const label = await useUI.getState().prompt('Connector label', 'Enter the connector label.', doc.edges[id]?.label ?? '');
      if (label !== null) st.updateEdge(id, { label: label.trim() || undefined }, 'Label edge');
    })();
  };
  /**
   * Double-click on the page background creates a shape there — but only when
   * the pointer really is on the background.
   *
   * A `dblclick` does not always reach the node it landed on: pointer capture
   * (taken for the drag the first press might have become) retargets the
   * compatibility mouse events, and a node whose graphic is a picture has no
   * painted outline of its own to be the event target. Both used to end here,
   * so double-clicking an icon to rename it dropped a stray process box on top
   * of it instead of opening its editor. Hit-test first and edit whatever is
   * actually under the pointer.
   *
   * The same retargeting hides the canvas's own chrome — a page-resize band, a
   * quick-add ghost, a spacing grip — behind the SVG root, and there the
   * hit-test finds nothing, so the double-click used to drop an empty shape on
   * the chrome instead. `surfacePress.ts` records what the two presses actually
   * landed on; nothing is *created* unless both of them were on background.
   */
  const onSurfaceDouble = (e: React.MouseEvent) => {
    const p = toDoc(e);
    const hit = hitNode(nodes, p);
    if (hit && !TF.isNodeLocked(hit, doc.layers)) { st.setEditingText(hit.id); return; }
    if (!doubleOnBackground(presses.current)) return;
    setQuickInsert({
      screenX: e.clientX,
      screenY: e.clientY,
      docPoint: snapPoint(p, gridSize, snap),
    });
  };

  // ── edge: alt-click inserts a waypoint ────────────────────────
  const onEdgeDown = (e: React.PointerEvent, id: ID) => {
    if (e.button === 2) return;
    e.stopPropagation();
    const edge = doc.edges[id];
    if (e.altKey && edge) {
      const { points } = routeEdge(edge, doc.nodes, { obstacles: nodes, avoid: avoidObstacles, edges });
      const p = toDoc(e);
      const near = nearestOnPath(points, p);
      st.mutate('Add waypoint', (d) => {
        const wp = d.edges[id].waypoints ?? [];
        wp.splice(Math.max(0, near.index - 1), 0, near.point);
        d.edges[id].waypoints = wp;
      });
      st.select({ nodes: [], edges: [id] });
      return;
    }
    st.select({ nodes: [], edges: [id] }, e.shiftKey);
  };

  // ── context menus ─────────────────────────────────────────────
  const ctxNode = (e: React.MouseEvent, id: ID) => {
    e.preventDefault(); e.stopPropagation();
    if (!selNodes.has(id)) st.select({ nodes: [id], edges: [] });
    menu.openFor('node', e.clientX, e.clientY, { id, at: toDoc(e) });
  };
  const ctxEdge = (e: React.MouseEvent, id: ID) => {
    e.preventDefault(); e.stopPropagation();
    if (!selEdges.has(id)) st.select({ nodes: [], edges: [id] });
    menu.openFor('edge', e.clientX, e.clientY, { id, at: toDoc(e) });
  };
  const ctxSurface = (e: React.MouseEvent) => {
    e.preventDefault();
    menu.openFor('canvas', e.clientX, e.clientY, { at: toDoc(e) });
  };

  // ── palette drag & drop ───────────────────────────────────────
  /**
   * Dropping a shape ONTO a connector splits that connector in two and wires
   * the shape in between. The probe runs on drag-over as well, so the target
   * connector is lit before the pointer is released — a silent rewire would be
   * far worse than a missed one.
   */
  const onDragOverCanvas = (e: React.DragEvent) => {
    e.preventDefault();
    if (!e.dataTransfer.types.includes('application/x-shape')) { setDropEdge(null); setDropIcon(null); return; }
    const p = toDoc(e);
    // An icon dragged over a node that already carries a picture repaints that
    // node rather than adding one. Lit on drag-over for the same reason the
    // connector split is: a silent repaint would be worse than a missed one.
    if (e.dataTransfer.types.includes(ICON_DND_TYPE)) {
      const over = hitNode(nodes, p);
      const target = iconDropTarget(over) ? over!.id : null;
      setDropIcon((cur) => (cur === target ? cur : target));
      if (target) { setDropEdge(null); return; }
    } else if (dropIcon) {
      setDropIcon(null);
    }
    const hit = edgeAtPoint(doc, p, EDGE_DROP_TOL / view.zoom, avoidObstacles);
    setDropEdge((cur) => (cur?.edge === hit?.edge ? cur : hit));
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const kind = e.dataTransfer.getData('application/x-shape') as ShapeKind;
    const iconId = e.dataTransfer.getData(ICON_DND_TYPE);
    setDropEdge(null);
    setDropIcon(null);
    if (!kind) return;
    const p = toDoc(e);

    // ── drop an icon onto a node that has one: repaint it, keep everything else
    if (iconId) {
      const over = hitNode(nodes, p);
      if (iconDropTarget(over)) {
        // the armed init carries the glyph the palette is dragging, including
        // an Iconify one that exists nowhere else; the catalogue is the
        // fallback for a drag that armed nothing
        const armed = peekNodeInit();
        const src = armed?.image?.src;
        const name = armed?.image?.alt ?? armed?.text ?? findIcon(iconId)?.name ?? iconId;
        const entry = src
          ? { id: iconId, name, svg: '' }
          : (() => { const c = findIcon(iconId); return c ? { id: c.id, name: c.name, svg: c.svg } : null; })();
        if (entry) {
          const n = src
            ? replaceIconSrcOnNodes([over!.id], { id: iconId, name, src })
            : replaceIconOnNodes([over!.id], entry);
          st.armNodeInit(null);
          if (n) {
            st.select({ nodes: [over!.id], edges: [] });
            useUI.getState().notify(`Replaced the icon on “${over!.text || over!.id}” with ${name}`);
            return;
          }
        }
      }
    }

    const hit = edgeAtPoint(doc, p, EDGE_DROP_TOL / view.zoom, avoidObstacles);
    if (hit) {
      // land on the route, not under the cursor: the shape should look like it
      // was threaded onto the line it split
      const silent = Boolean(peekNodeInit()?.silent);
      const id = dropOnEdge(hit.edge, kind, snapPoint(hit.point, snapStep, snap));
      if (id) { if (!silent) st.setEditingText(id); return; }
    }
    const id = st.addNode(kind, snapPoint(p, snapStep, snap));
    st.select({ nodes: [id], edges: [] });
    st.setEditingText(id);
  };

  // ── keyboard ──────────────────────────────────────────────────
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (useUI.getState().dialog) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) return;
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? st.redo() : st.undo(); return; }
      if (meta && e.key.toLowerCase() === 'y') { e.preventDefault(); st.redo(); return; }
      if (meta && e.key.toLowerCase() === 'a') { e.preventDefault(); st.selectAll(); return; }
      if (meta && e.key.toLowerCase() === 'd') { e.preventDefault(); st.duplicateSelection(); return; }
      if (meta && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (e.shiftKey) st.ungroupSelection(); else st.groupSelection();
        return;
      }
      if (meta && e.key.toLowerCase() === 'l') { e.preventDefault(); st.toggleLockSelection(); return; }
      if (meta && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); st.toggleHideSelection(); return; }
      // Shift+B cycles the canvas ground: dot grid → line grid → plain.
      if (!meta && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        cycleCanvasBackground();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        void deleteSelectionWithChoice();
        return;
      }
      if (e.key === 'Escape') { st.clearSel(); st.setTool('select'); st.setConnect(null); return; }
      if (e.key === '/' && !meta && !e.altKey) {
        e.preventDefault();
        setQuickInsert({
          docPoint: { x: doc.width / 2, y: doc.height / 2 },
          screenX: window.innerWidth / 2,
          screenY: window.innerHeight / 2,
        });
        return;
      }
      if (e.key === 'Enter' && sel.nodes.length === 1) { e.preventDefault(); st.setEditingText(sel.nodes[0]); return; }
      const step = e.shiftKey ? 10 : 1;
      const nudge: Record<string, Vec> = {
        ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 },
        ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step },
      };
      // Alt+Arrow is the keyboard twin of the "+" ghosts: grow the diagram
      // one connected shape at a time without reaching for the mouse.
      const QUICK: Record<string, Dir> = {
        ArrowLeft: 'w', ArrowRight: 'e', ArrowUp: 'n', ArrowDown: 's',
      };
      if (e.altKey && !meta && QUICK[e.key] && sel.nodes.length === 1) {
        e.preventDefault();
        quickAdd(sel.nodes[0], QUICK[e.key]);
        return;
      }
      if (nudge[e.key] && sel.nodes.length) {
        e.preventDefault();
        const d = nudge[e.key];
        const roots = TF.topLevelSelection(st.doc.nodes, sel.nodes)
          .filter((i) => !TF.isNodeLocked(st.doc.nodes[i], st.doc.layers));
        const ids = TF.expandSelection(st.doc.nodes, roots);
        if (!ids.length) return;
        st.mutateQuiet((doc2) => {
          ids.forEach((i) => { if (doc2.nodes[i]) { doc2.nodes[i].x += d.x; doc2.nodes[i].y += d.y; } });
          translateWaypoints(doc2.edges, ids, d.x, d.y);
        });
        st.autoFitAncestors(roots);
        st.commit('Nudge');
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [st, sel.nodes]);

  /**
   * Hold-Space to pan — the gesture every other canvas app has.
   *
   * The listeners are on `window` in the capture phase so the keystroke never
   * reaches the page's scroller, and a `blur`/`visibilitychange` release is
   * what keeps alt-tabbing (where the keyup is delivered to somebody else)
   * from stranding the canvas in pan mode. All of the decision-making is in
   * `spacePan.ts`; this is only the plumbing.
   */
  const spacePan = useRef<SpacePanState>(SPACE_PAN_IDLE);
  useEffect(() => {
    const apply = (r: SpacePanResult, e?: Event) => {
      spacePan.current = r.state;
      if (r.preventDefault) e?.preventDefault();
      if (r.setTool) useEditor.getState().setTool(r.setTool);
    };
    const down = (e: KeyboardEvent) =>
      apply(spacePanDown(spacePan.current, e, useEditor.getState().tool), e);
    const up = (e: KeyboardEvent) => apply(spacePanUp(spacePan.current, e), e);
    const cancel = () => apply(spacePanCancel(spacePan.current));
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
      cancel();
    };
  }, []);

  /**
   * The zoom the screen-sized chrome (handles, ports, previews) is drawn for.
   * It follows the view once the view has been still for a moment: re-sizing
   * those elements on every step of a zoom is a layout per frame, and with it
   * a re-layout of every label (see the camera below). Mid-gesture they simply
   * scale with the drawing.
   */
  const [chromeZoom, setChromeZoom] = useState(view.zoom);
  useEffect(() => {
    if (chromeZoom === view.zoom) return;
    const t = window.setTimeout(() => setChromeZoom(view.zoom), VIEW_SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [view.zoom, chromeZoom]);

  // ── ports shown on hover / selection ──────────────────────────
  const portOwner = hoverNode ?? (sel.nodes.length === 1 ? sel.nodes[0] : null);
  const portTarget = portOwner && !editingText &&
    (mode.t === 'idle' || mode.t === 'connect') ? doc.nodes[portOwner] : null;

  const bg = doc.theme.canvasBg;
  // The sheet is the page every export paints (`exportSvg`: `theme.canvasBg`), and every ink on
  // it — labels outside their shape, connector chips, notes, chart text — is chosen against that
  // colour. Painted white here, a dark-themed document showed its light chart text on white
  // while editing and dark-ground text nowhere it was meant to be.
  const sheet = isHex(bg) ? bg : '#FFFFFF';
  const sheetEdge = luminance(sheet) < 0.18 ? mix(sheet, '#FFFFFF', 0.16) : '#DCE4EC';

  /**
   * The ground. `showGrid` stays the master on/off (the G key and the View
   * menu both drive it); `doc.canvasBackground` picks which grid that is, and
   * travels with the document. The pattern is stated in VIEWPORT pixels and
   * offset by the pan, not drawn inside the zoom transform: that is what lets
   * the pitch adapt to the zoom and the dots land on whole device pixels
   * instead of being resampled into grey mush.
   */
  const background: CanvasBackground = !showGrid
    ? 'plain'
    : isCanvasBackground(doc.canvasBackground) ? doc.canvasBackground : DEFAULT_CANVAS_BACKGROUND;
  const grid = background === 'plain' ? null : gridGeometry(background, gridSize, view, dpr);
  const ink = gridInk(darkCanvas);
  const gridStyle = (() => {
    if (!grid) return undefined;
    const baseCss = gridCss(background as 'dots' | 'lines', grid, ink, dpr);
    const exactPitch = grid.pitch * view.zoom;
    const exactPhaseX = ((view.x % exactPitch) + exactPitch) % exactPitch;
    const exactPhaseY = ((view.y % exactPitch) + exactPitch) % exactPitch;
    const exactPos = background === 'dots'
      ? `${exactPhaseX - grid.radiusPx}px ${exactPhaseY - grid.radiusPx}px`
      : `${exactPhaseX - 0.5}px ${exactPhaseY - 0.5}px, ${exactPhaseX - 0.5}px ${exactPhaseY - 0.5}px`;
    return {
      ...baseCss,
      backgroundSize: `${exactPitch}px ${exactPitch}px`,
      backgroundPosition: exactPos,
    };
  })();
  // The page chrome's title bar. `HOUSE_TITLE_BAR` is the same navy this file
  // used to hard-code and `titleBarInks` returns the same white/cyan/steel for
  // it, so a document with no `titleBar` renders exactly as before — and any
  // other paint renders identically here and in `exportSvg`.
  const bar = doc.titleBar ?? HOUSE_TITLE_BAR;
  // `titleBarInks` samples the gradient 33 times per candidate, so it is
  // memoised on the paint rather than run on every pointer move
  const barInk = useMemo(() => titleBarInks(bar), [bar]);
  const camera = cameraTransform(view);

  // The document layers are memoised, so what they are handed must not change
  // identity on a render that changed nothing in the document: each handler
  // is a stable trampoline into the latest closure.
  const live = useRef<LayerHandlers>(null!);
  live.current = {
    onNodeDown, onNodeDouble, ctxNode, hoverOn, hoverOff, onEdgeDown, onEdgeDouble, ctxEdge,
    edgeEnter: (id) => st.setHover(null, id),
    edgeLeave: () => st.setHover(null, null),
  };
  const layerHandlers = useMemo<LayerHandlers>(() => ({
    onNodeDown: (e, id) => live.current.onNodeDown(e, id),
    onNodeDouble: (e, id) => live.current.onNodeDouble(e, id),
    ctxNode: (e, id) => live.current.ctxNode(e, id),
    hoverOn: (id) => live.current.hoverOn(id),
    hoverOff: () => live.current.hoverOff(),
    onEdgeDown: (e, id) => live.current.onEdgeDown(e, id),
    onEdgeDouble: (e, id) => live.current.onEdgeDouble(e, id),
    ctxEdge: (e, id) => live.current.ctxEdge(e, id),
    edgeEnter: (id) => live.current.edgeEnter(id),
    edgeLeave: () => live.current.edgeLeave(),
  }), []);

  return (
    <div ref={wrapRef} className="dg-canvas-wrap"
         onDragStart={noNativeDrag}
         onDragOver={onDragOverCanvas} onDragLeave={() => setDropEdge(null)} onDrop={onDrop}>
      <div
        ref={svgRef}
        className="dg-svg"
        onWheel={onWheel}
        onPointerDownCapture={() => { presses.current = pressed(presses.current); }}
        onPointerDown={onSurfaceDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={onUp}
        onPointerCancel={onCancel}
        onDoubleClick={onSurfaceDouble}
        onContextMenu={ctxSurface}
        style={{ background: bg,
                 // an in-flight pan is a CLOSED hand whether it came from the
                 // pan tool, hold-Space, the middle button or Alt-drag
                 cursor: mode.t === 'pan' ? 'grabbing' : tool === 'pan' ? 'grab' : 'default' }}
      >
        <svg className="dg-ground">
        <defs>
          <filter id="dgShadow" x="-25%" y="-25%" width="150%" height="160%">
            <feDropShadow dx="0" dy="3" stdDeviation="4" floodColor="#0B1F3A" floodOpacity="0.13" />
          </filter>
          <linearGradient id="dgBanner" x1="0" y1="0" x2="1" y2="0.5">
            {titleBarStops(bar).map(([off, c]) => (
              <stop key={off} offset={`${off * 100}%`} stopColor={c} />
            ))}
          </linearGradient>
          <MarkerDefs markers={markers} />
        </defs>
        </svg>

        {/* The page sheet is painted first and the ground over it, so the
            lattice runs edge to edge the way n8n's does instead of stopping at
            the sheet's border. The ground is a CSS background in viewport
            pixels, so following the view repaints it without laying anything
            out; it has no pointer events and lives outside the export path. */}
        <div className="dg-camera" style={{ transform: camera }}>
          <svg className="dg-scene" width={1} height={1}>
            <rect x={0} y={0} width={doc.width} height={doc.height}
                  fill={sheet} stroke={sheetEdge} strokeWidth={1}
                  style={{ filter: 'drop-shadow(0 6px 24px rgba(15, 23, 42, 0.08))' }} />
          </svg>
        </div>
        {grid && (
          <div className="dg-grid" data-canvas-background={background} style={gridStyle} />
        )}

        {/* The camera is a CSS transform on an HTML box. A zoom or pan step
            then changes that one property and nothing else in the document,
            which Chrome applies without laying anything out — as an SVG
            `transform`, every label on the chart was re-laid-out for the new
            scale on every step, ~25 ms a frame on PHM. Everything stated in
            screen pixels (handles, ports, previews) is drawn for `chromeZoom`,
            which follows the view once it settles, for the same reason. */}
        <div className="dg-camera" style={{ transform: camera }}>
          <svg className="dg-scene" width={1} height={1} data-scene="drawing" data-gesturing={gesture ? 'true' : undefined}>
            {doc.banner && (() => {
              const startEdit = (field: 'kicker' | 'title' | 'badge', val: string, e: React.SyntheticEvent): void => {
                if (presenting) return;
                e.stopPropagation();
                setBannerDraft(val);
                setBannerEdit(field);
              };
              const hitW = Math.max(240, doc.width - 260);
              return (
                <g>
                  <rect x={0} y={0} width={doc.width} height={92} fill="url(#dgBanner)" style={{ pointerEvents: 'none' }} />
                  {(doc.kicker || !presenting) && bannerEdit !== 'kicker' ? (
                    <g
                      style={{ cursor: presenting ? 'default' : 'text', pointerEvents: presenting ? 'none' : 'auto' }}
                      onPointerDown={(e) => { if (!presenting && e.button === 0) e.stopPropagation(); }}
                      onClick={(e) => startEdit('kicker', doc.kicker ?? '', e)}
                      onDoubleClick={(e) => startEdit('kicker', doc.kicker ?? '', e)}
                    >
                      <rect x={28} y={12} width={hitW} height={30} fill="transparent" />
                      <text
                        x={34} y={36} fontSize={13} fontWeight={700}
                        fill={barInk.kicker}
                        opacity={doc.kicker ? 1 : 0.5}
                        letterSpacing={2.4} fontFamily="Inter, sans-serif"
                      >
                        {(doc.kicker || 'ADD KICKER').toUpperCase()}
                      </text>
                    </g>
                  ) : null}
                  {bannerEdit !== 'title' ? (
                    <g
                      style={{ cursor: presenting ? 'default' : 'text', pointerEvents: presenting ? 'none' : 'auto' }}
                      onPointerDown={(e) => { if (!presenting && e.button === 0) e.stopPropagation(); }}
                      onClick={(e) => startEdit('title', doc.title ?? '', e)}
                      onDoubleClick={(e) => startEdit('title', doc.title ?? '', e)}
                    >
                      <rect x={28} y={42} width={hitW} height={40} fill="transparent" />
                      <text
                        x={34} y={70} fontSize={27} fontWeight={700} fill={barInk.title}
                        fontFamily="Inter Display, Inter, sans-serif"
                      >
                        {doc.title}
                      </text>
                    </g>
                  ) : null}
                  {(doc.badge || !presenting) && bannerEdit !== 'badge' ? (
                    <g
                      style={{ cursor: presenting ? 'default' : 'text', pointerEvents: presenting ? 'none' : 'auto' }}
                      onPointerDown={(e) => { if (!presenting && e.button === 0) e.stopPropagation(); }}
                      onClick={(e) => startEdit('badge', doc.badge ?? '', e)}
                      onDoubleClick={(e) => startEdit('badge', doc.badge ?? '', e)}
                    >
                      <rect x={Math.max(0, doc.width - 220)} y={24} width={196} height={44} fill="transparent" />
                      <text
                        x={doc.width - 34} y={50} textAnchor="end" fontSize={11} fontWeight={700}
                        fill={barInk.badge} opacity={doc.badge ? 1 : 0.45}
                        letterSpacing={1.3} fontFamily="Inter, sans-serif"
                      >
                        {doc.badge || 'ADD BADGE'}
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })()}

            <DocumentLayers
              theme={doc.theme} nodes={nodes} geometry={geometry} jumps={showJumps}
              docFlow={presenting && presentStep !== null ? (doc.flow ?? 'comet') : doc.flow} flowMode={doc.flowMode} doc={doc}
              flowStep={presenting ? presentStep : null}
              edgesUnder={edgesUnder} edgesOver={edgesOver} labelledEdges={labelledEdges}
              groundAt={groundAt}
              selNodes={selNodes} selEdges={selEdges} hoverNode={hoverNode} hoverEdge={hoverEdge}
              editingText={editingText} on={layerHandlers}
            />

            {/* notes and badges: markers on their anchors, the side-notes panel */}
            <NotesLayer doc={doc} geometry={geometry} />

            {(!presenting || doc.note) && (() => {
              const footerW = Math.max(160, doc.width - 68);
              const footerLines = doc.note ? wrapText(doc.note, footerW, 11.5, 400) : [];
              const lineCount = Math.max(1, footerLines.length);
              const y0 = doc.height - 24 - (lineCount - 1) * 16;
              return (
                <g>
                  <line x1={34} y1={y0 - 18} x2={doc.width - 34} y2={y0 - 18}
                        stroke="#E2E8F0" style={{ pointerEvents: 'none' }} />
                  {bannerEdit !== 'footer' ? (
                    <g
                      style={{ cursor: presenting ? 'default' : 'text', pointerEvents: presenting ? 'none' : 'auto' }}
                      onPointerDown={(e) => { if (!presenting && e.button === 0) e.stopPropagation(); }}
                      onClick={(e) => {
                        if (presenting) return;
                        e.stopPropagation();
                        setBannerDraft(doc.note ?? '');
                        setBannerEdit('footer');
                      }}
                    >
                      <rect x={34} y={y0 - 14} width={footerW} height={lineCount * 16 + 8} fill="transparent" />
                      {footerLines.length > 0 ? footerLines.map((ln, i) => (
                        <text key={i} x={34} y={y0 + i * 16} fontSize={11.5} fill="#64748B"
                              fontFamily="Inter, sans-serif">{ln}</text>
                      )) : Object.keys(doc.nodes).length > 0 ? (
                        <text x={34} y={y0} fontSize={11.5} fill="#94A3B8" opacity={0.75}
                              fontFamily="Inter, sans-serif">Click to add footer note…</text>
                      ) : null}
                    </g>
                  ) : null}
                </g>
              );
            })()}
          </svg>

          <svg className="dg-scene" width={1} height={1}>

            {/* connector handles render above the nodes so node hit areas
                cannot swallow an endpoint sitting on a node border */}
            {sel.edges.map((id) => doc.edges[id] ? (
              <EdgeHandles
                key={'h' + id} edge={doc.edges[id]} nodes={doc.nodes}
                obstacles={nodes} avoid={avoidObstacles} allEdges={edges} zoom={chromeZoom} theme={doc.theme}
                routed={geometry.routed.get(id)} spot={geometry.spots.get(id)}
                toDoc={toDoc}
                onWaypointDown={onWaypointDown} onSegmentDown={onSegmentDown}
                onEndpointDown={onEndpointDown} onLabelDown={onLabelDown}
                onContextMenu={ctxEdge}
              />
            ) : null)}

            {listOverlays('canvas').map((o) => (
              <g key={o.id} data-overlay={o.id}>{o.render()}</g>
            ))}

            {/* a palette shape is hovering over this connector: releasing here
                splits it and wires the shape in between */}
            {/* an icon is hovering over a node that already has one: releasing
                here repaints that node and keeps everything else it has */}
            {dropIcon && doc.nodes[dropIcon] && (
              <g style={{ pointerEvents: 'none' }} data-drop-icon={dropIcon}>
                <rect
                  x={doc.nodes[dropIcon].x - 3 / chromeZoom}
                  y={doc.nodes[dropIcon].y - 3 / chromeZoom}
                  width={doc.nodes[dropIcon].w + 6 / chromeZoom}
                  height={doc.nodes[dropIcon].h + 6 / chromeZoom}
                  rx={10 / chromeZoom}
                  fill="#2C7BE5" fillOpacity={0.1}
                  stroke="#2C7BE5" strokeWidth={2 / chromeZoom}
                  strokeDasharray={`${6 / chromeZoom} ${4 / chromeZoom}`}
                />
              </g>
            )}

            {dropEdge && doc.edges[dropEdge.edge] && (
              <g style={{ pointerEvents: 'none' }} data-drop-edge={dropEdge.edge}>
                <path d={routeEdge(doc.edges[dropEdge.edge], doc.nodes,
                                   { obstacles: nodes, avoid: avoidObstacles, edges }).d}
                      fill="none" stroke="#2C7BE5" strokeWidth={6 / chromeZoom}
                      strokeOpacity={0.28} strokeLinecap="round" strokeLinejoin="round" />
                <circle cx={dropEdge.point.x} cy={dropEdge.point.y} r={9 / chromeZoom}
                        fill="#2C7BE5" fillOpacity={0.22} stroke="#2C7BE5"
                        strokeWidth={1.6 / chromeZoom} />
                <path d={`M${dropEdge.point.x - 4 / chromeZoom},${dropEdge.point.y} h${8 / chromeZoom}`
                         + ` M${dropEdge.point.x},${dropEdge.point.y - 4 / chromeZoom} v${8 / chromeZoom}`}
                      stroke="#2C7BE5" strokeWidth={1.8 / chromeZoom} strokeLinecap="round" />
              </g>
            )}


            {/* ── overlays ─────────────────────────────────────── */}
            {guides.map((g, i) => (
              <line key={i}
                x1={g.axis === 'x' ? g.at : g.from} y1={g.axis === 'x' ? g.from : g.at}
                x2={g.axis === 'x' ? g.at : g.to}   y2={g.axis === 'x' ? g.to : g.at}
                stroke="#F0347F" strokeWidth={1 / chromeZoom} strokeDasharray="4 3"
                style={{ pointerEvents: 'none' }} />
            ))}

            {/* Connection ports on hover. `portPoint` returns a point on the
                shape's real outline in document space — rotation included — so
                the dots sit on a diamond's faces instead of floating in the
                empty corners of its bounding box, and this group must NOT
                re-apply the node's rotation. */}
            {portTarget && !TF.isNodeLocked(portTarget, doc.layers) && (() => {
              /**
               * Reported as "it only shows 4 connectors". Eight are drawn; four
               * were unreachable.
               *
               * Each port had a transparent hit disc of a flat `14 / zoom` doc
               * units — a constant 28 px on screen — and the disc and its dot
               * were emitted together, per side, in `PORT_SIDES` order. So every
               * side's disc painted over the dots of the sides before it. The
               * spacing between adjacent ports is half the node's shorter edge
               * (42 units on a default 190x84 `process`), which the discs exceed
               * below about 67% zoom: at 50% they are 56 units wide against a
               * 42-unit pitch, and at 18% they blanket the shape entirely.
               *
               * Two changes. The discs are now one group *under* all eight dots,
               * so paint order can no longer decide which port you get. And the
               * radius is clamped to a fraction of the real pitch, so discs never
               * overlap at any zoom — small targets on a small shape are honest,
               * silently swallowed ones are not.
               */
              const { hit: hitR, dot: dotR, active: liveR } =
                portHandleSizes(portTarget.w, portTarget.h, chromeZoom, coarse ? PORT_HIT_TOUCH_PX : PORT_HIT_PX);
              const pts = PORT_SIDES.map((side) => ({
                side, p: portPoint(portTarget, side),
                active: portHint?.node === portTarget.id && portHint.port === side,
              }));
              return (
                <>
                  <g>
                    {pts.map(({ side, p }) => (
                      <circle key={side} cx={p.x} cy={p.y} r={hitR} fill="transparent"
                              style={{ cursor: 'crosshair' }}
                              onPointerEnter={() => { hoverOn(portTarget.id); setPortHint({ node: portTarget.id, port: side }); }}
                              onPointerLeave={() => { setPortHint(null); hoverOff(); }}
                              onPointerDown={(e) => onPortDown(e, portTarget.id, side)} />
                    ))}
                  </g>
                  <g style={{ pointerEvents: 'none' }}>
                    {pts.map(({ side, p, active }) => (
                      <circle key={side} cx={p.x} cy={p.y} r={active ? liveR : dotR}
                              fill={active ? '#2C7BE5' : '#fff'} stroke="#2C7BE5"
                              strokeWidth={1.6 / chromeZoom} />
                    ))}
                  </g>
                </>
              );
            })()}

            {/* live connection preview */}
            {connect && (() => {
              const from = doc.nodes[connect.fromNode];
              if (!from) return null;
              const a = portPoint(from, connect.fromPort);
              const b = connect.overNode
                ? portPoint(doc.nodes[connect.overNode], connect.overPort ?? bestSide(doc.nodes[connect.overNode], a))
                : connect.to;
              const mx = (a.x + b.x) / 2;
              return (
                <g style={{ pointerEvents: 'none' }}>
                  <path d={`M${a.x},${a.y} L${mx},${a.y} L${mx},${b.y} L${b.x},${b.y}`}
                        fill="none" stroke="#2C7BE5" strokeWidth={2 / chromeZoom}
                        strokeDasharray="6 4" />
                  <circle cx={b.x} cy={b.y} r={5 / chromeZoom} fill="#2C7BE5" />
                  {!connect.overNode && (
                    <g>
                      <rect x={b.x + 12 / chromeZoom} y={b.y - 10 / chromeZoom}
                            width={150 / chromeZoom} height={20 / chromeZoom} rx={4 / chromeZoom}
                            fill="#0E1420" opacity={0.9} />
                      <text x={b.x + 20 / chromeZoom} y={b.y + 4 / chromeZoom}
                            fontSize={11 / chromeZoom} fill="#BFD9EC" fontFamily="Inter, sans-serif">
                        release to create node
                      </text>
                    </g>
                  )}
                </g>
              );
            })()}

            {/* endpoint re-attach preview */}
            {endpoint && (() => {
              const e = doc.edges[endpoint.edge];
              if (!e) return null;
              const target = endpoint.overNode
                ? portPoint(doc.nodes[endpoint.overNode],
                            endpoint.overPort ?? bestSide(doc.nodes[endpoint.overNode], endpoint.to))
                : endpoint.to;
              return (
                <g style={{ pointerEvents: 'none' }}>
                  <circle cx={target.x} cy={target.y} r={7 / chromeZoom}
                          fill="none" stroke="#2C7BE5" strokeWidth={2 / chromeZoom} />
                  <circle cx={target.x} cy={target.y} r={3 / chromeZoom} fill="#2C7BE5" />
                  {endpoint.overNode && (() => {
                    const n = doc.nodes[endpoint.overNode];
                    return <rect x={n.x - 3} y={n.y - 3} width={n.w + 6} height={n.h + 6}
                                 rx={8} fill="none" stroke="#2C7BE5"
                                 strokeWidth={1.5 / chromeZoom} strokeDasharray="5 3" />;
                  })()}
                </g>
              );
            })()}

            {/* prospective container while dragging */}
            {mode.t === 'move' && mode.dropParent && doc.nodes[mode.dropParent] && (
              <DropTargetHighlight node={doc.nodes[mode.dropParent]} zoom={chromeZoom} />
            )}

            {/* why this node will not move */}
            {hoverNode && doc.nodes[hoverNode] && lockedOf(hoverNode) && mode.t === 'idle' && (
              <LockedHint node={doc.nodes[hoverNode]} zoom={chromeZoom} />
            )}

            {/* selection frame: 8 scale handles + rotate grip */}
            {selectionFrame && (
              <TransformOverlay
                box={selectionFrame.box}
                zoom={chromeZoom}
                count={selectionFrame.count}
                locked={selectionFrame.locked}
                frameRotation={selectionFrame.rotation}
                rotating={mode.t === 'rotate' ? { angle: mode.angle, snapped: mode.snapped } : null}
                onHandleDown={onHandleDown}
                onRotateDown={onRotateDown}
                touch={coarse}
              />
            )}

            {mode.t === 'marquee' && (
              <rect
                x={Math.min(mode.a.x, mode.b.x)} y={Math.min(mode.a.y, mode.b.y)}
                width={Math.abs(mode.b.x - mode.a.x)} height={Math.abs(mode.b.y - mode.a.y)}
                fill="#2C7BE5" fillOpacity={0.08} stroke="#2C7BE5"
                strokeWidth={1 / chromeZoom} strokeDasharray="4 3"
                style={{ pointerEvents: 'none' }} />
            )}

            {/* direct canvas resize handles rendered above drawing & selection */}
            <g data-page-resize="">
              <rect
                x={doc.width - 5 / chromeZoom} y={doc.height * 0.35}
                width={10 / chromeZoom} height={Math.max(28, doc.height * 0.3)}
                fill="transparent" stroke="none" style={{ cursor: 'ew-resize' }}
                onPointerDown={(e) => onPageResizeDown(e, 'width')}
              />
              <rect
                x={doc.width * 0.35} y={doc.height - 5 / chromeZoom}
                width={Math.max(28, doc.width * 0.3)} height={10 / chromeZoom}
                fill="transparent" stroke="none" style={{ cursor: 'ns-resize' }}
                onPointerDown={(e) => onPageResizeDown(e, 'height')}
              />
              <rect
                x={doc.width - 14 / chromeZoom} y={doc.height - 14 / chromeZoom}
                width={28 / chromeZoom} height={28 / chromeZoom}
                fill="#fff" stroke="#2C7BE5" strokeWidth={1.5 / chromeZoom}
                style={{ cursor: 'nwse-resize' }}
                onPointerDown={(e) => onPageResizeDown(e, 'both')}
              />
            </g>
          </svg>
        </div>
      </div>

      <FloatingToolbar />
      <EmptyCanvasState
        hasQuickInsert={!!quickInsert}
        onStartDrawing={() => setQuickInsert({
          docPoint: { x: doc.width / 2, y: doc.height / 2 },
          screenX: window.innerWidth / 2,
          screenY: window.innerHeight / 2,
        })}
      />

      {bannerEdit && !presenting && (() => {
        const z = view.zoom;
        const footerW = Math.max(160, doc.width - 68);
        const footerLines = doc.note ? wrapText(doc.note, footerW, 11.5, 400) : [];
        const lineCount = Math.max(1, footerLines.length);
        const fy0 = doc.height - 24 - (lineCount - 1) * 16;
        const commit = (): void => {
          const mode = bannerEdit;
          const next = bannerDraft.trim();
          setBannerEdit(null);
          if (mode === 'kicker') {
            if ((next || undefined) === doc.kicker) return;
            st.mutate('Edit kicker', (d) => { d.kicker = next || undefined; });
          } else if (mode === 'badge') {
            if ((next || undefined) === doc.badge) return;
            st.mutate('Edit badge', (d) => { d.badge = next || undefined; });
          } else if (mode === 'title') {
            if (!next || next === doc.title) return;
            st.mutate('Edit title', (d) => { d.title = next; });
          } else {
            if ((next || undefined) === doc.note) return;
            st.mutate('Footer note', (d) => { d.note = next || undefined; });
          }
        };
        if (bannerEdit === 'footer') {
          return (
            <textarea
              autoFocus
              value={bannerDraft}
              placeholder="Add footer note…"
              onChange={(e) => setBannerDraft(e.target.value)}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur(); }
                else if (e.key === 'Escape') setBannerEdit(null);
              }}
              onBlur={commit}
              style={{
                position: 'absolute', zIndex: 30, resize: 'none', boxSizing: 'border-box',
                left: view.x + 30 * z, top: view.y + (fy0 - 14) * z,
                width: (footerW + 8) * z, height: Math.max(36, (lineCount * 16 + 16) * z),
                background: 'rgba(255,255,255,0.96)', color: '#334155',
                border: '1.5px solid #2C7BE5', borderRadius: 4, padding: `${4 * z}px ${6 * z}px`,
                fontSize: 11.5 * z, lineHeight: `${16 * z}px`, fontFamily: 'Inter, sans-serif', outline: 'none',
              }}
            />
          );
        }
        const isKicker = bannerEdit === 'kicker';
        const isBadge = bannerEdit === 'badge';
        return (
          <input
            autoFocus
            value={bannerDraft}
            placeholder={isKicker ? 'KICKER' : isBadge ? 'BADGE' : 'Diagram title'}
            onChange={(e) => setBannerDraft(e.target.value)}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') setBannerEdit(null);
            }}
            onBlur={commit}
            style={{
              position: 'absolute', zIndex: 30, boxSizing: 'border-box',
              left: isBadge ? view.x + Math.max(0, doc.width - 220) * z : view.x + 30 * z,
              top: view.y + (isKicker ? 14 : isBadge ? 34 : 42) * z,
              width: (isBadge ? 190 : Math.max(220, doc.width - 260)) * z,
              height: (isKicker || isBadge ? 26 : 36) * z,
              background: 'rgba(15,23,42,0.85)', color: '#fff',
              border: '1.5px solid #60A5FA', borderRadius: 4, padding: `0 ${6 * z}px`,
              fontSize: (isKicker ? 13 : isBadge ? 11 : 24) * z, fontWeight: 700,
              letterSpacing: isKicker ? `${2.4 * z}px` : isBadge ? `${1.3 * z}px` : undefined,
              textTransform: isKicker ? 'uppercase' : undefined,
              textAlign: isBadge ? 'right' : 'left',
              fontFamily: isKicker || isBadge ? 'Inter, sans-serif' : 'Inter Display, Inter, sans-serif',
              outline: 'none',
            }}
          />
        );
      })()}

      {editingText && doc.nodes[editingText] && (
        <TextEditor
          node={doc.nodes[editingText]}
          view={view}
          style={resolveNodeStyle(doc.nodes[editingText], doc.theme)}
          onCommit={(text, body) => {
            st.updateNode(editingText, { text, body }, 'Edit text');
            // The editor flushes its draft on unmount, and the commonest reason
            // it unmounted is that this node went away — so it may not be here.
            const n = doc.nodes[editingText];
            // first time a blank node gets text, infer a better shape
            if (n && !n.text && text && n.kind === 'process') {
              const k = inferShape(text);
              if (k !== 'process') st.morphNode(editingText, k);
            }
            st.setEditingText(null);
          }}
          onCancel={() => st.setEditingText(null)}
        />
      )}
      {quickInsert && (
        <QuickInsertPopover state={quickInsert} onClose={() => setQuickInsert(null)} />
      )}
    </div>
  );
}

// ── the document ────────────────────────────────────────────────
interface LayerHandlers {
  onNodeDown: (e: React.PointerEvent, id: ID) => void;
  onNodeDouble: (e: React.MouseEvent, id: ID) => void;
  ctxNode: (e: React.MouseEvent, id: ID) => void;
  hoverOn: (id: ID) => void;
  hoverOff: () => void;
  onEdgeDown: (e: React.PointerEvent, id: ID) => void;
  onEdgeDouble: (e: React.MouseEvent, id: ID) => void;
  ctxEdge: (e: React.MouseEvent, id: ID) => void;
  edgeEnter: (id: ID) => void;
  edgeLeave: () => void;
}

/** A connector with no hops still needs a stable empty set to stay memoised. */
const NO_CROSSINGS: Vec[][] = [];

/**
 * The drawing itself: connector lines under the shapes, the shapes, lifted
 * connector lines, then every connector label. Nothing here depends on the
 * viewport, so a zoom or a pan — which re-renders the canvas around it —
 * skips this whole subtree, and a document change re-renders only the
 * shapes and connectors whose own props changed.
 */
const DocumentLayers = React.memo(function DocumentLayers({
  theme, nodes, geometry, jumps, docFlow, flowMode, flowStep, doc, edgesUnder, edgesOver, labelledEdges, groundAt,
  selNodes, selEdges, hoverNode, hoverEdge, editingText, on,
}: {
  /** the presenter's flow step (`UIState.presentStep`): the flow is told by hand */
  flowStep: number | null;
  theme: Theme;
  nodes: DNode[];
  geometry: ConnectorGeometry;
  jumps: boolean;
  docFlow?: Exclude<EdgeFlow, 'off'>;
  flowMode?: 'sequential' | 'simultaneous';
  doc: { nodes: Record<ID, DNode>; edges: Record<ID, DEdge>; order: ID[]; flowPalette?: 'spectrum' | 'edge'; meta?: { assets?: Record<string, { src?: string }> } };
  edgesUnder: DEdge[];
  edgesOver: DEdge[];
  labelledEdges: DEdge[];
  groundAt: (r: { x: number; y: number; w: number; h: number }) => string;
  selNodes: Set<ID>;
  selEdges: Set<ID>;
  hoverNode: ID | null;
  hoverEdge: ID | null;
  editingText: ID | null;
  on: LayerHandlers;
}) {
  const crossings = (id: ID): Vec[][] | undefined =>
    jumps ? geometry.crossings.get(id) ?? NO_CROSSINGS : selEdges.has(id) ? NO_CROSSINGS : undefined;
  const flowAllowed = React.useMemo(() => {
    const allowed = new Set<ID>();
    const all = [...edgesUnder, ...edgesOver];
    const ordered = [
      ...all.filter((e) => e.style?.flow && e.style.flow !== 'off'),
      ...all.filter((e) => !e.style?.flow),
    ];
    for (const e of ordered) {
      if (allowed.size >= MAX_ANIMATED_EDGES) break;
      if (resolveEdgeFlow(e, theme, docFlow ? { flow: docFlow } : undefined) !== 'off') {
        allowed.add(e.id);
      }
    }
    return allowed;
  }, [edgesUnder, edgesOver, theme, docFlow]);
  const stepping = flowStep !== null;
  const seqPlan = React.useMemo(() => {
    if ((flowMode === 'simultaneous' && !stepping) || flowAllowed.size === 0) return null;
    return computeFlowStages(doc);
  }, [flowMode, flowAllowed.size, doc, stepping]);
  const timingFor = (id: ID) => {
    if (!seqPlan || stepping) return undefined;
    return { stage: seqPlan.stages.get(id) ?? 0, plan: seqPlan };
  };
  const stepFor = (id: ID) => {
    if (!seqPlan || flowStep === null) return undefined;
    const stage = seqPlan.stages.get(id) ?? 0;
    return { state: flowStepState(stage, flowStep), stage };
  };
  const seqCss = React.useMemo(() => (stepping ? FLOW_STEP_CSS : seqPlan ? flowSeqCss(seqPlan) : ''), [seqPlan, stepping]);
  return (
    <>
      {seqCss && <style>{seqCss}</style>}
      {/* edges under nodes — the LINE only; see the label layer below */}
      <g>
        {edgesUnder.map((e) => (
          <EdgeView
            key={e.id} part="line" edge={e} routed={geometry.routed.get(e.id)}
            theme={theme} selected={selEdges.has(e.id)} hovered={hoverEdge === e.id}
            onPointerDown={on.onEdgeDown} onDoubleClick={on.onEdgeDouble} onContextMenu={on.ctxEdge}
            onPointerEnter={on.edgeEnter} onPointerLeave={on.edgeLeave}
            crossings={crossings(e.id)}
            jumps={jumps}
            docFlow={docFlow} flowPalette={doc.flowPalette}
            flowCapped={!flowAllowed.has(e.id)}
            flowTiming={timingFor(e.id)}
            flowStep={stepFor(e.id)}
          />
        ))}
      </g>

      <g>
        {nodes.map((n) => (
          <NodeView
            key={n.id} node={n} theme={theme}
            assets={doc.meta?.assets as Record<string, { src?: string }> | undefined}
            selected={selNodes.has(n.id)} hovered={hoverNode === n.id}
            editing={editingText === n.id}
            onPointerDown={on.onNodeDown} onDoubleClick={on.onNodeDouble} onContextMenu={on.ctxNode}
            onPointerEnter={on.hoverOn}
            onPointerLeave={on.hoverOff}
          />
        ))}
      </g>

      {/* connectors explicitly brought in front of the shapes */}
      {edgesOver.length > 0 && (
        <g>
          {edgesOver.map((e) => (
            <EdgeView
              key={e.id} part="line" edge={e} routed={geometry.routed.get(e.id)}
              theme={theme} selected={selEdges.has(e.id)} hovered={hoverEdge === e.id}
              onPointerDown={on.onEdgeDown} onDoubleClick={on.onEdgeDouble} onContextMenu={on.ctxEdge}
              onPointerEnter={on.edgeEnter} onPointerLeave={on.edgeLeave}
              crossings={crossings(e.id)}
              jumps={jumps}
              docFlow={docFlow} flowPalette={doc.flowPalette}
              flowCapped={!flowAllowed.has(e.id)}
              flowTiming={timingFor(e.id)}
              flowStep={stepFor(e.id)}
            />
          ))}
        </g>
      )}

      {/* Connector labels, in one layer above every shape.
          A label is type: it has to stay readable over whatever it crosses,
          and painting it with its unlifted line put nineteen of the
          gallery's labels under a container — six of them invisible. The
          LINE keeps its z-order, so under/over still means something.
          `io/exportSvg.ts` emits the same four groups in this order. */}
      {labelledEdges.length > 0 && (
        <g>
          {labelledEdges.map((e) => (
            <EdgeView
              key={e.id} part="label" edge={e}
              routed={geometry.routed.get(e.id)} spot={geometry.spots.get(e.id)}
              theme={theme} selected={selEdges.has(e.id)} hovered={hoverEdge === e.id}
              groundAt={groundAt}
            />
          ))}
        </g>
      )}
    </>
  );
});

// ── helpers ─────────────────────────────────────────────────────
/**
 * Live `devicePixelRatio`. It changes when the window moves between a Retina
 * and a non-Retina display, or when the browser zoom changes, and the grid
 * rounds onto that lattice — so it has to be state, not a one-shot read.
 */
function useDevicePixelRatio(): number {
  const read = () => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
  const [dpr, setDpr] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    let mq: MediaQueryList | null = window.matchMedia(`(resolution: ${read()}dppx)`);
    const on = () => {
      const next = read();
      setDpr(next);
      mq?.removeEventListener('change', on);
      mq = window.matchMedia(`(resolution: ${next}dppx)`);
      mq.addEventListener('change', on);
    };
    mq.addEventListener('change', on);
    return () => mq?.removeEventListener('change', on);
  }, []);
  return dpr;
}
