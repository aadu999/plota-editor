/**
 * draw.io (.drawio / mxGraph) export.
 *
 * The output is an uncompressed `<mxfile>` — draw.io reads that directly — with
 * one `<mxCell>` per node and per edge, real geometry, resolved theme colours
 * and per-port exit/entry hints, so the file opens as an *editable* diagram
 * rather than a picture.
 */
import { chartMarkup } from '../chart/render.ts';
import type {
  ArrowHead, DEdge, DNode, Doc, EdgeStyle, ExportOptions, NodeStyle, PortSide, ShapeKind, Theme,
} from '../engine/types.ts';
import { THEME } from '../engine/theme.ts';
import { cleanExportOptions } from './serialize.ts';
import { STENCIL_DRAWIO, STENCIL_ARROW, STENCIL_ARROW_FILL } from '../stencils/drawio.ts';
import { esc, num } from './text.ts';
import { backdropFor, fillOpacityAttr } from '../colour/transparency.ts';
import { toDrawioFill } from '../colour/gradient';

// ───────────────────────────────────────────────── shape mapping
const SHAPE_STYLE: Record<ShapeKind, string> = {
  process:    'rounded=1;whiteSpace=wrap;html=1;arcSize=12',
  start:      'rounded=1;whiteSpace=wrap;html=1;arcSize=50',
  end:        'rounded=1;whiteSpace=wrap;html=1;arcSize=50',
  stop:       'rounded=1;whiteSpace=wrap;html=1;arcSize=50',
  decision:   'rhombus;whiteSpace=wrap;html=1',
  gate:       'shape=hexagon;perimeter=hexagonPerimeter2;whiteSpace=wrap;html=1',
  data:       'shape=parallelogram;perimeter=parallelogramPerimeter;whiteSpace=wrap;html=1;fixedSize=1',
  store:      'shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=13;whiteSpace=wrap;html=1',
  database:   'shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=13;whiteSpace=wrap;html=1',
  document:   'shape=document;whiteSpace=wrap;html=1;boundedLbl=1',
  note:       'shape=note;whiteSpace=wrap;html=1;size=14;darkOpacity=0.05',
  actor:      'rounded=1;whiteSpace=wrap;html=1;arcSize=16',
  lifeline:   'shape=umlLifeline;perimeter=lifelinePerimeter;whiteSpace=wrap;html=1;container=0;dropTarget=0;collapsible=0;outlineConnect=0;participant=umlActor',
  activation: 'html=1;points=[];perimeter=orthogonalPerimeter;rounded=0',
  fragment:   'shape=umlFrame;whiteSpace=wrap;html=1;pointerEvents=0;verticalAlign=top;align=left;width=70;height=22',
  lane:       'swimlane;html=1;startSize=40;horizontal=0;whiteSpace=wrap',
  plane:      'rounded=1;whiteSpace=wrap;html=1;verticalAlign=top;align=left;arcSize=6;container=0',
  group:      'rounded=1;whiteSpace=wrap;html=1;verticalAlign=top;align=left;dashed=0;container=0',
  text:       'text;html=1;whiteSpace=wrap;strokeColor=none;fillColor=none',
  image:      'rounded=0;whiteSpace=wrap;html=1;imageAspect=0',
  chart:      'shape=image;imageAspect=0;html=1;strokeColor=none;fillColor=none',
  icon:       'shape=image;imageAspect=1;verticalLabelPosition=bottom;verticalAlign=top;html=1;strokeColor=none;fillColor=none',
  ellipse:    'ellipse;whiteSpace=wrap;html=1',
  rect:       'rounded=0;whiteSpace=wrap;html=1',
  triangle:   'triangle;whiteSpace=wrap;html=1;direction=north',
  cloud:      'ellipse;shape=cloud;whiteSpace=wrap;html=1',
  person:     'shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0',
  queue:      'shape=process;whiteSpace=wrap;html=1;rounded=1;arcSize=50',
  component:  'shape=module;jettyWidth=14;jettyHeight=6;whiteSpace=wrap;html=1',
  card:       'rounded=1;whiteSpace=wrap;html=1;arcSize=14',
  // ── classic flowchart symbols ──
  // draw.io ships most of ANSI/ISO 5807 under `shape=…` in its flowchart
  // library, so these are exact rather than approximate. The handful with no
  // counterpart there are noted where they fall back.
  trapezoid:       'shape=trapezoid;perimeter=trapezoidPerimeter;whiteSpace=wrap;html=1;fixedSize=1;direction=north',
  trapezoidAlt:    'shape=trapezoid;perimeter=trapezoidPerimeter;whiteSpace=wrap;html=1;fixedSize=1;direction=south',
  subroutine:      'shape=process;whiteSpace=wrap;html=1;backgroundOutline=1;size=0.07',
  delay:           'shape=delay;whiteSpace=wrap;html=1',
  manualInput:     'shape=manualInput;whiteSpace=wrap;html=1;size=14',
  loopLimit:       'shape=loopLimit;whiteSpace=wrap;html=1;size=14',
  storedData:      'shape=dataStorage;whiteSpace=wrap;html=1;fixedSize=1;size=20',
  internalStorage: 'shape=internalStorage;whiteSpace=wrap;html=1;dx=24;dy=20',
  display:         'shape=display;whiteSpace=wrap;html=1;size=0.14',
  dividedProcess:  'shape=process;whiteSpace=wrap;html=1;horizontal=0;size=0.24',
  linedProcess:    'shape=process;whiteSpace=wrap;html=1;size=0.1',
  stackedProcess:  'rounded=0;whiteSpace=wrap;html=1;shadow=1',
  taggedProcess:   'rounded=0;whiteSpace=wrap;html=1',
  stackedDocument: 'shape=document;whiteSpace=wrap;html=1;boundedLbl=1;shadow=1',
  taggedDocument:  'shape=document;whiteSpace=wrap;html=1;boundedLbl=1',
  paperTape:       'shape=tape;whiteSpace=wrap;html=1;size=0.18',
  directAccess:    'shape=cylinder3;boundedLbl=1;backgroundOutline=1;direction=north;size=13;whiteSpace=wrap;html=1',
  diskStorage:     'shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=16;whiteSpace=wrap;html=1',
  collate:         'shape=collate;whiteSpace=wrap;html=1',
  comLink:         'shape=mxgraph.electrical.signal_sources.lightning_bolt;whiteSpace=wrap;html=1',
  summary:         'shape=sumEllipse;perimeter=ellipsePerimeter;whiteSpace=wrap;html=1',
  junction:        'ellipse;whiteSpace=wrap;html=1;fillColor=#000000',
  smallCircle:     'ellipse;whiteSpace=wrap;html=1',
  doubleCircle:    'ellipse;shape=doubleEllipse;whiteSpace=wrap;html=1;margin=3',
  forkBar:         'rounded=0;whiteSpace=wrap;html=1;fillColor=#000000',
  braceL:          'shape=curlyBracket;whiteSpace=wrap;html=1;rounded=1;flipH=1',
  braceR:          'shape=curlyBracket;whiteSpace=wrap;html=1;rounded=1',
  braces:          'shape=curlyBracket;whiteSpace=wrap;html=1;rounded=1',
  manualFile:      'triangle;whiteSpace=wrap;html=1;direction=south',
  linedDocument:   'shape=document;whiteSpace=wrap;html=1;boundedLbl=1',
  // ── A9 document figure kit ──
  figBanner:  'rounded=0;whiteSpace=wrap;html=1;verticalAlign=top;align=left',
  figPlane:   'rounded=1;whiteSpace=wrap;html=1;verticalAlign=top;align=left;arcSize=8;container=0',
  figCard:    'rounded=1;whiteSpace=wrap;html=1;verticalAlign=top;align=left;arcSize=8',
  figCallout: 'rounded=1;whiteSpace=wrap;html=1;verticalAlign=top;align=left;arcSize=10',
  figChevron: 'triangle;direction=south;whiteSpace=wrap;html=1',
  figChip:    'rounded=1;whiteSpace=wrap;html=1;arcSize=50',
  figStepCell:'rounded=0;whiteSpace=wrap;html=1;verticalAlign=top;align=left',
  figTable:   'shape=table;html=1;whiteSpace=wrap;startSize=0;container=0',
  figNote:    'text;html=1;whiteSpace=wrap;strokeColor=none;fillColor=none;verticalAlign=top;align=left',
  figKey:     'rounded=1;whiteSpace=wrap;html=1;arcSize=25',
  figLaneHead:'rounded=0;whiteSpace=wrap;html=1;verticalAlign=middle;align=left',
  figLaneCell:'rounded=0;whiteSpace=wrap;html=1;verticalAlign=middle;align=left',
  figPhaseCard:'rounded=1;whiteSpace=wrap;html=1;arcSize=11;verticalAlign=top;align=left',
  figFlow:    'rounded=1;whiteSpace=wrap;html=1;arcSize=14;verticalAlign=top;align=left',
  figArrow:   'shape=singleArrow;whiteSpace=wrap;html=1;arrowWidth=0.4;arrowSize=0.5',
  figActor:   'rounded=0;whiteSpace=wrap;html=1;verticalAlign=middle;align=center',
  figLifeline:'shape=line;direction=north;whiteSpace=wrap;html=1;dashed=1',
  figMsg:     'shape=line;whiteSpace=wrap;html=1;verticalAlign=bottom',
  // BPMN / UML / ERD / network stencils (additive, owned by src/stencils)
  ...STENCIL_DRAWIO,
};

const ARROW: Record<ArrowHead, string> = {
  none: 'none', arrow: 'classic', open: 'open', triangle: 'block',
  diamond: 'diamond', circle: 'oval', bar: 'dash',
  ...STENCIL_ARROW,
};
const FILLED: Record<ArrowHead, number> = {
  none: 0, arrow: 1, open: 0, triangle: 1, diamond: 1, circle: 1, bar: 0,
  ...STENCIL_ARROW_FILL,
};

const EDGE_STYLE: Record<string, string> = {
  orthogonal: 'edgeStyle=orthogonalEdgeStyle;rounded=1',
  elbow: 'edgeStyle=elbowEdgeStyle;elbow=horizontal;rounded=1',
  straight: 'edgeStyle=none;rounded=0',
  curved: 'edgeStyle=none;curved=1;rounded=0',
};

const PORT_XY: Record<PortSide, [number, number]> = {
  n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1],
  s: [0.5, 1], sw: [0, 1], w: [0, 0.5], nw: [0, 0],
};

// ───────────────────────────────────────────────── helpers
const colour = (c: string | undefined, fallback = 'none'): string => {
  if (!c || c === 'none') return 'none';
  return c.startsWith('url(') ? fallback : c;
};

function resolveNode(theme: Theme, n: DNode): NodeStyle {
  const key = n.styleKey ?? n.kind;
  return {
    ...THEME.node[n.kind],
    ...(theme.node[key] ?? theme.node[n.kind] ?? {}),
    ...(n.style ?? {}),
  };
}
function resolveEdge(theme: Theme, e: DEdge): EdgeStyle {
  const key = e.styleKey ?? 'default';
  return { ...THEME.edge.default, ...(theme.edge[key] ?? {}), ...(e.style ?? {}) };
}

/** draw.io keeps labels as HTML; build one with the title bold and body small. */
function labelHtml(n: DNode, st: NodeStyle): string {
  const parts: string[] = [];
  if (n.badge) parts.push(`<b>${esc(n.badge)}.</b> `);
  if (n.text) parts.push(`<b>${esc(n.text)}</b>`);
  if (n.body) {
    parts.push(`<br><span style="font-size:${st.bodySize ?? 12}px;color:${st.bodyColor ?? '#4B5C6E'}">` +
               `${esc(n.body)}</span>`);
  }
  if (n.flag) parts.push(`<br><span style="font-size:10px;color:${n.flag.critical ? '#991B1B' : '#92400E'}">⚠ ${esc(n.flag.text)}</span>`);
  return parts.join('');
}

const attr = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Everything `ExportOptions` can say that a draw.io file can carry.
 *
 * The exporter used to ignore the lot — the banner and the footnote were
 * emitted whenever the *document* had them, the watermark and the transparent
 * background were unrepresentable, and `padding` never cropped anything. All of
 * them are honoured now, so the draw.io file matches the SVG the same options
 * produce.
 */
export interface DrawioOptions extends Partial<ExportOptions> {
  /** page background; `'none'` = transparent. Defaults to the theme canvas. */
  background?: string;
}

/**
 * Same precedence as `resolveExportOptions` in `exportSvg` — explicit options
 * win over the document's, which win over the defaults — but written here so
 * this module stays importable without the SVG renderer.
 */
function resolveDrawioOptions(doc: Doc, opts: DrawioOptions): ExportOptions {
  const base = cleanExportOptions(doc.exportOptions);
  const given: Record<string, unknown> = {};
  for (const k of [
    'includeHeader', 'includeFooter', 'includeReference', 'referenceText',
    'referenceOpacity', 'transparent', 'padding', 'scale', 'smartRoute',
  ] as const) {
    const v = (opts as Record<string, unknown>)[k];
    if (v !== undefined) given[k] = v;
  }
  const merged = cleanExportOptions({ ...base, ...given });
  if (base.padding === undefined && given.padding === undefined) delete merged.padding;
  return merged;
}

/**
 * The rectangle the file covers: the whole page, or — with `padding` — the
 * content bounding box grown by that many px. Edges are left out of the box on
 * purpose: draw.io re-routes them on open, so their current geometry is not
 * something the file promises.
 */
function drawioBox(doc: Doc, o: ExportOptions): { x: number; y: number; w: number; h: number } {
  const width = Math.max(1, doc.width || 1200);
  const height = Math.max(1, doc.height || 800);
  if (o.padding === undefined) return { x: 0, y: 0, w: width, h: height };
  const nodes = Object.values(doc.nodes ?? {});
  if (!nodes.length) return { x: 0, y: 0, w: width, h: height };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
  }
  if (doc.banner && o.includeHeader) { x0 = Math.min(x0, 0); y0 = Math.min(y0, 0); x1 = Math.max(x1, width); }
  if (doc.note && o.includeFooter) { y1 = Math.max(y1, height - 8); x0 = Math.min(x0, 34); x1 = Math.max(x1, width - 34); }
  const p = Math.max(0, o.padding);
  return { x: x0 - p, y: y0 - p, w: Math.max(1, x1 - x0 + p * 2), h: Math.max(1, y1 - y0 + p * 2) };
}

// ───────────────────────────────────────────────── main
export function docToDrawio(doc: Doc, opts: DrawioOptions = {}): string {
  const theme = doc.theme ?? THEME;
  const o = resolveDrawioOptions(doc, opts);
  // `padding` crops to the content box: draw.io has no viewBox, so the crop is
  // expressed by translating every cell and shrinking the page.
  const box = drawioBox(doc, o);
  const dx = -box.x;
  const dy = -box.y;
  const cells: string[] = [
    '        <mxCell id="0"/>',
    '        <mxCell id="1" parent="0"/>',
  ];

  if (o.includeReference === true) {
    const text = (o.referenceText ?? '').trim() || (doc.title ?? '').trim();
    if (text) {
      const op = Math.round(Math.max(0, Math.min(1, o.referenceOpacity ?? 0.06)) * 100);
      cells.push(
        `        <mxCell id="__reference" value="${attr(esc(text))}" ` +
        `style="${attr('text;html=1;align=center;verticalAlign=middle;fontSize=' +
          `${Math.max(24, Math.round(box.w / Math.max(6, text.length) * 1.6))};fontStyle=1;` +
          `fontColor=#0F4C81;opacity=${op};rotation=-24;strokeColor=none;fillColor=none`)}" ` +
        `vertex="1" parent="1"><mxGeometry x="0" y="0" width="${num(box.w)}" ` +
        `height="${num(box.h)}" as="geometry"/></mxCell>`,
      );
    }
  }

  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  const seen = new Set<string>();

  for (const id of order) {
    const n = doc.nodes?.[id];
    if (!n || seen.has(id)) continue;
    seen.add(id);
    const st = resolveNode(theme, n);
    const bits: string[] = [SHAPE_STYLE[n.kind] ?? SHAPE_STYLE.process];
    // mxGraph has one gradient — two colours and four directions — so a
    // gradient fill degrades rather than exports: `toDrawioFill` snaps the
    // angle, keeps the end stops and drops the middle ones. A gradient it
    // cannot approximate at all comes back as the flat area-weighted mean,
    // which is an honest flat fill instead of a wrong ramp.
    if (st.fillGradient) {
      const g = toDrawioFill(st.fillGradient);
      bits.push(`fillColor=${colour(g.fillColor, '#FFFFFF')}`);
      if (g.gradientColor) bits.push(`gradientColor=${colour(g.gradientColor, '#FFFFFF')}`);
      if (g.gradientDirection) bits.push(`gradientDirection=${g.gradientDirection}`);
    } else {
      bits.push(`fillColor=${colour(st.fill, '#FFFFFF')}`);
    }
    // mxGraph's own key for exactly this, 0–100 and separate from `opacity`
    // (which fades the label and border too). `fillColor=none` already says
    // "no fill", so a redundant 0 is not written on top of it.
    const fo = fillOpacityAttr(st);
    if (fo !== undefined) bits.push(`fillOpacity=${Math.round(fo * 100)}`);
    bits.push(`strokeColor=${colour(st.stroke, '#0F4C81')}`);
    bits.push(`strokeWidth=${st.strokeWidth ?? 1.6}`);
    bits.push(`fontColor=${colour(st.color, '#0B1F3A')}`);
    bits.push(`fontSize=${Math.round(st.fontSize ?? 15)}`);
    bits.push(`fontStyle=${(st.fontWeight ?? 700) >= 600 ? 1 : 0}`);
    bits.push(`fontFamily=Inter`);
    if (st.strokeStyle === 'dashed') bits.push('dashed=1');
    else if (st.strokeStyle === 'dotted') bits.push('dashed=1;dashPattern=1 3');
    if (st.shadow) bits.push('shadow=1');
    if (st.opacity !== undefined) bits.push(`opacity=${Math.round(st.opacity * 100)}`);
    if (st.align === 'left') bits.push('align=left');
    else if (st.align === 'right') bits.push('align=right');
    if (n.rotation) bits.push(`rotation=${num(n.rotation)}`);
    // a chart travels as its own picture (draw.io has no chart engine)
    if (n.kind === 'chart') {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${num(n.w)}" height="${num(n.h)}" viewBox="0 0 ${num(n.w)} ${num(n.h)}">${chartMarkup(n, doc.theme, backdropFor(doc, n)).svg}</svg>`;
      const b64 = typeof Buffer !== 'undefined' ? Buffer.from(svg, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(svg)));
      bits.push(`image=data:image/svg+xml,${b64}`);
    }

    const parent = n.parent && doc.nodes?.[n.parent] ? n.parent : '1';
    cells.push(
      `        <mxCell id="${attr(n.id)}" value="${attr(n.kind === 'chart' ? '' : labelHtml(n, st))}" ` +
      `style="${attr(bits.join(';'))}" vertex="1" parent="${attr(parent)}">` +
      `<mxGeometry x="${num(n.x + dx)}" y="${num(n.y + dy)}" width="${num(n.w)}" height="${num(n.h)}" ` +
      `as="geometry"/></mxCell>`,
    );
  }

  for (const e of Object.values(doc.edges ?? {})) {
    const st = resolveEdge(theme, e);
    const bits: string[] = [EDGE_STYLE[e.routing] ?? EDGE_STYLE.orthogonal];
    bits.push('html=1');
    bits.push(`strokeColor=${colour(st.stroke, '#456079')}`);
    bits.push(`strokeWidth=${st.strokeWidth ?? 2}`);
    bits.push(`endArrow=${ARROW[st.end ?? 'arrow']}`);
    bits.push(`endFill=${FILLED[st.end ?? 'arrow']}`);
    bits.push(`startArrow=${ARROW[st.start ?? 'none']}`);
    bits.push(`startFill=${FILLED[st.start ?? 'none']}`);
    if (st.strokeStyle === 'dashed') bits.push('dashed=1');
    else if (st.strokeStyle === 'dotted') bits.push('dashed=1;dashPattern=1 3');
    bits.push(`fontSize=${Math.round(st.fontSize ?? 11)}`);
    bits.push(`fontColor=${colour(st.color, '#33465A')}`);
    bits.push('fontFamily=Inter;labelBackgroundColor=' + colour(theme.canvasBg, '#FFFFFF'));
    if (e.from.port) {
      const [x, y] = PORT_XY[e.from.port];
      bits.push(`exitX=${x};exitY=${y};exitDx=0;exitDy=0`);
    }
    if (e.to.port) {
      const [x, y] = PORT_XY[e.to.port];
      bits.push(`entryX=${x};entryY=${y};entryDx=0;entryDy=0`);
    }
    if (st.opacity !== undefined) bits.push(`opacity=${Math.round(st.opacity * 100)}`);

    const src = e.from.node && doc.nodes?.[e.from.node] ? ` source="${attr(e.from.node)}"` : '';
    const dst = e.to.node && doc.nodes?.[e.to.node] ? ` target="${attr(e.to.node)}"` : '';

    const geo: string[] = [];
    if (e.waypoints?.length) {
      geo.push('<Array as="points">' +
        e.waypoints.map((p) => `<mxPoint x="${num(p.x + dx)}" y="${num(p.y + dy)}"/>`).join('') +
        '</Array>');
    }
    if (!src && e.from.point) geo.push(`<mxPoint x="${num(e.from.point.x + dx)}" y="${num(e.from.point.y + dy)}" as="sourcePoint"/>`);
    if (!dst && e.to.point) geo.push(`<mxPoint x="${num(e.to.point.x + dx)}" y="${num(e.to.point.y + dy)}" as="targetPoint"/>`);

    cells.push(
      `        <mxCell id="${attr(e.id)}" value="${attr(e.label ?? '')}" ` +
      `style="${attr(bits.join(';'))}" edge="1" parent="1"${src}${dst}>` +
      `<mxGeometry relative="1" as="geometry">${geo.join('')}</mxGeometry></mxCell>`,
    );
  }

  // the banner and the footnote become plain text cells so nothing is lost —
  // but only when the export options actually ask for them
  if (doc.banner && o.includeHeader && (doc.title || doc.kicker || doc.badge)) {
    cells.push(
      `        <mxCell id="__banner" value="${attr(`<b>${esc(doc.title ?? '')}</b>` +
        (doc.kicker ? `<br><span style="font-size:11px">${esc(doc.kicker)}</span>` : '') +
        (doc.badge ? `<br><span style="font-size:10px">${esc(doc.badge)}</span>` : ''))}" ` +
      `style="${attr('text;html=1;align=left;verticalAlign=middle;fontSize=20;fontColor=#FFFFFF;' +
        'fillColor=#123A63;strokeColor=none;spacingLeft=20')}" vertex="1" parent="1">` +
      `<mxGeometry x="${num(dx)}" y="${num(dy)}" width="${num(doc.width)}" height="92" as="geometry"/></mxCell>`,
    );
  }
  if (doc.note && o.includeFooter) {
    cells.push(
      `        <mxCell id="__note" value="${attr(esc(doc.note))}" ` +
      `style="${attr('text;html=1;align=left;verticalAlign=top;fontSize=11;fontColor=#64748B;whiteSpace=wrap')}" ` +
      `vertex="1" parent="1"><mxGeometry x="${num(34 + dx)}" y="${num(doc.height - 60 + dy)}" ` +
      `width="${num(doc.width - 68)}" height="52" as="geometry"/></mxCell>`,
    );
  }

  const bg = opts.background ?? (o.transparent ? 'none' : colour(theme.canvasBg, '#FFFFFF'));
  const bgAttr = bg && bg !== 'none' ? ` background="${attr(bg)}"` : ' background="none"';

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<mxfile host="plota" agent="plota" version="24.0.0" type="device">`,
    `  <diagram id="${attr(doc.id)}" name="${attr(doc.title || 'Page-1')}">`,
    `    <mxGraphModel dx="${num(box.w)}" dy="${num(box.h)}" grid="1" gridSize="10" ` +
    `guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" ` +
    `pageWidth="${num(box.w)}" pageHeight="${num(box.h)}" math="0" shadow="0"${bgAttr}>`,
    '      <root>',
    ...cells,
    '      </root>',
    '    </mxGraphModel>',
    '  </diagram>',
    '</mxfile>',
  ].join('\n');
}

export default docToDrawio;
