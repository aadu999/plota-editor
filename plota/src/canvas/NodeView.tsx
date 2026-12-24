import React from 'react';
import { fontStack } from '../style/fontStack';
import type { DNode, Rect, Theme, NodeStyle } from '../engine/types';
import { SHAPES, shapePath, shapeInset } from '../engine/shapes';
import { useEditor } from '../engine/store';
import { labelGeometry, runAttrs } from '../style/labelGeometry';
import { iconTileIconBox } from '../style/iconTileGeometry';
import { backdropFor, fillAlpha, fillOpacityAttr } from '../colour/transparency';
import { borderSegments } from '../style/borderGeometry';
import type { RichRun } from '../style/richText';
import { noteOf } from '../data/props';
import { isContainerKind } from '../engine/transform';
import { resolveBadgeLayout } from '../engine/badge';
import { chartMarkup, chartsReady, loadCharts, onChartsReady } from '../chart/render';
import { ChartView } from '../chart/ChartView';

/** `fit` → SVG `preserveAspectRatio`. */
export const PAR: Record<string, string> = {
  contain: 'xMidYMid meet',
  cover: 'xMidYMid slice',
  fill: 'none',
};

/** Size of the little glyph drawn beside the label on non-image shapes. */
const BADGE = 20;

/**
 * Resolve `image.src`, following `asset:<id>` into the document's deduplicated
 * asset table. Read imperatively rather than through a hook: a node's picture
 * can only change by replacing the node object, which already re-renders us,
 * and this keeps one store subscription per canvas instead of one per node.
 */
function imageSrc(n: DNode, assets?: Record<string, { src?: string }>): string | undefined {
  const im = n.image;
  if (!im?.src) return undefined;
  if (!im.src.startsWith('asset:') && !im.assetId) return im.src;
  const id = im.assetId ?? im.src.slice(6);
  const table = assets ?? ((useEditor.getState().doc.meta?.assets ?? {}) as Record<string, { src?: string }>);
  return table[id]?.src ?? (im.src.startsWith('asset:') ? undefined : im.src);
}

export function resolveNodeStyle(n: DNode, theme: Theme): NodeStyle {
  // as the export does (`exportSvg` `styleFor`): an unknown style key falls back to the kind's style
  const base = theme.node[n.styleKey ?? n.kind] ?? theme.node[n.kind] ?? theme.node.process ?? {};
  return { ...base, ...(n.style ?? {}) };
}

const CW_REG = 0.552, CW_BOLD = 0.585;

export function wrapText(text: string, width: number, size: number, bold: boolean): string[] {
  if (!text) return [];
  const per = Math.max(4, Math.floor(width / (size * (bold ? CW_BOLD : CW_REG))));
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (t.length <= per) line = t;
    else { if (line) out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

/**
 * One wrapped line of rich-text runs. The first tspan carries x/y, the rest
 * flow after it, which is what makes `text-anchor` behave for the whole line.
 */
function RunLine({ runs, x, y, accent, weight }: {
  runs: RichRun[]; x: number; y: number; accent: string; weight: number;
}): React.ReactElement {
  return (
    <>
      {runs.map((r, i) => {
        const a = runAttrs(r, accent, weight);
        const span = (
          <tspan
            key={i}
            x={i === 0 ? x : undefined}
            y={i === 0 ? y : undefined}
            fontWeight={a.fontWeight}
            fontStyle={a.fontStyle}
            textDecoration={a.textDecoration}
            fontFamily={fontStack(a.fontFamily)}
            fill={a.fill}
          >
            {r.text}
          </tspan>
        );
        return r.href
          ? <a key={i} href={r.href} target="_blank" rel="noreferrer">{span}</a>
          : span;
      })}
    </>
  );
}

interface Props {
  node: DNode;
  theme: Theme;
  assets?: Record<string, { src?: string }>;
  selected: boolean;
  hovered: boolean;
  dimmed?: boolean;
  /** the inline TextEditor is open over this node — suppress its own label so
   *  the SVG text does not show through the translucent textareas */
  editing?: boolean;
  onPointerDown?: (e: React.PointerEvent, id: string) => void;
  onDoubleClick?: (e: React.MouseEvent, id: string) => void;
  onContextMenu?: (e: React.MouseEvent, id: string) => void;
  onPointerEnter?: (id: string) => void;
  onPointerLeave?: (id: string) => void;
}

export const NodeView = React.memo(function NodeView({
  node: n, theme, assets, selected, hovered, dimmed, editing,
  onPointerDown, onDoubleClick, onContextMenu, onPointerEnter, onPointerLeave,
}: Props) {
  // a chart node draws ECharts' SVG; the library arrives lazily, so the node
  // re-renders once it has (`chart/render.ts`)
  const isChart = n.kind === 'chart' && !n.hidden;
  const ready = React.useSyncExternalStore(onChartsReady, chartsReady, chartsReady);
  React.useEffect(() => { if (isChart && !ready) void loadCharts(); }, [isChart, ready]);
  // what the chart is drawn on (a filled frame, else the page), as the SVG export reads it;
  // read imperatively like a see-through label's ground: only a document change moves it
  const chartGround = isChart ? backdropFor(useEditor.getState().doc, n) : undefined;
  const chartSvg = React.useMemo(
    // `ready` re-renders the placeholder into the chart once ECharts arrives
    () => (isChart && ready !== undefined ? chartMarkup(n, theme, chartGround).svg : null),
    [isChart, n, theme, ready, chartGround],
  );
  const layout = React.useMemo(() => {
    if (n.hidden) return null;
    const s = resolveNodeStyle(n, theme);
    const r = { x: n.x, y: n.y, w: n.w, h: n.h };
    const def = SHAPES[n.kind] ?? SHAPES.process;
    const d = shapePath(n.kind, r, s.radius);
    const box = shapeInset(n.kind, r);

    const dash =
      s.strokeStyle === 'dashed' ? '6 4' :
      s.strokeStyle === 'dotted' ? '2 3' : undefined;

    const isLine = n.kind === 'lifeline' || n.kind === 'person';

    // ── picture ──────────────────────────────────────────────────
    // `image`/`icon` kinds (and anything with style.iconOnly) draw the picture as
    // the node's whole graphic; every other kind gets a small badge glyph beside
    // the label. Either way the outline, hover ring and ports are untouched, so
    // an icon connects exactly like a process box.
    const src = imageSrc(n, assets);
    const asGraphic = !!src && (n.kind === 'image' || n.kind === 'icon' || n.kind === 'cloudTile' || s.iconOnly === true);
    const asBadge = !!src && !asGraphic;
    const isContainer = isContainerKind(n.kind);
    const badgeSize = isContainer ? 28 : BADGE;
    /** a badge glyph steals a strip on the left of the text box; containers pin the badge close to the outer border */
    const badgePad = 2;
    const gutter = asBadge
      ? (isContainer ? Math.max(8, n.x + badgePad + badgeSize + 6 - box.x) : BADGE + 7)
      : 0;
    const par = PAR[n.image?.fit ?? 'contain'] ?? PAR.contain;
    const clipId = `imgclip_${n.id}`;
    // A `cloudTile` reserves a caption band at the bottom of its own rect, so its
    // glyph square comes from the shared tile geometry rather than from the whole
    // node — the same call `io/exportSvg.ts` makes, which is what keeps the two
    // renderers on the same pixel.
    const graphicBox: Rect = n.kind === 'cloudTile'
      ? iconTileIconBox(r)
      : n.kind === 'icon'
        ? { x: n.x + 4, y: n.y + 4, w: Math.max(4, n.w - 8), h: Math.max(4, n.h - 8) }
        : r;

    // A picture is the node's content, so the theme's placeholder fill/stroke get
    // out of its way — transparency has to read as transparent. An explicit
    // per-node override still wins, so a framed logo is still possible.
    const plate = (asGraphic && (n.kind === 'image' || n.kind === 'icon' || n.kind === 'cloudTile')) || n.kind === 'chart';
    const fill = isLine ? 'none' : plate ? (n.style?.fill ?? 'none') : (s.fill ?? '#fff');
    const stroke = plate ? (n.style?.stroke ?? 'none') : (s.stroke ?? 'none');
    // partial fill transparency, mirrored exactly by `io/exportSvg.ts`
    const fillOpacity = fillOpacityAttr({ ...s, fill });

    // ── text layout ──────────────────────────────────────────────
    // One shared geometry pass (placement, rich-text wrap, typography) so the
    // SVG export can reproduce this label pixel for pixel.
    // A see-through shape does not put its own colour behind its label — the
    // container or the page does. Read imperatively for the same reason
    // `imageSrc` does: only a document change can move it, and that already
    // re-renders us, so this costs no extra store subscription. Skipped entirely
    // for an opaque fill, where the search would be work for a known answer.
    const ground = fillAlpha(s) < 1 ? backdropFor(useEditor.getState().doc, n) : undefined;
    const G = labelGeometry(n, s, {
      gutter, canvasBg: theme.canvasBg, ground, explicitColour: n.style?.color !== undefined,
    });
    const accent = theme.palette?.[0] ?? '#0F4C81';

    const rot = n.rotation
      ? `rotate(${n.rotation} ${n.x + n.w / 2} ${n.y + n.h / 2})`
      : undefined;

    const headerH = Math.min(n.h + 4, 36);
    const headerY = s.valign === 'bottom' ? n.y + n.h - headerH + 4 : n.y - 4;
    const borders = borderSegments(s, r, d);
    const decorHtml = def.decor ? def.decor(r) : null;
    const badgeLayout = resolveBadgeLayout(n, asBadge);

    return {
      s, d, box, dash, isLine, src, asGraphic, asBadge, badgeSize, par, clipId, graphicBox,
      fill, stroke, fillOpacity, G, accent, rot, isContainer, headerH, headerY,
      borders, decorHtml, badgeLayout,
    };
  }, [n, theme, assets]);

  if (!layout) return null;
  const {
    s, d, box, dash, isLine, src, asGraphic, asBadge, badgeSize, par, clipId, graphicBox,
    fill, stroke, fillOpacity, G, accent, rot, isContainer, headerH, headerY,
    borders, decorHtml, badgeLayout,
  } = layout;
  const { titleLines, bodyLines, titleSize: tSize, bodySize: bSize, titleLH: tLH, bodyLH: bLH, tx, anchor, chip } = G;

  return (
    <g
      transform={rot}
      data-node-id={n.id}
      opacity={dimmed ? 0.35 : (s.opacity ?? 1)}
      style={{ cursor: n.locked ? 'default' : 'move' }}
      onPointerDown={(e) => onPointerDown?.(e, n.id)}
      onDoubleClick={(e) => onDoubleClick?.(e, n.id)}
      onContextMenu={(e) => onContextMenu?.(e, n.id)}
      onPointerEnter={() => onPointerEnter?.(n.id)}
      onPointerLeave={() => onPointerLeave?.(n.id)}
    >
      {/* Containers (group/lane/plane/fragment) keep their interior transparent
          to pointer events so children, nested subgroups, and marquee selection
          remain directly reachable; only their frame and header/chip hit. */}
      {isContainer ? (
        <>
          <path
            d={d || `M${n.x},${n.y} h${n.w} v${n.h} h${-n.w} z`}
            fill="none"
            stroke="transparent"
            strokeWidth={16}
            style={{ pointerEvents: 'stroke' }}
          />
          <rect x={n.x - 4} y={headerY} width={n.w + 8} height={headerH} fill="transparent" />
          {chip && (
            <rect x={chip.x} y={chip.y} width={chip.w} height={chip.h} rx={4} fill="transparent" />
          )}
        </>
      ) : (
        /* generous invisible hit area */
        <rect x={n.x - 4} y={n.y - 4} width={n.w + 8} height={n.h + 8} fill="transparent" />
      )}

      {d && (
        <path
          d={d}
          fill={fill}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={s.strokeWidth ?? 1.6}
          strokeDasharray={dash}
          strokeLinejoin="round"
          filter={s.shadow && !isLine ? 'url(#dgShadow)' : undefined}
          style={isContainer ? { pointerEvents: 'none' } : undefined}
        />
      )}
      {/* Per-side accent borders, painted over the outline the way CSS
          `border-left: 3px solid` sits over a 1 px box. Every number — the
          path, the inset, the corner shortening, the dash — comes from the
          shared `borderSegments`, which `io/exportSvg.ts` also calls, so the
          canvas and the export cannot drift. On a non-rectangular outline it
          returns [] by design (see `src/style/borderGeometry.ts`). */}
      {borders.map((b) => (
        <path
          key={b.side}
          d={b.d}
          fill="none"
          stroke={b.color}
          strokeWidth={b.width}
          strokeDasharray={b.dash}
          strokeLinecap="butt"
          data-border={b.side}
          style={{ pointerEvents: 'none' }}
        />
      ))}
      {/* the picture — drawn above the fill, below the label, so hover and
          selection rings stay on top and ports keep working normally */}
      {asGraphic && src && (
        <>
          {n.image?.fit === 'cover' && (
            <clipPath id={clipId}>
              <rect x={graphicBox.x} y={graphicBox.y} width={graphicBox.w} height={graphicBox.h}
                    rx={s.radius ?? (n.kind === 'icon' ? 8 : 6)} />
            </clipPath>
          )}
          <image
            href={src}
            x={graphicBox.x} y={graphicBox.y} width={graphicBox.w} height={graphicBox.h}
            preserveAspectRatio={par}
            clipPath={n.image?.fit === 'cover' ? `url(#${clipId})` : undefined}
            style={{ pointerEvents: 'none' }}
          >
            {n.image?.alt ? <title>{n.image.alt}</title> : null}
          </image>
        </>
      )}
      {asBadge && src && (
        <image
          href={src}
          x={isContainer ? n.x + 2 : box.x}
          y={isContainer
            ? (s.valign === 'bottom' ? n.y + n.h - badgeSize - 2 : n.y + 2)
            : Math.max(box.y, G.titleY - tSize * 0.86 - BADGE / 2 + tLH / 2)}
          width={badgeSize} height={badgeSize}
          preserveAspectRatio="xMidYMid meet"
          style={{ pointerEvents: 'none' }}
        >
          {n.image?.alt ? <title>{n.image.alt}</title> : null}
        </image>
      )}

      {chartSvg && <ChartView n={n} theme={theme} ground={chartGround} svg={chartSvg} ready={ready} />}

      {decorHtml && (
        // Decoration only — never a hit target. This markup is injected raw, so
        // React cannot route events out of it reliably, and on kinds that draw
        // their whole content here (figStepCell, figFlow, ERD rows, tables) it
        // swallowed every pointerdown: the shape selected nothing and could not
        // be dragged. Letting the pointer fall through to the node's own hit
        // rect underneath restores normal selection for those kinds.
        <g stroke={s.stroke ?? 'none'} strokeWidth={s.strokeWidth ?? 1.6}
           fill="none" color={s.stroke}
           style={{ pointerEvents: 'none' }}
           dangerouslySetInnerHTML={{ __html: decorHtml }} />
      )}

      {chip && !editing && !isChart && (
        <rect x={chip.x} y={chip.y} width={chip.w} height={chip.h} rx={4}
              fill={theme.canvasBg} opacity={0.96}
              style={{ pointerEvents: 'none' }} />
      )}

      {titleLines.length > 0 && !editing && !isChart && (
        <text
          x={tx} textAnchor={anchor}
          fontFamily={fontStack(s.fontFamily)} fontSize={tSize} fontWeight={s.fontWeight ?? 700}
          letterSpacing={G.letterSpacing || undefined}
          fill={G.colour} style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          {titleLines.map((line, i) => (
            <RunLine key={i} runs={line} x={tx} y={G.titleY + i * tLH}
                     accent={accent} weight={s.fontWeight ?? 700} />
          ))}
        </text>
      )}
      {bodyLines.length > 0 && !editing && !isChart && (
        <text
          x={tx} textAnchor={anchor}
          fontFamily={fontStack(s.fontFamily)} fontSize={bSize} fontWeight={400}
          letterSpacing={G.letterSpacing || undefined}
          fill={G.bodyColour} style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          {bodyLines.map((line, i) => (
            <RunLine key={i} runs={line} x={tx} y={G.bodyY + i * bLH}
                     accent={accent} weight={400} />
          ))}
        </text>
      )}

      {(() => {
        const b = badgeLayout;
        if (!b) return null;
        const note = noteOf(n);
        const hover = note ? <title>{note}</title> : null;
        const events: React.CSSProperties = { pointerEvents: note ? 'visiblePainted' : 'none' };
        if (b.kind === 'circle') {
          return (
            <g style={events}>
              {hover}
              <circle cx={b.cx} cy={b.cy} r={b.r} fill={b.fill} />
              <text x={b.cx} y={b.cy + b.fontSize * 0.327} textAnchor="middle" fontSize={b.fontSize}
                    fontWeight={b.fontWeight} fill={b.textColor} fontFamily="Inter, sans-serif">{b.text}</text>
            </g>
          );
        }
        return (
          <g style={events}>
            {hover}
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={b.r} fill={b.fill} />
            <text x={b.cx} y={b.cy + b.fontSize * 0.35} textAnchor="middle" fontSize={b.fontSize}
                  fontWeight={b.fontWeight} fill={b.textColor} fontFamily="Inter, sans-serif">{b.text}</text>
          </g>
        );
      })()}

      {n.flag && (() => {
        const w = n.flag.text.length * 6.1 + 26;
        const fx = n.x + n.w / 2 - w / 2;
        const fy = n.y + n.h - 26;
        return (
          <g style={{ pointerEvents: 'none' }}>
            <rect x={fx} y={fy} width={w} height={18} rx={4}
                  fill={n.flag.critical ? '#FEE2E2' : '#FEF3C7'}
                  stroke={n.flag.critical ? '#F0B0B0' : '#F0CE7A'} />
            <text x={fx + w / 2} y={fy + 12.5} textAnchor="middle" fontSize={10}
                  fontWeight={800} fontFamily="Inter, sans-serif"
                  fill={n.flag.critical ? '#991B1B' : '#92400E'}>
              {'⚠ ' + n.flag.text}
            </text>
          </g>
        );
      })()}

      {(selected || hovered) && (
        <path
          d={d || `M${n.x},${n.y} h${n.w} v${n.h} h${-n.w} z`}
          fill="none"
          stroke={selected ? '#2C7BE5' : '#8FC5F5'}
          strokeWidth={selected ? 2 : 1.5}
          strokeDasharray={selected ? undefined : '4 3'}
          style={{ pointerEvents: 'none' }}
          opacity={selected ? 1 : 0.85}
        />
      )}
    </g>
  );
});
