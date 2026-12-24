/**
 * Left panel — shape library. Thumbnails are drawn with the renderer's own
 * `SHAPES[kind].path()` so the palette can never drift from the canvas.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import type { Rect, ShapeKind } from '../engine/types';
import { SHAPES, SHAPE_GROUPS } from '../engine/shapes';
import { THEME } from '../engine/theme';
import { useEditor } from '../engine/store';
import { Icon } from './icons';
import { isCoarse } from './responsive';
import { inkIsFaint, LIGHT_TILE } from './thumbInk';
import { useUI } from './uiState';
import { viewCentre } from '../assets/images';

export const SHAPE_DND_TYPE = 'application/x-shape';
/** Parallel payload carried alongside SHAPE_DND_TYPE when the drag is an icon.
 *  The canvas only ever reads SHAPE_DND_TYPE; the icon id is picked up by the
 *  node-init the Icons panel arms on dragstart. */
export const ICON_DND_TYPE = 'application/x-icon';

/** Fit the shape's natural aspect into a w×h box with a small margin. */
function thumbRect(kind: ShapeKind, w: number, h: number, pad = 5): Rect {
  const [nw, nh] = SHAPES[kind].size ?? [180, 84];
  const aw = w - pad * 2;
  const ah = h - pad * 2;
  const k = Math.min(aw / nw, ah / nh);
  const rw = Math.max(6, nw * k);
  const rh = Math.max(6, nh * k);
  return { x: (w - rw) / 2, y: (h - rh) / 2, w: rw, h: rh };
}

/**
 * Decor, reduced to what a 46×30 tile can actually show.
 *
 * `decor` is authored for a full-size node, so its type is sized in absolute
 * pixels: a figure banner's classification badge is about 110px of
 * text. Dropped into a thumbnail it does not shrink — it runs straight out of
 * the tile and prints itself across the rest of the figure kit, which is
 * exactly what it was doing. The thumb is `aria-hidden` decoration whose job
 * is to show the *shape*, so the copy is dropped here rather than scaled, and
 * the tile clips anything else that tries to leave.
 */
function thumbDecor(markup: string): string {
  return markup
    .replace(/<text\b[^>]*>[\s\S]*?<\/text>/g, '')
    .replace(/<text\b[^>]*\/>/g, '');
}

export function ShapeThumb({
  kind, w = 46, h = 30,
}: { kind: ShapeKind; w?: number; h?: number }): JSX.Element {
  if (kind === 'chart') return <ChartThumb w={w} h={h} />;
  const def = SHAPES[kind];
  const r = thumbRect(kind, w, h);
  const st = THEME.node[kind] ?? THEME.node.process;
  const d = def.path(r, { radius: st.radius });
  const decor = def.decor ? thumbDecor(def.decor(r)) : undefined;
  // navy on the dark panel: kept, but given a halo there (see thumbInk.ts)
  const inks = d ? [st.fill, st.stroke] : [st.color ?? '#8FA6BC'];
  const faint = inkIsFaint(inks);
  const faintLight = inkIsFaint(inks, LIGHT_TILE);
  return (
    <svg className={'thumb' + (faint ? ' faint-ink' : '') + (faintLight ? ' faint-ink-light' : '')} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <g
        stroke={st.stroke && st.stroke !== 'none' ? st.stroke : '#7C93AB'}
        strokeWidth={1.4}
        fill={st.fill && st.fill !== 'none' ? st.fill : 'transparent'}
        color={st.stroke ?? '#7C93AB'}
        vectorEffect="non-scaling-stroke"
      >
        {d ? <path d={d} /> : (
          <text className="thumb-aa" x={w / 2} y={h / 2 + 4} textAnchor="middle" fontSize="12" fill={st.color ?? '#8FA6BC'} stroke="none">
            Aa
          </text>
        )}
        {decor ? <g dangerouslySetInnerHTML={{ __html: decor }} /> : null}
      </g>
    </svg>
  );
}

/** A chart's tile: four rounded bars on a baseline, in the theme's first two series colours. */
function ChartThumb({ w, h }: { w: number; h: number }): JSX.Element {
  const bars = [0.45, 0.75, 0.6, 0.95];
  const bw = (w - 14) / (bars.length * 1.7);
  const base = h - 5;
  return (
    <svg className="thumb" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <line x1={5} y1={base + 0.5} x2={w - 5} y2={base + 0.5} stroke="#7C93AB" strokeWidth={1} />
      {bars.map((k, i) => (
        <rect key={i} x={7 + i * bw * 1.7} y={base - (h - 10) * k} width={bw} height={(h - 10) * k} rx={1.5}
              fill={i % 2 ? '#2BB3A3' : '#3B82D6'} />
      ))}
    </svg>
  );
}

export function ShapeButton({ kind, onPick }: { kind: ShapeKind; onPick?: (k: ShapeKind) => void }): JSX.Element {
  const pending = useEditor((s) => s.pendingShape);
  const tool = useEditor((s) => s.tool);
  const setPendingShape = useEditor((s) => s.setPendingShape);
  const active = pending === kind && tool === 'shape';
  return (
    <button
      type="button"
      className={'shape-btn' + (active ? ' active' : '')}
      title={`${SHAPES[kind].label} — click to arm, or drag onto the canvas`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SHAPE_DND_TYPE, kind);
        e.dataTransfer.setData('text/plain', kind);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={() => {
        // A finger cannot drag out of a panel (HTML5 drag is mouse-only), and
        // arming a tool for a second tap behind a sheet is a hidden step: a tap
        // puts the shape in the middle of the view, selected, and lowers the
        // library on a phone so it can be seen.
        if (isCoarse() && !onPick) {
          const ed = useEditor.getState();
          const id = ed.addNode(kind, viewCentre());
          ed.select({ nodes: [id], edges: [] });
          const ui = useUI.getState();
          if (document.documentElement.dataset.ff === 'phone' && ui.leftOpen) ui.toggleLeft();
          return;
        }
        setPendingShape(kind); onPick?.(kind);
      }}
    >
      <ShapeThumb kind={kind} />
      <span className="shape-l">{SHAPES[kind].label}</span>
    </button>
  );
}

export default function ShapePalette(): JSX.Element {
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return Object.entries(SHAPE_GROUPS)
      .map(([name, kinds]) => [
        name,
        kinds.filter((k) => !needle || SHAPES[k].label.toLowerCase().includes(needle) || k.includes(needle)),
      ] as [string, ShapeKind[]])
      .filter(([, kinds]) => kinds.length > 0);
  }, [q]);

  return (
    <div className="palette">
      <div className="panel-search">
        <Icon name="search" size={13} />
        <input
          className="inp"
          placeholder="Filter shapes"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        {q ? (
          <button type="button" className="mini" onClick={() => setQ('')} title="Clear">
            <Icon name="close" size={11} />
          </button>
        ) : null}
      </div>

      <div className="panel-scroll">
        {groups.map(([name, kinds]) => (
          <section key={name} className="shape-group">
            <h3 className="group-t">{name}</h3>
            <div className="shape-grid">
              {kinds.map((k) => <ShapeButton key={k} kind={k} />)}
            </div>
          </section>
        ))}
        {!groups.length ? <p className="empty">No shapes match “{q}”.</p> : null}
      </div>

      <footer className="panel-foot">
        {isCoarse() ? 'Tap a shape to add it to the middle of the view.' : 'Drag a shape onto the canvas, or click to arm the shape tool.'}
      </footer>
    </div>
  );
}
