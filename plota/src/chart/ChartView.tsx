/**
 * A chart node on the editor canvas (and in the presenter, which is the
 * canvas). Three ways to draw it, cheapest first:
 *
 *  - still: the cached server-side SVG — every chart, always, when motion is
 *    off (the preference, `prefers-reduced-motion`) or ECharts is not loaded;
 *  - live: a real ECharts instance (SVG renderer) in a foreignObject, while
 *    the chart is on screen — data and style edits morph from one state to
 *    the next, Play replays the entry, a story steps series by series. At
 *    most `LIVE_MAX` at once; the rest stay still;
 *  - animated SVG: when a chart must play but has no live slot, the
 *    server-side render with its CSS keyframes, remounted per play.
 *
 * The first frame a live chart draws is still (opening a document does not
 * set every chart dancing); it enters when it was just inserted, played, or
 * its slide appears in the presenter.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { DNode, Theme } from '../engine/types';
import { useUI } from '../ui/uiState';
import { chartLib, chartMarkup, chartSpecOf } from './render';
import { useChartMotion, useChartPlay } from './motion';

const LIVE_MAX = 8;
let liveCount = 0;

function useOnScreen(ref: React.RefObject<Element | null>, enabled: boolean): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver !== 'function') { setOn(false); return; }
    const io = new IntersectionObserver((es) => setOn(es.some((e) => e.isIntersecting)), { rootMargin: '80px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled]);
  return on;
}

interface Props {
  n: DNode;
  theme: Theme | undefined;
  ground?: string;
  /** the still render (already computed by the node view) */
  svg: string;
  ready: boolean;
}

export function ChartView({ n, theme, ground, svg, ready }: Props): JSX.Element {
  const motion = useChartMotion();
  const play = useChartPlay(n.id);
  const presenting = useUI((s) => s.presenting);
  const anchor = useRef<SVGGElement>(null);
  const spec = chartSpecOf(n);
  const moves = motion && ready && spec.animation !== false;
  const visible = useOnScreen(anchor, moves);
  const [slot, setSlot] = useState(false);
  useEffect(() => {
    if (!moves || !visible || liveCount >= LIVE_MAX) { setSlot(false); return; }
    liveCount++;
    setSlot(true);
    return () => { liveCount--; };
  }, [moves, visible]);

  const live = moves && visible && slot;
  const wantsPlay = moves && (play.nonce > 0 || presenting);
  return (
    <g ref={anchor} transform={`translate(${n.x} ${n.y})`} data-chart="" style={{ pointerEvents: 'none' }}>
      {live
        ? <LiveChart n={n} theme={theme} ground={ground} nonce={play.nonce} step={play.step} enter={wantsPlay} />
        : wantsPlay
          ? <g key={`p${play.nonce}-${play.step}`} dangerouslySetInnerHTML={{ __html: chartMarkup(n, theme, ground, play.step >= 0 ? { frame: play.step } : {}).svg }} />
          : <g dangerouslySetInnerHTML={{ __html: svg }} />}
    </g>
  );
}

function LiveChart({ n, theme, ground, nonce, step, enter }: {
  n: DNode; theme: Theme | undefined; ground?: string; nonce: number; step: number; enter: boolean;
}): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const inst = useRef<ReturnType<NonNullable<ReturnType<typeof chartLib>>['liveChart']> | null>(null);
  const seen = useRef<{ nonce: number; first: boolean }>({ nonce, first: true });
  const w = Math.max(40, Math.round(n.w));
  const h = Math.max(30, Math.round(n.h));

  useLayoutEffect(() => {
    const lib = chartLib();
    if (!lib || !host.current) return;
    inst.current = lib.liveChart(host.current, w, h);
    return () => { inst.current?.dispose(); inst.current = null; };
    // the instance lives as long as the node is live; size changes resize it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { inst.current?.resize(w, h); }, [w, h]);

  useEffect(() => {
    const lib = chartLib();
    const c = inst.current;
    if (!lib || !c) return;
    const t = ground && theme && ground !== theme.canvasBg ? { ...theme, canvasBg: ground } : theme;
    const env = lib.chartEnv(t, w, h, n.style);
    const base = chartSpecOf(n);
    const spec = n.text ? { ...base, title: n.text } : base;
    const replay = seen.current.nonce !== nonce;
    const first = seen.current.first;
    seen.current = { nonce, first: false };
    if (first && !enter) {
      // opened, not played: the still frame, then motion for every later change
      c.set(lib.compileChart(spec, env), { replay: true });
      return;
    }
    c.set(lib.compileChart(spec, env, undefined, step >= 0 ? { frame: step } : {}), { replay: replay || first });
  }, [n, theme, ground, w, h, nonce, step, enter]);

  return (
    <foreignObject x={0} y={0} width={w} height={h} style={{ overflow: 'visible', pointerEvents: 'none' }}>
      <div ref={host} style={{ width: w, height: h, pointerEvents: 'none' }} />
    </foreignObject>
  );
}
