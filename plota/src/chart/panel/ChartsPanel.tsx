/**
 * The Charts panel (left rail): the gallery for inserting charts — chart
 * types grouped by the question they answer, drawn from sample data in the
 * document's own theme (click or drag one onto the canvas), a design preset
 * for new charts, "chart from the selected table" and paste / import CSV.
 *
 * Editing a chart happens in the Inspector on the right (`ChartSection.tsx`):
 * selecting or inserting a chart opens it there, and with a chart selected
 * this panel shows a pointer with an Edit button that focuses it.
 *
 * Loaded lazily with ECharts: the editor's first chunk carries none of it.
 */
import { useEffect, useMemo, useState } from 'react';
import type { JSX } from 'react';
import type { DNode } from '../../engine/types';
import { useEditor } from '../../engine/store';
import { THEME } from '../../engine/theme';
import { Icon } from '../../ui/icons';
import { SHAPE_DND_TYPE } from '../../ui/ShapePalette';
import type { ChartPreset, ChartSpec, ChartType } from '../types';
import { rowsFromCsv, suggestChartType } from '../data';
import { chartTypeOf } from '../format';
import { CHART_PURPOSES, CHART_SAMPLES, TYPE_LABEL } from '../catalog';
import { chartLib, loadCharts, renderChart } from '../render';
import { armChartDrag, insertChart as insertOnCanvas, selectionTable, chartFromSelection } from '../actions';
import { focusChartEditor } from '../focus';
import { CsvImport, PresetChips, useChartCss, useChartsReady } from '../ChartEditor';

/** Insert, then show the new chart's editor in the Inspector. */
const insertChart = (spec: ChartSpec): void => { focusChartEditor(insertOnCanvas(spec)); };

const css = `
.cp{display:flex;flex-direction:column;min-height:0;flex:1 1 auto}
.cp-group{margin-top:12px}
.cp-group h3{display:flex;align-items:baseline;gap:6px;margin:0 0 6px 2px;font-size:var(--fs-xs);font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--c-text-mute)}
.cp-group h3 span{font-weight:500;text-transform:none;letter-spacing:0;color:var(--c-text-dim);opacity:.8}
.cp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:6px}
.cp-card{display:flex;flex-direction:column;gap:3px;padding:5px;border:1px solid var(--c-line-soft);border-radius:10px;background:color-mix(in srgb,var(--c-panel-2) 60%,transparent);color:var(--c-text-dim);cursor:grab;text-align:left;min-width:0;transition:background .12s,border-color .12s,transform .1s}
.cp-card:hover,.cp-card:focus-visible{background:var(--c-panel-3);border-color:var(--c-accent-line);transform:translateY(-1px);outline:none}
@media (prefers-reduced-motion:reduce){.cp-card,.cp-card:hover{transition:none;transform:none}}
.cp-card svg{display:block;width:100%;height:auto;border-radius:6px}
.cp-card b{font-size:11px;font-weight:600;color:var(--c-text);padding:0 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-thumb{aspect-ratio:320/200;border-radius:6px;background:var(--c-sunken)}
.cp-sec{margin-top:12px;padding-top:10px;border-top:1px solid var(--c-line-soft)}
.cp-sec:first-child{margin-top:4px;border-top:none;padding-top:0}
.cp-sec h4{margin:0 0 7px;font-size:var(--fs-xs);font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--c-text-mute);display:flex;align-items:center;gap:6px}
.cp-editing{display:flex;align-items:center;gap:8px;margin:6px 0 2px;padding:8px 8px 8px 10px;border:1px solid var(--c-accent-line);border-radius:10px;background:var(--c-accent-dim);font-size:11.5px;color:var(--c-text)}
.cp-editing span{flex:1;min-width:0;line-height:1.35}
.cp-editing small{display:block;color:var(--c-text-mute);font-size:10.5px}
`;

function usePanelCss(): void {
  useChartCss();
  useEffect(() => {
    if (document.getElementById('dg-charts-panel-css')) return;
    const el = document.createElement('style');
    el.id = 'dg-charts-panel-css';
    el.textContent = css;
    document.head.appendChild(el);
  }, []);
}

/** The selected chart node, if exactly one chart is selected. */
function useSelectedChart(): DNode | undefined {
  return useEditor((s) => {
    const id = s.sel.nodes.length === 1 ? s.sel.nodes[0] : undefined;
    const n = id ? s.doc.nodes[id] : undefined;
    return n?.kind === 'chart' ? n : undefined;
  });
}

export default function ChartsPanel(): JSX.Element {
  usePanelCss();
  const ready = useChartsReady();
  useEffect(() => { if (!ready) void loadCharts(); }, [ready]);
  const chart = useSelectedChart();
  return (
    <div className="cp" data-panel="charts">
      <div className="panel-scroll">
        {chart ? (
          <div className="cp-editing" role="status">
            <Icon name="chart" size={14} />
            <span>{TYPE_LABEL[chartTypeOf(chart.chart ?? { data: {} })]} chart selected
              <small>Edit it in the Inspector</small></span>
            <button type="button" className="cp-btn primary" title="Edit the selected chart in the Inspector (right panel)"
                    onClick={() => focusChartEditor(chart.id, { focus: true })}>
              Edit <Icon name="chevronRight" size={11} />
            </button>
          </div>
        ) : null}
        <Gallery ready={ready} />
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────── gallery

function Gallery({ ready }: { ready: boolean }): JSX.Element {
  const [preset, setPreset] = useState<ChartPreset>('clean');
  const [paste, setPaste] = useState('');
  const hasTable = useEditor((s) => (s.sel.nodes.length ? !!selectionTable() : false));
  const theme = useEditor((s) => s.doc.theme) ?? THEME;
  const make = (type: ChartType, variant?: Partial<ChartSpec>): ChartSpec => ({
    ...CHART_SAMPLES[type], ...(variant ?? {}), ...(preset !== 'clean' ? { preset } : {}),
  });
  return (
    <>
      <div className="cp-sec">
        <h4>Design</h4>
        <PresetChips value={preset} onPick={setPreset} label="Design preset for new charts" />
      </div>
      <div className="cp-row" style={{ marginTop: 10 }}>
        <button type="button" className="cp-btn primary" disabled={!hasTable}
                title={hasTable ? 'Chart the selected table (or a text box holding CSV)' : 'Select a table, or a text box holding CSV, to chart it'}
                onClick={() => { const id = chartFromSelection(); if (id) focusChartEditor(id); }}>
          <Icon name="table" size={12} /> Chart from selection
        </button>
      </div>
      {CHART_PURPOSES.map((g) => (
        <section key={g.id} className="cp-group" aria-label={g.title}>
          <h3>{g.title} <span>{g.hint}</span></h3>
          <div className="cp-grid">
            {g.items.map((it) => {
              const spec = make(it.type, it.variant);
              const label = it.label ?? TYPE_LABEL[it.type];
              return (
                <button
                  key={`${it.type}-${label}`} type="button" className="cp-card" draggable
                  title={`${label} — click to insert, or drag onto the canvas`}
                  aria-label={`Insert a ${label} chart`}
                  onClick={() => insertChart(spec)}
                  onDragStart={(e) => {
                    armChartDrag(spec);
                    e.dataTransfer.setData(SHAPE_DND_TYPE, 'chart');
                    e.dataTransfer.setData('text/plain', 'chart');
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                >
                  <Thumb spec={spec} ready={ready} theme={theme} />
                  <b>{label}</b>
                </button>
              );
            })}
          </div>
        </section>
      ))}
      <div className="cp-sec" style={{ marginTop: 14 }}>
        <h4>Paste data</h4>
        <textarea className="cp-paste" value={paste} placeholder={'Month, Sales, Cost\nJan, 12, 9\nFeb, 15, 10'}
                  aria-label="Paste CSV or TSV to make a chart"
                  onChange={(e) => setPaste(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <div className="cp-row" style={{ marginTop: 5 }}>
          <button type="button" className="cp-btn" disabled={rowsFromCsv(paste).length < 2}
                  onClick={() => { const rows = rowsFromCsv(paste); insertChart({ type: suggestChartType({ rows }), data: { rows }, ...(preset !== 'clean' ? { preset } : {}) }); setPaste(''); }}>
            Make chart
          </button>
          <CsvImport onRows={(rows) => insertChart({ type: suggestChartType({ rows }), data: { rows }, ...(preset !== 'clean' ? { preset } : {}) })} />
        </div>
        <p className="cp-note">The chart type is picked from the data; change it in the Inspector. Pasting a table onto the canvas makes a chart too.</p>
      </div>
    </>
  );
}

function Thumb({ spec, ready, theme }: { spec: ChartSpec; ready: boolean; theme: NonNullable<ReturnType<typeof useEditor.getState>['doc']['theme']> }): JSX.Element {
  const svg = useMemo(() => {
    const lib = chartLib();
    if (!ready || !lib) return '';
    // a thumbnail is the chart's shape, not its words: no title, legend or value labels
    const env = lib.chartEnv(theme, 320, 200);
    const type = chartTypeOf(spec);
    const bare: ChartSpec = { ...spec, legend: false, ...(type === 'kpi' ? {} : { title: undefined, subtitle: undefined }), ...(['bar', 'line', 'area', 'combo', 'lollipop', 'waterfall'].includes(type) ? { labels: false } : {}), fontScale: 1.25 };
    return renderChart(bare, env, `th-${chartTypeOf(spec)}-${spec.preset ?? ''}-${spec.horizontal ? 'h' : ''}${spec.stacked ? 's' : ''}`).svg;
  }, [spec, ready, theme]);
  if (!svg) return <div className="cp-thumb" />;
  return (
    <svg viewBox="0 0 320 200" aria-hidden="true" style={{ background: theme.canvasBg ?? '#fff' }}
         dangerouslySetInnerHTML={{ __html: svg }} />
  );
}

