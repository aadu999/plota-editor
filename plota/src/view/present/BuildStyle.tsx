/**
 * Click builds on the live canvas: a style sheet that hides what the slide has
 * not told yet and plays the group that just arrived (fade, fly up, zoom from
 * its centre, or appear). The canvas itself is not touched: shapes and
 * connectors are found by their `data-node-id` / `data-edge-id`.
 */
import type { JSX } from 'react';
import { useEditor } from '../../engine/store';
import type { BuildPlan } from '../../present/motion/build';

const sel = (attr: string, id: string): string => `.dg-canvas [${attr}="${CSS.escape(id)}"]`;
const all = (id: string): string[] => [sel('data-node-id', id), sel('data-edge-id', id), sel('data-edge-label', id)];

export const BUILD_CSS = `
@keyframes pb-fade{from{opacity:0}}@keyframes pb-fly{from{opacity:0;translate:0 64px}}@keyframes pb-zoom{from{opacity:0;scale:.5}}
@media (prefers-reduced-motion: reduce){.dg-canvas [data-node-id],.dg-canvas [data-edge-id],.dg-canvas [data-edge-label]{animation:none!important}}`;

const ANIM: Record<string, string> = {
  fade: 'pb-fade .5s ease-out both',
  fly: 'pb-fly .62s cubic-bezier(.2,.75,.25,1) both',
  zoom: 'pb-zoom .5s cubic-bezier(.2,.8,.3,1.08) both',
};

export function BuildStyle({ plan, at, anim }: { plan: BuildPlan; at: number; anim: boolean }): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const later = plan.groups.slice(at + 1).flatMap((g) => [...g.nodes, ...g.edges]);
  let css = BUILD_CSS;
  if (later.length) css += `${later.flatMap(all).join(',')}{opacity:0!important;pointer-events:none}`;
  const now = at >= 0 ? plan.groups[at] : undefined;
  const a = ANIM[plan.effect];
  if (anim && now && a) {
    // the group moves as one: a zoom grows from the group's centre (scene units: the camera is a CSS transform)
    const ns = now.nodes.map((id) => doc.nodes[id]).filter(Boolean);
    const cx = ns.length ? (Math.min(...ns.map((n) => n.x)) + Math.max(...ns.map((n) => n.x + n.w))) / 2 : 0;
    const cy = ns.length ? (Math.min(...ns.map((n) => n.y)) + Math.max(...ns.map((n) => n.y + n.h))) / 2 : 0;
    css += `${[...now.nodes, ...now.edges].flatMap(all).join(',')}{animation:${a};transform-box:view-box;transform-origin:${Math.round(cx)}px ${Math.round(cy)}px}`;
  }
  // a new key per step restarts the animation of the group that arrives
  return <style key={`${at}-${anim}`}>{css}</style>;
}
