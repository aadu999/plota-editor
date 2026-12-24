/**
 * Chart nodes and one-chart documents, for the agent surfaces: the Copilot /
 * MCP op `add_chart`, the MCP `create_chart` tool and `plota chart`.
 */
import type { DNode, Doc, Theme } from '../engine/types.ts';
import { DEFAULT_EXPORT } from '../engine/types.ts';
import { THEME } from '../engine/theme.ts';
import type { ChartSpec } from './types.ts';
import { chartTypeOf } from './format.ts';

/** A chart's natural size for its type. */
export function chartSize(spec: ChartSpec): [number, number] {
  switch (chartTypeOf(spec)) {
    case 'pie': case 'donut': case 'gauge': case 'radar': case 'sunburst': return [440, 320];
    case 'sankey': case 'treemap': case 'heatmap': return [560, 340];
    default: return [520, 320];
  }
}

/** A chart node. `title` is kept on `spec.title`; the node's text mirrors it so search and outlines see it. */
export function chartNode(id: string, spec: ChartSpec, at: { x: number; y: number; w?: number; h?: number }): DNode {
  const [w, h] = chartSize(spec);
  return {
    id, kind: 'chart',
    x: Math.round(at.x), y: Math.round(at.y), w: Math.round(at.w ?? w), h: Math.round(at.h ?? h),
    text: spec.title ?? '',
    chart: spec,
    styleKey: 'chart',
    layer: 'base',
  };
}

/** A page holding just this chart, sized to it — what `plota chart` and `create_chart` export. */
export function chartDoc(spec: ChartSpec, o: { w?: number; h?: number; theme?: Theme; title?: string } = {}): Doc {
  const [dw, dh] = chartSize(spec);
  const w = o.w ?? dw;
  const h = o.h ?? dh;
  const pad = 16;
  const node = chartNode('chart', spec, { x: pad, y: pad, w, h });
  return {
    id: 'chart', version: 1, title: o.title ?? spec.title ?? 'Chart', banner: false,
    width: w + pad * 2, height: h + pad * 2,
    nodes: { chart: node }, edges: {}, order: ['chart'],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: o.theme ?? THEME,
    exportOptions: { ...DEFAULT_EXPORT, includeHeader: false, includeFooter: false },
  };
}
