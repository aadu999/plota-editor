/**
 * Editor actions on charts, shared by the Charts gallery, the Inspector's chart editor and the
 * commands: patch a chart's spec, insert one (click or drag), and make one
 * from what is selected (a table, or a text box holding CSV).
 */
import type { DNode, ID, Vec } from '../engine/types.ts';
import { useEditor } from '../engine/store.ts';
import { viewCentre } from '../assets/images.ts';
import { readTable } from '../stencils/table.ts';
import type { ChartSpec } from './types.ts';
import { SAMPLE_CHART, chartFromCsv, looksLikeChartData, rowsFromCsv, suggestChartType } from './data.ts';
import { chartSize } from './doc.ts';
import { playChart } from './motion.ts';

const ed = () => useEditor.getState();

/** Merge a patch into a chart node's spec (`undefined` removes a key). */
export function setChartSpec(id: ID, patch: Partial<ChartSpec>, label = 'Edit chart'): void {
  ed().mutate(label, (d) => {
    const n = d.nodes[id];
    if (!n || n.kind !== 'chart') return;
    // a field that loses focus unchanged re-sends what is there: no undo step for that
    const cur = (n.chart ?? SAMPLE_CHART) as unknown as Record<string, unknown>;
    const same = (Object.keys(patch) as (keyof ChartSpec)[]).every((k) => JSON.stringify(cur[k]) === JSON.stringify(patch[k]))
      && (!('title' in patch) || (n.text ?? '') === (patch.title ?? ''));
    if (same) return;
    const next: ChartSpec = { ...(n.chart ?? SAMPLE_CHART), ...patch };
    for (const k of Object.keys(next) as (keyof ChartSpec)[]) if (next[k] === undefined) delete next[k];
    n.chart = next;
    // the node's text is the title the canvas edits; keep them one
    if ('title' in patch) n.text = patch.title ?? '';
  });
}

/** The node patch a new chart is created with. */
function chartInit(spec: ChartSpec): Partial<DNode> & { silent: true } {
  const [w, h] = chartSize(spec);
  const { title, ...rest } = spec;
  return { kind: 'chart', chart: structuredClone(rest), text: title ?? '', w, h, styleKey: 'chart', silent: true };
}

/** Put a chart in the middle of the view (or at `at`), select it and play its entry. */
export function insertChart(spec: ChartSpec, at?: Vec): ID {
  ed().armNodeInit(chartInit(spec));
  const id = ed().addNode('chart', at ?? viewCentre());
  ed().select({ nodes: [id], edges: [] });
  playChart(id);
  return id;
}

/** Arm a drag from the gallery: the canvas' drop makes the node with this spec. */
export function armChartDrag(spec: ChartSpec): void {
  ed().armNodeInit(chartInit(spec));
}

/** CSV rows from what is selected: a table's cells, or a text box that holds a table. */
export function selectionTable(): (string | number | null)[][] | undefined {
  const s = ed();
  const n = s.sel.nodes.map((id) => s.doc.nodes[id]).find(Boolean);
  if (!n) return undefined;
  if (n.kind === 'table') {
    const m = readTable(n);
    const rows = m.cells.filter((r) => r.some((c) => c.trim()));
    return rows.length >= 2 ? rows : undefined;
  }
  if (n.text && looksLikeChartData(n.text)) return rowsFromCsv(n.text);
  return undefined;
}

/** A chart from the selected table (placed beside it); undefined when the selection holds no table. */
export function chartFromSelection(): ID | undefined {
  const rows = selectionTable();
  if (!rows) return undefined;
  const s = ed();
  const src = s.doc.nodes[s.sel.nodes[0]];
  const spec: ChartSpec = { type: suggestChartType({ rows }), data: { rows } };
  const [w, h] = chartSize(spec);
  const at = src ? { x: src.x + src.w + 40 + w / 2, y: src.y + h / 2 } : undefined;
  return insertChart(spec, at);
}

export { chartFromCsv };
