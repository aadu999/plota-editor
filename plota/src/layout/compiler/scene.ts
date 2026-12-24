/**
 * The Scene IR (A0 §4.6, PR 1.5): what every renderer consumes — geometry and
 * identity only. Styling stays in the theme the renderer applies, so
 * canvas/export parity holds by construction.
 *
 * Additions to the §4.6 sketch, both needed to draw the scene again exactly
 * (recorded in A0 §10):
 *  - `ScenePort.pin` — the end as the document pins it (side and softness),
 *    or null when it floats. The routed `face` is where the line *arrives*;
 *    the pin is what the router was told, and the two differ for a floating
 *    end, so a renderer that re-routes needs the pin;
 *  - `origin` on every node, frame and edge — its provenance key (PR 1.4):
 *    `ir:node:<i>` / `ir:edge:<i>`, or `passthrough:<reason>`.
 */
import type { PortSide, Vec } from '../../engine/types.ts';
import type { FlowDirection, NodeRole } from './ir/types.ts';
import type { Face } from './state/types.ts';

export interface SceneBox { x: number; y: number; w: number; h: number }

export interface SceneNode {
  id: string; kind: string; role: NodeRole; parent: string | null;
  box: SceneBox;
  text: string; styleKey: string;
  origin: string;
}
export interface SceneFrame extends SceneNode { title: SceneBox | null }

export interface ScenePort {
  /** the shape the end is attached to; '' for a free end */
  node: string;
  /** the face of `node` the route arrives on */
  face: Face;
  point: Vec;
  /** the decision vertex the end sits on (M22) */
  vertex?: Face;
  /** the end as pinned in the document; null when it floats (side chosen live) */
  pin: { side: PortSide; soft: boolean } | null;
}

export interface SceneEdge {
  id: string; from: ScenePort; to: ScenePort;
  /** routed polyline, orthogonal, ends on the outlines */
  route: Vec[];
  /** where this connector hops another (the renderer's `pathWithJumps`) */
  hops: Vec[];
  label: { text: string; rect: SceneBox; lifted: boolean } | null;
  styleKey: string;
  origin: string;
}

export interface SceneIR {
  version: 1;
  page: { w: number; h: number; margin: number };
  direction: FlowDirection;
  /** shapes, in paint order */
  nodes: SceneNode[];
  /** containers, outermost first */
  frames: SceneFrame[];
  edges: SceneEdge[];
  /** paint order of every element id, back to front (connector labels paint above all of it) */
  z: string[];
}
