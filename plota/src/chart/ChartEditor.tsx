/**
 * The chart editing controls — one copy of each, used where charts are edited:
 * the Inspector's chart groups (`ChartSection.tsx`) and, for what applies to a
 * new chart (design preset, CSV import), the gallery in the Charts panel.
 *
 * Every edit goes through `setChartSpec`, one undo step each: text and number
 * fields commit on Enter or when they lose focus, never per keystroke.
 *
 * Nothing here loads ECharts: the palette swatches use the library when it is
 * already loaded (a chart on the canvas has loaded it) and a fixed preview
 * otherwise.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { JSX, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import type { DNode } from '../engine/types';
import { useEditor } from '../engine/store';
import { THEME } from '../engine/theme';
import { Icon } from '../ui/icons';
import { useUI } from '../ui/uiState';
import {
  CHART_ANNOTATIONS, CHART_EASINGS, CHART_ENTRIES, CHART_PALETTES, CHART_PRESETS, CHART_TYPES,
  type ChartAnimation, type ChartAnnotation, type ChartPreset, type ChartSpec, type ChartType,
} from './types';
import { chartDataToCsv, looksLikeChartData, rowsFromCsv } from './data';
import { chartTypeOf } from './format';
import { CHART_HINT, PRESET_LABEL, TYPE_LABEL } from './labels';
import { chartLib, chartsReady, onChartsReady } from './render';
import { setChartSpec } from './actions';
import { chartMotionPref, playChart, setChartMotion, useChartMotion } from './motion';

const css = `
.cp-row{display:flex;gap:5px;flex-wrap:wrap;align-items:center}
.cp-chip{border:1px solid var(--c-line-soft);background:color-mix(in srgb,var(--c-panel-2) 60%,transparent);color:var(--c-text-dim);border-radius:999px;padding:3px 9px;font-size:11px;font-weight:600;cursor:pointer}
.cp-chip:hover{border-color:var(--c-accent-line);color:var(--c-text)}
.cp-chip[aria-pressed=true]{background:var(--c-accent-dim);border-color:var(--c-accent-line);color:var(--c-accent)}
.cp-grid-wrap{overflow:auto;max-height:240px;border:1px solid var(--c-line-soft);border-radius:8px;background:var(--c-sunken);overscroll-behavior:contain}
.cp-table{border-collapse:collapse;font-size:11.5px;min-width:100%}
.cp-table td,.cp-table th{border:1px solid var(--c-line-soft);padding:0;min-width:58px}
.cp-table th{background:var(--c-panel-2);font-weight:600;color:var(--c-text-mute);font-size:10px;padding:2px 4px;min-width:20px;position:sticky;left:0;z-index:1}
.cp-table input{width:100%;min-width:58px;border:none;background:transparent;color:var(--c-text);font:inherit;padding:4px 6px;font-variant-numeric:tabular-nums}
.cp-table tr:first-child input{font-weight:700}
.cp-table input:focus{outline:2px solid var(--c-accent-line);outline-offset:-2px;background:var(--c-panel)}
.cp-btn{border:1px solid var(--c-line-soft);background:var(--c-panel-2);color:var(--c-text-dim);border-radius:7px;padding:4px 9px;font-size:11px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.cp-btn:hover{border-color:var(--c-accent-line);color:var(--c-text)}
.cp-btn:disabled{opacity:.45;cursor:default}
.cp-btn.primary{background:var(--c-accent);border-color:var(--c-accent);color:var(--c-accent-ink,#fff)}
.cp-btn.icon{padding:3px 6px}
.cp-field{display:grid;grid-template-columns:64px minmax(0,1fr);gap:6px;align-items:center;margin-bottom:6px;font-size:11px;color:var(--c-text-mute)}
.cp-field select,.cp-field input,.cp-field textarea{min-width:0}
.cp-pal{display:grid;grid-template-columns:repeat(auto-fill,minmax(70px,1fr));gap:5px}
.cp-pal button{display:flex;flex-direction:column;gap:3px;border:1px solid var(--c-line-soft);background:none;border-radius:8px;padding:5px;cursor:pointer;color:var(--c-text-dim);font-size:10.5px;font-weight:600;text-align:left}
.cp-pal button:hover{border-color:var(--c-accent-line)}
.cp-pal button[aria-pressed=true]{border-color:var(--c-accent-line);background:var(--c-accent-dim);color:var(--c-accent)}
.cp-pal i{display:flex;height:10px;border-radius:3px;overflow:hidden}.cp-pal i span{flex:1}
.cp-ann{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) 22px;gap:4px;margin-bottom:5px;padding:5px;border:1px solid var(--c-line-soft);border-radius:8px;background:var(--c-panel)}
.cp-ann input,.cp-ann select{min-width:0}
.cp-ann .full{grid-column:1/3}
.cp-note{font-size:11px;color:var(--c-text-mute);margin:4px 2px 0;line-height:1.4}
.cp-paste{width:100%;min-height:48px;resize:vertical;font:11px/1.4 var(--mono);border:1px solid var(--c-line-soft);border-radius:8px;background:var(--c-sunken);color:var(--c-text);padding:6px;box-sizing:border-box}
.cp-paste:focus{outline:2px solid var(--c-accent-line);outline-offset:-1px}
.cp-label{display:block;margin:8px 2px 4px;font-size:var(--fs-xs);font-weight:600;color:var(--c-text-mute)}
.cp-label:first-child{margin-top:2px}
.ce-types{display:grid;grid-template-columns:repeat(auto-fill,minmax(36px,1fr));gap:3px}
.ce-type{display:grid;place-items:center;height:30px;border:1px solid var(--c-line-soft);border-radius:7px;background:var(--c-panel);color:var(--c-text-dim);cursor:pointer;padding:0}
.ce-type:hover{border-color:var(--c-accent-line);color:var(--c-text)}
.ce-type[aria-pressed=true]{background:var(--c-accent-dim);border-color:var(--c-accent-line);color:var(--c-accent)}
.ce-type svg{width:22px;height:16px;display:block}
.ce-type:focus-visible,.cp-chip:focus-visible,.cp-btn:focus-visible,.cp-pal button:focus-visible{outline:2px solid var(--c-accent);outline-offset:1px}
.ce-cur{display:flex;align-items:baseline;gap:6px;margin:2px 2px 6px;font-size:11px;color:var(--c-text-mute)}
.ce-cur b{color:var(--c-text);font-size:12px}
.ce-flash{animation:ce-flash 1.1s ease-out 1}
@keyframes ce-flash{0%{box-shadow:0 0 0 2px var(--c-accent)}100%{box-shadow:0 0 0 2px transparent}}
@media (prefers-reduced-motion:reduce){.ce-flash{animation:none;box-shadow:0 0 0 2px var(--c-accent-line)}}
.ce-float{position:fixed;z-index:60;font-family:var(--font);font-size:12px;display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px;border:1px solid var(--c-line);border-radius:12px;background:var(--c-panel);color:var(--c-text);box-shadow:0 18px 48px rgba(0,0,0,.28)}
.ce-float button,.ce-float input,.ce-float textarea{font-family:inherit}
.ce-float .cp-paste{font-family:var(--mono)}
.ce-float header{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700}
.ce-float header span{flex:1}
.ce-float .cp-grid-wrap{max-height:none;flex:1 1 auto;min-height:120px}
.ce-float .cp-table input{min-width:84px}
.ce-moved{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px;border:1px dashed var(--c-line);border-radius:8px;font-size:11px;color:var(--c-text-mute)}
`;

/** Puts the chart editor's styles in the page (once). */
export function useChartCss(): void {
  useEffect(() => {
    if (document.getElementById('dg-charts-css')) return;
    const el = document.createElement('style');
    el.id = 'dg-charts-css';
    el.textContent = css;
    document.head.appendChild(el);
  }, []);
}

/** True once ECharts has loaded. */
export const useChartsReady = (): boolean => useSyncExternalStore(onChartsReady, chartsReady, chartsReady);

const stop = (e: ReactKeyboardEvent): void => e.stopPropagation();

/** A text or number field that commits on Enter / blur (one undo step), Esc reverts. */
function Draft({ value, onCommit, placeholder, label, type = 'text', className = 'inp' }: {
  value: string; onCommit: (v: string) => void; placeholder?: string; label: string; type?: 'text' | 'number'; className?: string;
}): JSX.Element {
  const [local, setLocal] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setLocal(value); }, [value]);
  return (
    <input className={className} type={type} value={local} placeholder={placeholder} aria-label={label}
           onFocus={() => { focused.current = true; }}
           onChange={(e) => setLocal(e.target.value)}
           onBlur={() => { focused.current = false; if (local !== value) onCommit(local); }}
           onKeyDown={(e) => {
             e.stopPropagation();
             if (e.key === 'Enter') e.currentTarget.blur();
             if (e.key === 'Escape') { setLocal(value); focused.current = false; e.currentTarget.blur(); }
           }} />
  );
}

// ───────────────────────────────────────────────── type picker

const g = (children: ReactNode): JSX.Element => (
  <svg viewBox="0 0 22 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const soft = { fill: 'currentColor', fillOpacity: 0.3, stroke: 'none' } as const;
const solid = { fill: 'currentColor', stroke: 'none' } as const;

/** A small drawing of each chart type, for the type picker. */
const TYPE_GLYPH: Record<ChartType, JSX.Element> = {
  bar: g(<><rect x="3" y="8" width="3.4" height="6" {...solid} /><rect x="8" y="3" width="3.4" height="11" {...solid} /><rect x="13" y="6" width="3.4" height="8" {...solid} /><path d="M2 14.5h18" strokeWidth={1} /></>),
  line: g(<><path d="M2 12l5-5 4 3 8-7" /><path d="M2 14.5h18" strokeWidth={1} opacity={0.5} /></>),
  area: g(<><path d="M2 12l5-5 4 3 8-7v11H2z" {...soft} /><path d="M2 12l5-5 4 3 8-7" /></>),
  pie: g(<><circle cx="11" cy="8" r="6" /><path d="M11 8V2a6 6 0 0 1 5.2 9z" {...solid} /></>),
  donut: g(<><circle cx="11" cy="8" r="5" strokeWidth={3} opacity={0.3} /><path d="M11 3a5 5 0 0 1 4.3 7.5" strokeWidth={3} strokeLinecap="butt" /></>),
  scatter: g(<>{[[4, 11], [7, 7], [10, 9], [13, 5], [16, 6], [18, 3], [8, 12]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.4" {...solid} />)}</>),
  radar: g(<><path d="M11 1.5l6.5 4.5-2.5 8h-8l-2.5-8z" opacity={0.45} /><path d="M11 4l4.5 3-2 5.5h-4L8 7z" {...soft} /><path d="M11 4l4.5 3-2 5.5h-4L8 7z" /></>),
  funnel: g(<><path d="M3 3h16M5.5 7.5h11M8 12h6" strokeWidth={3} strokeLinecap="butt" /></>),
  gauge: g(<><path d="M3.5 13a7.5 7.5 0 0 1 15 0" strokeWidth={2.4} opacity={0.35} /><path d="M3.5 13a7.5 7.5 0 0 1 9-7.3" strokeWidth={2.4} /><path d="M11 13l3-5" /></>),
  heatmap: g(<>{[0, 1, 2, 3].flatMap((c) => [0, 1, 2].map((r) => <rect key={`${c}${r}`} x={3 + c * 4.2} y={2 + r * 4.2} width="3.6" height="3.6" rx="0.6" fill="currentColor" stroke="none" fillOpacity={[0.2, 0.55, 0.9, 0.4, 0.75, 0.3][(c + r * 2) % 6]} />))}</>),
  treemap: g(<><rect x="2.5" y="2" width="17" height="12" rx="1" /><path d="M12 2v12M12 8h7.5M2.5 9H12" /><rect x="2.5" y="2" width="9.5" height="7" {...soft} /></>),
  sankey: g(<><path d="M2 4c8 0 9 8 18 8" strokeWidth={3} opacity={0.45} /><path d="M2 12c8 0 9-8 18-8" strokeWidth={3} /></>),
  sunburst: g(<><circle cx="11" cy="8" r="2.6" {...solid} /><path d="M11 2.5a5.5 5.5 0 0 1 5.5 5.5" strokeWidth={2.4} strokeLinecap="butt" /><path d="M16.5 8A5.5 5.5 0 0 1 7 11.9" strokeWidth={2.4} strokeLinecap="butt" opacity={0.5} /></>),
  candlestick: g(<><path d="M5 2v12M11 4v10M17 3v9" strokeWidth={1} /><rect x="3.5" y="5" width="3" height="5" {...solid} /><rect x="9.5" y="6" width="3" height="5" /><rect x="15.5" y="5" width="3" height="4" {...solid} /></>),
  waterfall: g(<><rect x="3" y="6" width="3" height="8" {...solid} /><rect x="7.5" y="3" width="3" height="3" {...solid} /><rect x="12" y="3" width="3" height="5" {...soft} /><rect x="16.5" y="8" width="3" height="6" {...solid} /></>),
  combo: g(<><rect x="3" y="8" width="3.4" height="6" {...soft} /><rect x="8.5" y="6" width="3.4" height="8" {...soft} /><rect x="14" y="9" width="3.4" height="5" {...soft} /><path d="M3 9l6-5 5 3 5-4" /></>),
  lollipop: g(<><path d="M5 14V8M11 14V4M17 14V7" strokeWidth={1.2} /><circle cx="5" cy="7" r="1.8" {...solid} /><circle cx="11" cy="3.5" r="1.8" {...solid} /><circle cx="17" cy="6.5" r="1.8" {...solid} /></>),
  slope: g(<><path d="M4 2v12M18 2v12" strokeWidth={1} opacity={0.45} /><path d="M4 11l14-7M4 6l14 5" /><circle cx="4" cy="11" r="1.3" {...solid} /><circle cx="18" cy="4" r="1.3" {...solid} /></>),
  bullet: g(<><rect x="2" y="4" width="18" height="8" rx="1" {...soft} /><rect x="2" y="6.5" width="12" height="3" {...solid} /><path d="M16.5 3v10" strokeWidth={1.6} /></>),
  kpi: g(<><path d="M3 3h7M3 6.5h4.5" strokeWidth={2.2} /><path d="M2 14l4-3 3 1.5 4-4 3 1 4-4" strokeWidth={1.4} /></>),
};

/**
 * The type switcher: one small drawing per type. A roving tab stop — Tab
 * lands on the current type, the arrow keys move, Enter or Space picks.
 */
export function ChartTypePicker({ value, onPick }: { value: ChartType; onPick: (t: ChartType) => void }): JSX.Element {
  const [focusAt, setFocusAt] = useState<ChartType>(value);
  useEffect(() => setFocusAt(value), [value]);
  const box = useRef<HTMLDivElement>(null);
  const onKey = (e: ReactKeyboardEvent) => {
    const i = CHART_TYPES.indexOf(focusAt);
    const cols = (() => {
      const btns = box.current?.querySelectorAll<HTMLButtonElement>('button');
      if (!btns || btns.length < 2) return 1;
      const top = btns[0].offsetTop;
      let n = 0;
      for (const b of btns) { if (b.offsetTop !== top) break; n++; }
      return Math.max(1, n);
    })();
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' ? cols : e.key === 'ArrowUp' ? -cols
      : e.key === 'Home' ? -i : e.key === 'End' ? CHART_TYPES.length - 1 - i : 0;
    e.stopPropagation();
    // picked here, not on the button's own keyup: the canvas holds Space for panning
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (focusAt !== value) onPick(focusAt); return; }
    if (!d) return;
    e.preventDefault();
    const j = Math.max(0, Math.min(CHART_TYPES.length - 1, i + d));
    setFocusAt(CHART_TYPES[j]);
    box.current?.querySelector<HTMLButtonElement>(`button[data-type="${CHART_TYPES[j]}"]`)?.focus();
  };
  return (
    <div ref={box} className="ce-types" role="group" aria-label="Chart type" onKeyDown={onKey}>
      {CHART_TYPES.map((t) => (
        <button key={t} type="button" className="ce-type" data-type={t} aria-pressed={t === value} aria-label={TYPE_LABEL[t]}
                title={TYPE_LABEL[t]} tabIndex={t === focusAt ? 0 : -1}
                onFocus={() => setFocusAt(t)} onClick={() => { if (t !== value) onPick(t); }}>
          {TYPE_GLYPH[t]}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────────────────────────────── design

export function PresetChips({ value, onPick, label = 'Design preset' }: { value: ChartPreset; onPick: (p: ChartPreset) => void; label?: string }): JSX.Element {
  return (
    <div className="cp-row" role="group" aria-label={label}>
      {CHART_PRESETS.map((p) => (
        <button key={p} type="button" className="cp-chip" aria-pressed={value === p} title={PRESET_LABEL[p].hint} onClick={() => onPick(p)}>
          {PRESET_LABEL[p].label}
        </button>
      ))}
    </div>
  );
}

const PAL_PREVIEW: Record<string, string[]> = {
  brand: ['#2563EB', '#14B8A6', '#F59E0B', '#E11D48', '#8B5CF6'],
  vivid: ['#257DE0', '#F47230', '#00B894', '#F2A600', '#EE7FAC'],
  spectrum: ['#06B6D4', '#3B82F6', '#8B5CF6', '#EC4899', '#F59E0B'],
  cool: ['#1D4ED8', '#0EA5E9', '#14B8A6', '#6366F1', '#38BDF8'],
  warm: ['#DC2626', '#F97316', '#F59E0B', '#E11D48', '#D97706'],
};

export function Palettes({ spec, onPick }: { spec: ChartSpec; onPick: (p: string) => void }): JSX.Element {
  const ready = useChartsReady();
  const theme = useEditor((s) => s.doc.theme) ?? THEME;
  const cur = Array.isArray(spec.palette) ? 'custom' : spec.palette ?? 'theme';
  const colours = (p: string): string[] => {
    const lib = chartLib();
    if (ready && lib) {
      const env = lib.chartEnv(theme, 100, 100);
      return lib.chartPalette({ palette: p as ChartSpec['palette'] }, env).slice(0, 5);
    }
    return PAL_PREVIEW[p] ?? theme.palette?.slice(0, 5) ?? [];
  };
  return (
    <div className="cp-pal" role="group" aria-label="Palette">
      {CHART_PALETTES.map((p) => (
        <button key={p} type="button" aria-pressed={cur === p} onClick={() => onPick(p)} title={p === 'theme' ? 'The document theme’s series colours' : p === 'vivid' ? 'Colour-blind-validated categorical set, with dark-mode steps' : `The ${p} palette`}>
          <i>{colours(p).map((c, k) => <span key={k} style={{ background: c }} />)}</i>
          {p[0].toUpperCase() + p.slice(1)}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────────────────────────────── data

export function CsvImport({ onRows, label = 'Import CSV' }: { onRows: (rows: (string | number | null)[][]) => void; label?: string }): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="cp-btn" title="Import a .csv or .tsv file" onClick={() => input.current?.click()}>
        <Icon name="upload" size={12} /> {label}
      </button>
      <input ref={input} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" hidden
             onChange={async (e) => {
               const f = e.target.files?.[0];
               e.target.value = '';
               if (!f) return;
               const rows = rowsFromCsv(await f.text());
               if (rows.length >= 2) onRows(rows);
             }} />
    </>
  );
}

/**
 * The data grid: the first row is the header, the first column the category.
 * Cells edit locally and commit when one loses focus (one undo step, and the
 * chart morphs to the new values). Scrolls sideways inside itself.
 */
export function DataGrid({ node, spec, autoFocus }: { node: DNode; spec: ChartSpec; autoFocus?: boolean }): JSX.Element {
  const csv = useMemo(() => chartDataToCsv(spec.data), [spec.data]);
  const parse = (s: string) => rowsFromCsv(s).map((r) => r.map((c) => (c === null ? '' : String(c))));
  const [rows, setRows] = useState<string[][]>(() => parse(csv));
  useEffect(() => { setRows(parse(csv)); }, [csv]);
  const [paste, setPaste] = useState('');
  const table = useRef<HTMLTableElement>(null);
  const cancel = useRef(false);
  useEffect(() => { if (autoFocus) table.current?.querySelector<HTMLInputElement>('input[data-rc="1:1"]')?.focus({ preventScroll: true }); }, [autoFocus]);
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const commit = (next: string[][], label = 'Chart data') => {
    const clean = next.filter((r) => r.some((c) => c.trim() !== ''));
    // focus leaving an unchanged grid is not an edit (and must not reshape the data)
    if (clean.length && chartDataToCsv({ rows: clean }) !== csv) setChartSpec(node.id, { data: { rows: clean } }, label);
  };
  const edit = (r: number, c: number, v: string) => setRows((cur) => cur.map((row, i) => (i === r ? Array.from({ length: cols }, (_, j) => (j === c ? v : row[j] ?? '')) : row)));
  const move = (e: ReactKeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    // Esc drops the uncommitted edit and lets the key through (it closes the larger editor)
    if (e.key === 'Escape') { cancel.current = true; setRows(parse(csv)); e.currentTarget.blur(); return; }
    e.stopPropagation();
    const to = e.key === 'Enter' || e.key === 'ArrowDown' ? [r + 1, c] : e.key === 'ArrowUp' ? [r - 1, c] : null;
    if (!to) return;
    e.preventDefault();
    if (e.key === 'Enter' && to[0] >= rows.length) { commit(rows); return; }
    table.current?.querySelector<HTMLInputElement>(`input[data-rc="${to[0]}:${to[1]}"]`)?.focus();
  };
  const hint = CHART_HINT[chartTypeOf(spec)];
  return (
    <>
      <div className="cp-grid-wrap">
        <table ref={table} className="cp-table" aria-label="Chart data: the first row is the header, the first column the category">
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                <th scope="row">{r === 0 ? '' : r}</th>
                {Array.from({ length: cols }, (_, c) => (
                  <td key={c}>
                    <input data-rc={`${r}:${c}`} value={row[c] ?? ''} aria-label={r === 0 ? `Header, column ${c + 1}` : `Row ${r}, ${row[0] || `column 1`}: ${rows[0]?.[c] || `column ${c + 1}`}`}
                           onChange={(e) => edit(r, c, e.target.value)} onBlur={() => { if (cancel.current) { cancel.current = false; return; } commit(rows); }} onKeyDown={(e) => move(e, r, c)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="cp-row" style={{ marginTop: 6 }}>
        <button type="button" className="cp-btn" title="Add a row (a category)" onClick={() => {
          setRows([...rows, Array(cols).fill('')]);
          setTimeout(() => table.current?.querySelector<HTMLInputElement>(`input[data-rc="${rows.length}:0"]`)?.focus(), 0);
        }}>+ Row</button>
        <button type="button" className="cp-btn" title="Add a column (a series)" onClick={() => { const next = rows.map((r, i) => [...r, i === 0 ? `Series ${cols}` : '']); setRows(next); commit(next, 'Add series'); }}>+ Series</button>
        <button type="button" className="cp-btn" title="Remove the last row" disabled={rows.length <= 2} onClick={() => { const next = rows.slice(0, -1); setRows(next); commit(next, 'Remove row'); }}>− Row</button>
        <button type="button" className="cp-btn" title="Remove the last series" disabled={cols <= 2} onClick={() => { const next = rows.map((r) => r.slice(0, cols - 1)); setRows(next); commit(next, 'Remove series'); }}>− Series</button>
        <CsvImport onRows={(r) => setChartSpec(node.id, { data: { rows: r } }, 'Import chart data')} />
      </div>
      {hint ? <p className="cp-note">{hint}</p> : null}
      <textarea className="cp-paste" style={{ marginTop: 6 }} value={paste} aria-label="Paste CSV or TSV to replace the data"
                placeholder="Paste CSV / TSV here to replace the data"
                onChange={(e) => {
                  const v = e.target.value;
                  setPaste(v);
                  if (looksLikeChartData(v)) { setChartSpec(node.id, { data: { rows: rowsFromCsv(v) } }, 'Paste chart data'); setPaste(''); }
                }}
                onKeyDown={stop} />
    </>
  );
}

/**
 * The data grid where it fits (the Inspector), with an Expand button that
 * moves it into a larger floating editor beside the right panel — the canvas
 * stays in view, so each commit shows the chart morph.
 */
export function DataEditor({ node, spec }: { node: DNode; spec: ChartSpec }): JSX.Element {
  const [big, setBig] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => { setBig(false); setTimeout(() => opener.current?.focus(), 0); };
  useEffect(() => { setBig(false); }, [node.id]);
  return (
    <>
      {big ? (
        <div className="ce-moved">
          <span>Editing in the larger data editor</span>
          <button type="button" className="cp-btn" onClick={close}>Bring back</button>
        </div>
      ) : (
        <>
          <div className="cp-row" style={{ justifyContent: 'flex-end', marginBottom: 4 }}>
            <button ref={opener} type="button" className="cp-btn icon" title="Open the data in a larger editor beside this panel" aria-label="Expand the data editor" onClick={() => setBig(true)}>
              <Icon name="fit" size={12} /> Expand
            </button>
          </div>
          <DataGrid node={node} spec={spec} />
        </>
      )}
      {big ? <FloatingData node={node} spec={spec} onClose={close} /> : null}
    </>
  );
}

function FloatingData({ node, spec, onClose }: { node: DNode; spec: ChartSpec; onClose: () => void }): JSX.Element {
  const rightW = useUI((s) => (s.inspectorOpen ? s.rightWidth : 0));
  const vw = typeof window === 'undefined' ? 1200 : window.innerWidth;
  // anchored to the right panel's left edge; on a narrow window it takes the width
  const narrow = vw - rightW < 420;
  const style = narrow
    ? { left: 8, right: 8, top: 56, maxHeight: 'calc(100vh - 80px)' }
    : { right: rightW + 10, top: 64, width: Math.min(640, vw - rightW - 40), maxHeight: 'calc(100vh - 120px)' };
  return createPortal(
    <div className="ce-float" role="dialog" aria-label={`Data of the ${TYPE_LABEL[chartTypeOf(spec)]} chart`} style={style}
         onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <header>
        <Icon name="table" size={13} />
        <span>Chart data</span>
        <button type="button" className="mini" title="Close (Esc)" aria-label="Close the data editor" onClick={onClose}><Icon name="close" size={12} /></button>
      </header>
      <DataGrid node={node} spec={spec} autoFocus />
    </div>,
    document.body,
  );
}

// ───────────────────────────────────────────────── motion

const DURATIONS = [{ value: 'fast', label: 'Fast' }, { value: 'normal', label: 'Normal' }, { value: 'slow', label: 'Slow' }];
const ENTRY_LABEL: Record<string, string> = { auto: 'Natural (per type)', grow: 'Grow', draw: 'Draw', sweep: 'Sweep', fade: 'Fade in', rise: 'Rise', none: 'None' };

/** Entry, duration, easing, stagger, story and captions; "still" turns it off everywhere. */
export function MotionControls({ spec, onChange, id }: { spec: ChartSpec; onChange: (a: ChartSpec['animation']) => void; id: string }): JSX.Element {
  const motionOn = useChartMotion();
  const [pref, setPref] = useState(chartMotionPref());
  const a: ChartAnimation = spec.animation || {};
  const off = spec.animation === false;
  const patch = (p: Partial<ChartAnimation>) => {
    const next: ChartAnimation = { ...a, ...p };
    for (const k of Object.keys(next) as (keyof ChartAnimation)[]) if (next[k] === undefined) delete next[k];
    onChange(Object.keys(next).length ? next : undefined);
    setTimeout(() => playChart(id), 30);
  };
  const type = chartTypeOf(spec);
  const sel = (label: string, value: string, options: { value: string; label: string }[], on: (v: string) => void, title?: string) => (
    <label className="cp-field" title={title}>
      {label}
      <select className="inp sel" value={value} disabled={off} onChange={(e) => on(e.target.value)} onKeyDown={stop}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
  return (
    <>
      <label className="chk" style={{ alignItems: 'flex-start', lineHeight: 1.35, marginBottom: 8 }}
             title="Off keeps the chart still everywhere: the HTML page, the presenter, the HTML deck and PowerPoint">
        <input type="checkbox" checked={!off} style={{ marginTop: 1 }} onChange={(e) => { onChange(e.target.checked ? undefined : false); if (e.target.checked) setTimeout(() => playChart(id), 30); }} />
        <span>This chart moves <span style={{ color: 'var(--c-text-mute)' }}>— HTML page, presenter, HTML deck, PowerPoint entrance</span></span>
      </label>
      {sel('Entry', a.entry ?? 'auto', CHART_ENTRIES.filter((e) => e !== 'none').map((e) => ({ value: e, label: ENTRY_LABEL[e] })), (v) => patch({ entry: v === 'auto' ? undefined : v as ChartAnimation['entry'] }), 'Bars grow, lines draw, slices sweep; fade and rise move the whole chart')}
      {sel('Duration', typeof a.duration === 'string' ? a.duration : 'normal', DURATIONS, (v) => patch({ duration: v === 'normal' ? undefined : v as ChartAnimation['duration'] }))}
      {sel('Easing', a.easing ?? 'smooth', CHART_EASINGS.map((e) => ({ value: e, label: e[0].toUpperCase() + e.slice(1) })), (v) => patch({ easing: v === 'smooth' ? undefined : v as ChartAnimation['easing'] }))}
      {sel('Stagger', a.stagger ?? 'points', [{ value: 'points', label: 'Point by point' }, { value: 'series', label: 'Series by series' }, { value: 'none', label: 'All at once' }], (v) => patch({ stagger: v === 'points' ? undefined : v as ChartAnimation['stagger'] }))}
      {sel('Story', a.story ?? 'none', [{ value: 'none', label: 'Off — the whole chart' }, { value: 'series', label: 'Series one by one' }, { value: 'points', label: 'Categories one by one' }], (v) => patch({ story: v === 'none' ? undefined : v as ChartAnimation['story'] }), 'Step through it: → in the presenter, click or → on the HTML page')}
      {a.story ? <Captions value={a.captions ?? []} onCommit={(c) => patch({ captions: c.length ? c : undefined })} /> : null}
      <div className="cp-row" style={{ marginTop: 2 }}>
        <button type="button" className="cp-btn" disabled={off} title="Play the entry on the canvas" onClick={() => playChart(id)}>
          <Icon name="play" size={11} /> Play
        </button>
        <label className="chk" title="Charts move on this canvas and in the presenter (always still under reduced motion)" style={{ marginLeft: 'auto' }}>
          <input type="checkbox" checked={pref} onChange={(e) => { setChartMotion(e.target.checked); setPref(e.target.checked); }} />
          <span>Motion on canvas</span>
        </label>
      </div>
      {!motionOn ? <p className="cp-note">Motion is off on this canvas{pref ? ' (your system asks for reduced motion)' : ''}; exports still carry it.</p> : null}
      {['heatmap', 'treemap', 'sankey', 'sunburst', 'gauge', 'scatter', 'candlestick', 'kpi'].includes(type) && a.story ? <p className="cp-note">A {TYPE_LABEL[type]} has no steps to reveal; it enters whole.</p> : null}
    </>
  );
}

function Captions({ value, onCommit }: { value: string[]; onCommit: (c: string[]) => void }): JSX.Element {
  const text = value.join('\n');
  const [local, setLocal] = useState(text);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setLocal(text); }, [text]);
  return (
    <label className="cp-field" title="One caption per step, one per line: shown as the subtitle while the step is on" style={{ alignItems: 'start' }}>
      Captions
      <textarea className="cp-paste" style={{ minHeight: 48 }} value={local} placeholder="One per step"
                onFocus={() => { focused.current = true; }}
                onChange={(e) => setLocal(e.target.value)}
                onBlur={() => { focused.current = false; if (local !== text) onCommit(local ? local.split('\n') : []); }}
                onKeyDown={stop} />
    </label>
  );
}

// ───────────────────────────────────────────────── annotations

const ANN_LABEL: Record<string, string> = { target: 'Target line', average: 'Average line', max: 'Pin the max', min: 'Pin the min', point: 'Pin a point', band: 'Shaded band', callout: 'Callout' };

/** Target / average lines, max / min / point pins, bands and callouts. */
export function AnnotationsEditor({ spec, onChange }: { spec: ChartSpec; onChange: (l: ChartAnnotation[]) => void }): JSX.Element {
  const list = spec.annotations ?? [];
  const cats = useMemo(() => {
    const rows = rowsFromCsv(chartDataToCsv(spec.data));
    return rows.slice(1).map((r) => String(r[0] ?? ''));
  }, [spec.data]);
  const put = (i: number, p: Partial<ChartAnnotation>) => onChange(list.map((a, k) => (k === i ? { ...a, ...p } : a)));
  const num = (v: string): number | undefined => (v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
  const [adding, setAdding] = useState<ChartAnnotation['kind']>('max');
  return (
    <>
      {list.map((a, i) => (
        <div key={i} className="cp-ann">
          <select className="inp sel" value={a.kind} aria-label={`Annotation ${i + 1} kind`} onKeyDown={stop}
                  style={['max', 'min', 'average'].includes(a.kind) ? { gridColumn: '1 / 3' } : undefined}
                  onChange={(e) => put(i, { kind: e.target.value as ChartAnnotation['kind'] })}>
            {CHART_ANNOTATIONS.map((k) => <option key={k} value={k}>{ANN_LABEL[k]}</option>)}
          </select>
          {a.kind === 'target' || a.kind === 'band' ? (
            <Draft type="number" value={a.value === undefined ? '' : String(a.value)} placeholder={a.kind === 'band' ? 'from' : 'value'}
                   label={a.kind === 'band' ? 'Band from' : 'Target value'} onCommit={(v) => put(i, { value: num(v) })} />
          ) : a.kind === 'point' || a.kind === 'callout' ? (
            <select className="inp sel" value={a.at ?? ''} aria-label="Category" onKeyDown={stop} onChange={(e) => put(i, { at: e.target.value || undefined })}>
              <option value="">(the highest)</option>
              {cats.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : null}
          <button type="button" className="mini" title="Remove" aria-label={`Remove annotation ${i + 1}`} onClick={() => onChange(list.filter((_, k) => k !== i))}>
            <Icon name="close" size={11} />
          </button>
          {a.kind === 'band' ? (
            <Draft type="number" value={a.to === undefined ? '' : String(a.to)} placeholder="to" label="Band to" onCommit={(v) => put(i, { to: num(v) })} />
          ) : null}
          <Draft className={a.kind === 'band' ? 'inp' : 'inp full'} value={a.label ?? ''} placeholder={a.kind === 'callout' ? 'The sentence to pin' : 'Label (optional)'}
                 label="Annotation label" onCommit={(v) => put(i, { label: v || undefined })} />
        </div>
      ))}
      <div className="cp-row">
        <select className="inp sel" style={{ flex: '1 1 0', minWidth: 0 }} value={adding} aria-label="Kind of annotation to add" onKeyDown={stop}
                onChange={(e) => setAdding(e.target.value as ChartAnnotation['kind'])}>
          {CHART_ANNOTATIONS.map((k) => <option key={k} value={k}>{ANN_LABEL[k]}</option>)}
        </select>
        <button type="button" className="cp-btn" onClick={() => onChange([...list, { kind: adding }])}>+ Add</button>
      </div>
      {!list.length ? <p className="cp-note">Point at what matters: a target line, the peak, a callout on the one bar the title talks about.</p> : null}
    </>
  );
}
