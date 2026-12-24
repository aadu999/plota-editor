/**
 * The light half of the chart module: what code outside the lazily loaded
 * renderer needs synchronously (the HTML page's read-outs, the ops, the
 * inspector) — the type a spec draws and how a value is printed. The option
 * compiler (`compile.ts`) loads with ECharts (`echartsLib.ts`).
 */
import type { ChartSpec, ChartType } from './types.ts';
import { suggestChartType } from './data.ts';

export const CHART_FONT = "'Inter Display', Inter, -apple-system, system-ui, sans-serif";

/** The type a spec is drawn as (explicit, else suggested from the data). */
export function chartTypeOf(spec: ChartSpec): ChartType {
  return spec.type ?? suggestChartType(spec.data ?? {});
}

const CURRENCY = /^[$€£¥₹]$/;

function group(n: number, decimals: number): string {
  const s = Math.abs(n).toFixed(decimals);
  const [i, f] = s.split('.');
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (n < 0 ? '−' : '') + g + (f && /[1-9]/.test(f) ? '.' + f.replace(/0+$/, '') : '');
}

/** 1234 → "1,234", 1234567 → "1.2M" (compact), with the unit as prefix or suffix. */
export function formatValue(v: number | null | undefined, unit = '', compact = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  const a = Math.abs(v);
  let s: string;
  if (compact && a >= 1e9) s = group(v / 1e9, a >= 1e10 ? 0 : 1) + 'B';
  else if (compact && a >= 1e6) s = group(v / 1e6, a >= 1e7 ? 0 : 1) + 'M';
  else if (compact && a >= 1e4) s = group(v / 1e3, a >= 1e5 ? 0 : 1) + 'k';
  else s = group(v, a >= 100 ? 0 : a >= 10 ? 1 : 2);
  if (!unit) return s;
  if (CURRENCY.test(unit)) return s.startsWith('−') ? '−' + unit + s.slice(1) : unit + s;
  return /^[%°‰]$/.test(unit) ? s + unit : `${s} ${unit}`;
}
