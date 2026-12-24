/**
 * `SolveState` → `SceneIR` (A0 §4.6, PR 1.5): the drawing as the export
 * draws it — shapes, frames and connectors in paint order, each connector's
 * route, its hops and its label chip — computed by the exporter's own
 * geometry calls (`edgeGeometry`, `labelSpotFor`, `pathWithJumps`'s hops), so
 * the scene is the file's geometry, not a second estimate of it.
 *
 * The state's geometry is written onto the appearance document first
 * (`emitDoc`), so the scene is a function of the state and the document's
 * appearance only. Headless: no DOM, no editor store, no clock.
 */
import type { DEdge, DNode, Doc, NodeStyle, Vec } from '../../../engine/types.ts';
import { THEME } from '../../../engine/theme.ts';
import { jumpsOf } from '../../../engine/routing.ts';
import { edgeGeometry, edgeLabelFont, resolveExportOptions, setExportSmartRoute, visibleParts } from '../../../io/exportSvg.ts';
import { labelSpotFor } from '../../../routing/labels.ts';
import { crossingsOf, edgeTakesJumps, routedPolylines } from '../../../routing/render.ts';
import { edgeLabelChipRect } from '../../../style/edgeLabelGeometry.ts';
import { inkBand } from '../../../style/labelGeometry.ts';
import { edgesOnTop, splitEdgeLayers } from '../../../view/edgeLayers.ts';
import { roleOf } from '../ir/build.ts';
import type { SceneBox, SceneEdge, SceneFrame, SceneIR, SceneNode, ScenePort } from '../scene.ts';
import { provenanceOf, STEP_EMIT_SCENE } from '../state/trace.ts';
import type { Face, SolveState } from '../state/types.ts';
import { emitDoc } from './doc.ts';

/** Shape kinds that frame others, as the exporter and the router treat them. */
const FRAME_KINDS = new Set(['group', 'lane', 'plane', 'fragment', 'pool', 'container']);

/** The face of `n`'s box that point `p` lies on (the nearest side). */
function faceAt(n: DNode, p: Vec): Face {
  const d: [Face, number][] = [
    ['n', Math.abs(p.y - n.y)], ['s', Math.abs(p.y - (n.y + n.h))], ['w', Math.abs(p.x - n.x)], ['e', Math.abs(p.x - (n.x + n.w))],
  ];
  let best = d[0];
  for (const x of d) if (x[1] < best[1]) best = x;
  return best[0];
}

/** The face a free end leaves by, from its first run: a run going down leaves the bottom. */
function faceOfRun(a: Vec, b: Vec): Face {
  if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) return b.x >= a.x ? 'e' : 'w';
  return b.y >= a.y ? 's' : 'n';
}

function portOf(doc: Doc, e: DEdge, which: 'from' | 'to', route: Vec[]): ScenePort {
  const end = e[which];
  const point = which === 'from' ? route[0] : route[route.length - 1];
  const next = which === 'from' ? route[1] : route[route.length - 2];
  const n = end.node ? doc.nodes[end.node] : undefined;
  const at = point ?? end.point ?? { x: 0, y: 0 };
  const face = n ? faceAt(n, at) : point && next ? faceOfRun(point, next) : 'n';
  const port: ScenePort = { node: end.node ?? '', face, point: { x: at.x, y: at.y }, pin: end.port ? { side: end.port, soft: !!end.soft } : null };
  if (n && n.kind === 'decision') {
    // on a diamond's vertex: the midpoint of the face it arrives on
    const mid = face === 'n' || face === 's' ? Math.abs(at.x - (n.x + n.w / 2)) : Math.abs(at.y - (n.y + n.h / 2));
    if (mid <= 0.5) port.vertex = face;
  }
  return port;
}

const boxOf = (n: DNode): SceneBox => ({ x: n.x, y: n.y, w: n.w, h: n.h });

export function emitScene(s: SolveState, base: Doc): SceneIR {
  const doc = emitDoc(s, base);
  const g = s.graph;
  const origin = provenanceOf(s.trace, g, doc, STEP_EMIT_SCENE);
  const o = resolveExportOptions(doc);
  const smart = o.smartRoute !== false;
  // the exporter's routing switch is module state, set per render: set it as `docToSvg` would
  setExportSmartRoute(smart);
  const wantJumps = doc.exportOptions?.edgeJumps;
  const jumps = typeof wantJumps === 'boolean' ? wantJumps : true;

  const { nodes: shown, edges: drawn } = visibleParts(doc);
  const all = Object.values(doc.edges);
  const polylines = routedPolylines(all, doc.nodes, Object.values(doc.nodes), smart);
  const geometry = new Map(all.map((e) => [e.id, edgeGeometry(e, doc.nodes, all)]));
  const pointsOf = (e: DEdge): Vec[] => geometry.get(e.id)?.points ?? edgeGeometry(e, doc.nodes, all).points;

  const nodeOf = (n: DNode): SceneNode => {
    const i = g.nodeIndex.get(n.id);
    return {
      id: n.id, kind: n.kind, role: i === undefined ? roleOf(n.kind) : g.nodes[i].role, parent: n.parent ?? null,
      box: boxOf(n), text: n.text ?? '', styleKey: n.styleKey ?? n.kind, origin: origin.get(n.id)![0],
    };
  };
  const isFrame = (n: DNode): boolean => FRAME_KINDS.has(n.kind) || !!g.nodes[g.nodeIndex.get(n.id) ?? -1]?.container;
  const depth = (n: DNode): number => {
    let d = 0;
    for (let p = n.parent; p && doc.nodes[p] && d < 64; p = doc.nodes[p].parent) d++;
    return d;
  };

  const nodes: SceneNode[] = [];
  const frames: SceneFrame[] = [];
  const th = doc.theme?.node as Record<string, NodeStyle | undefined> | undefined;
  const baseNodeStyle = THEME.node as Record<string, NodeStyle | undefined>;
  shown.forEach((n) => {
    if (!isFrame(n)) { nodes.push(nodeOf(n)); return; }
    const st = { ...(baseNodeStyle[n.styleKey ?? n.kind] ?? {}), ...(th?.[n.styleKey ?? n.kind] ?? th?.[n.kind] ?? {}), ...(n.style ?? {}) };
    const band = inkBand(n, st, 0);
    frames.push({ ...nodeOf(n), title: band ? { x: band.x, y: band.y, w: band.w, h: band.h } : null });
  });
  const paint = new Map(shown.map((n, i) => [n.id, i]));
  frames.sort((a, b) => depth(doc.nodes[a.id]) - depth(doc.nodes[b.id]) || paint.get(a.id)! - paint.get(b.id)!);

  const edges: SceneEdge[] = [];
  for (const e of drawn) {
    const routed = geometry.get(e.id)!;
    const route = routed.points.map((p) => ({ x: p.x, y: p.y }));
    const hops = jumps && edgeTakesJumps(e) && route.length >= 2 ? jumpsOf(route, crossingsOf(e.id, polylines)) : [];
    let label: SceneEdge['label'] = null;
    if (e.label && routed.d) {
      const spot = labelSpotFor(e, { edges: all, nodes: doc.nodes, points: pointsOf, metrics: (x) => edgeLabelFont(doc, x), theme: doc.theme });
      const f = edgeLabelFont(doc, e);
      const r = edgeLabelChipRect(route, spot.t, e.label, f.fs, f.weight, spot);
      label = { text: e.label, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, lifted: Math.abs(spot.dx ?? 0) > 0.5 || Math.abs(spot.dy ?? 0) > 0.5 };
    }
    edges.push({
      id: e.id, from: portOf(doc, e, 'from', route), to: portOf(doc, e, 'to', route), route, hops, label,
      styleKey: e.styleKey ?? 'default', origin: origin.get(e.id)![0],
    });
  }

  const layers = splitEdgeLayers(drawn, edgesOnTop(doc));
  const z = [...layers.under.map((e) => e.id), ...shown.map((n) => n.id), ...layers.over.map((e) => e.id)];
  return {
    version: 1,
    page: { w: doc.width, h: doc.height, margin: o.padding ?? 0 },
    direction: g.direction, nodes, frames, edges, z,
  };
}

/** The provenance of every element of the scene `emitScene(s, base)` gives (PR 1.4's chains, ending in `emit:scene`). */
export function emitSceneProvenance(s: SolveState, base: Doc): Map<string, string[]> {
  return provenanceOf(s.trace, s.graph, base, STEP_EMIT_SCENE);
}
