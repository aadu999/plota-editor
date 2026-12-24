/**
 * Scene → SVG (A0 §4.6, PR 1.5): today's exporter fed from the Scene IR.
 *
 * The scene carries geometry and identity; the appearance — text, style,
 * theme, meta — is the document's. `docOfScene` writes every drawn element's
 * geometry from the scene onto the appearance document (boxes, pinned ends,
 * page size) and `sceneToSvg` hands the result to `docToSvg`, the one
 * exporter, beside today's path rather than instead of it: the editor's
 * renderer and `docToSvg` are unchanged. `tests/compilerCompile.test.mjs`
 * pins that the file is byte-identical to today's export with the appearance
 * document's geometry scrambled — so the geometry is the scene's.
 *
 * What the scene does not carry stays the appearance document's: elements it
 * does not draw (hidden ones), and a connector's user pins — waypoints and a
 * free end's point (sequence messages), which the router takes as given.
 */
import type { DEdge, DNode, Doc, EdgeEnd } from '../../../engine/types.ts';
import { docToSvg, type SvgOptions } from '../../../io/exportSvg.ts';
import type { SceneEdge, SceneFrame, SceneIR, SceneNode, ScenePort } from '../scene.ts';

function endOf(p: ScenePort, base: EdgeEnd): EdgeEnd {
  const out: EdgeEnd = { ...base };
  if (!p.pin) { delete out.port; delete out.soft; return out; }
  out.port = p.pin.side;
  if (p.pin.soft) out.soft = true; else delete out.soft;
  return out;
}

/** The appearance document with the scene's geometry: what `docToSvg` draws the scene from. */
export function docOfScene(scene: SceneIR, appearance: Doc): Doc {
  const shapes = new Map<string, SceneNode | SceneFrame>();
  for (const n of scene.nodes) shapes.set(n.id, n);
  for (const f of scene.frames) shapes.set(f.id, f);
  const lines = new Map<string, SceneEdge>(scene.edges.map((e) => [e.id, e]));
  const nodes: Record<string, DNode> = {};
  for (const [id, n] of Object.entries(appearance.nodes)) {
    const s = shapes.get(id);
    nodes[id] = s ? { ...n, x: s.box.x, y: s.box.y, w: s.box.w, h: s.box.h } : { ...n };
  }
  const edges: Record<string, DEdge> = {};
  for (const [id, e] of Object.entries(appearance.edges)) {
    const s = lines.get(id);
    edges[id] = s ? { ...e, from: endOf(s.from, e.from), to: endOf(s.to, e.to) } : { ...e };
  }
  return { ...appearance, width: scene.page.w, height: scene.page.h, nodes, edges };
}

/** The scene as an SVG file, through today's exporter. */
export function sceneToSvg(scene: SceneIR, appearance: Doc, opts: SvgOptions = {}): string {
  return docToSvg(docOfScene(scene, appearance), opts);
}
