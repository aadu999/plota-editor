/**
 * The Apache ECharts build Plota uses: the core, the chart series the
 * spec's twenty types draw with, mark lines / points / areas for annotations, the components they need and the SVG renderer — tree-shaken.
 * Only ever reached through a dynamic `import()` (`render.ts`), so the web
 * app keeps it in a lazy chunk and the editor's first paint pays nothing.
 *
 * Text is measured with Plota's own Inter metrics, not a canvas: the browser,
 * the MCP server and the CLI then lay a chart out identically, so a chart's
 * cached SVG is the same everywhere.
 */
import * as echarts from 'echarts/core';
import {
  BarChart, LineChart, PieChart, ScatterChart, RadarChart, FunnelChart, GaugeChart, HeatmapChart,
  TreemapChart, SankeyChart, SunburstChart, CandlestickChart,
} from 'echarts/charts';
import {
  GridComponent, TitleComponent, LegendComponent, VisualMapComponent, RadarComponent,
  MarkLineComponent, MarkPointComponent, MarkAreaComponent,
} from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { UniversalTransition } from 'echarts/features';
import { textWidth } from '../style/interMetrics.ts';

// the option compiler travels with the library: the editor's first chunk carries neither
export { compileChart, chartEnv, chartPalette, chartStorySteps, chartTiming } from './compile.ts';

echarts.use([
  BarChart, LineChart, PieChart, ScatterChart, RadarChart, FunnelChart, GaugeChart, HeatmapChart,
  TreemapChart, SankeyChart, SunburstChart, CandlestickChart,
  GridComponent, TitleComponent, LegendComponent, VisualMapComponent, RadarComponent,
  MarkLineComponent, MarkPointComponent, MarkAreaComponent, SVGRenderer, UniversalTransition,
]);

echarts.setPlatformAPI({
  measureText(text: string, font?: string) {
    const f = font ?? '';
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(f)?.[1] ?? 12);
    const w = /\bbold(er)?\b/.test(f) ? 700 : Number(/\b([1-9]00)\b/.exec(f)?.[1] ?? 400);
    return { width: textWidth(String(text ?? ''), size, w) };
  },
});

export interface SsrChart { renderToSVGString(): string; dispose(): void; setOption(o: unknown): void }

/** Server-side render one option to an SVG document string. */
export function renderOption(option: Record<string, unknown>, width: number, height: number): string {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height }) as unknown as SsrChart;
  try {
    chart.setOption(option);
    return chart.renderToSVGString();
  } finally {
    chart.dispose();
  }
}

/**
 * A live chart in an element (the editor canvas): ECharts' own SVG renderer,
 * so data edits morph from one state to the next. `play` restarts the entry.
 */
export interface LiveChart {
  set(option: Record<string, unknown>, o?: { replay?: boolean }): void;
  resize(w: number, h: number): void;
  dispose(): void;
}

const REPLACED = ['series', 'xAxis', 'yAxis', 'title', 'legend', 'radar', 'visualMap', 'grid'];

export function liveChart(el: HTMLElement, width: number, height: number): LiveChart {
  const chart = echarts.init(el, null, { renderer: 'svg', width, height });
  return {
    set(option, o = {}) {
      if (o.replay) chart.clear();
      // every component gets a stable id: what is still there morphs into its new
      // state, what is gone leaves, what is new enters
      const keyed: Record<string, unknown> = { ...option };
      for (const k of REPLACED) {
        const v = keyed[k];
        if (v === undefined) continue;
        keyed[k] = (Array.isArray(v) ? v : [v]).map((c, i) => ({ ...(c as object), id: `${k}${i}` }));
      }
      chart.setOption(keyed, { replaceMerge: REPLACED });
    },
    resize(w, h) { chart.resize({ width: w, height: h, animation: { duration: 0 } }); },
    dispose() { chart.dispose(); },
  };
}

/** Server-side render with motion: the entry as CSS keyframes inside the SVG. */
export function renderOptionAnimated(option: Record<string, unknown>, width: number, height: number): string {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height }) as unknown as SsrChart;
  try {
    chart.setOption(option);
    return chart.renderToSVGString();
  } finally {
    chart.dispose();
  }
}
