/**
 * draw.io / diagrams.net clipboard + file import.
 *
 * Copying cells in draw.io puts an XML document on the clipboard as
 * `text/plain`. Three shapes turn up in the wild and all three are handled:
 *
 *   1. a bare `<mxGraphModel>…</mxGraphModel>`
 *   2. `<mxfile><diagram>…uncompressed mxGraphModel…</diagram></mxfile>`
 *   3. `<mxfile><diagram>` whose text is deflate-raw → base64 → URI-encoded
 *      (draw.io's default "compressed" save format), plus `<mxlibrary>` blobs
 *
 * The *parsing* half (`drawioXmlToDiagram`) takes already-decoded XML so it can
 * be unit-tested under `node --test`; only `drawioTextToDiagram` is async and
 * touches the decompressor.
 */
import type { ArrowHead, DEdge, DNode, EdgeRouting, ID, LineStyle, NodeStyle, PortSide, ShapeKind } from '../engine/types.ts';
import { findAll, htmlToLines, parseXml } from './xmlLite.ts';
import type { XmlNode } from './xmlLite.ts';
import { base64ToBytes, inflateRawAsync } from './inflateRaw.ts';
import { emptyDiagram, fitDiagram } from './importedDiagram.ts';
import { resolveIcon } from '../dsl/icons.ts';
import { defaultSize } from '../engine/shapes.ts';
import type { ImportedDiagram, ImportOutcome } from './importedDiagram.ts';

// ───────────────────────────────────────────────── style vocabulary
/** `shape=<key>` → our ShapeKind. Mirrors src/io/exportDrawio.ts + src/stencils/drawio.ts. */
const SHAPE_BY_NAME: Record<string, ShapeKind> = {
  hexagon: 'gate',
  cylinder: 'store', cylinder2: 'store', cylinder3: 'store', datastore: 'bpmnDataStore',
  parallelogram: 'data',
  document: 'document',
  note: 'note',
  step: 'gate',
  card: 'card',
  actor: 'person', umlactor: 'person',
  folder: 'umlPackage',
  process: 'process',
  module: 'component', component: 'component',
  umlframe: 'fragment',
  umllifeline: 'lifeline',
  cloud: 'cloud',
  image: 'icon',
  table: 'table',
  tape: 'document', internalstorage: 'rect', trapezoid: 'data', display: 'document',
  singlearrow: 'gate', doublearrow: 'gate', callout: 'note', delay: 'process',
  manualinput: 'data', offpageconnector: 'gate', or: 'ellipse', sumellipse: 'ellipse',
};

/** `shape=mxgraph.networks.<key>` → ShapeKind. */
const NETWORK_BY_NAME: Record<string, ShapeKind> = {
  server: 'netServer', router: 'netRouter', switch: 'netSwitch', firewall: 'netFirewall',
  load_balancer: 'netLoadBalancer', storage: 'netStorage', virtual_machine: 'netVm',
  rack: 'netCluster', mobile: 'netMobile', laptop: 'netLaptop', printer: 'netPrinter',
  pc: 'netLaptop', cloud: 'netCloud', firewall_2: 'netFirewall', wireless_hub: 'netSwitch',
};

/** BPMN cells are one shape plus an `outline=` / `symbol=` discriminator. */
const BPMN_OUTLINE: Record<string, ShapeKind> = {
  standard: 'bpmnStart', throwing: 'bpmnIntermediate', catching: 'bpmnIntermediate',
  end: 'bpmnEnd', eventInt: 'bpmnIntermediate', boundInt: 'bpmnIntermediate',
};
const BPMN_SYMBOL: Record<string, ShapeKind> = {
  exclusiveGw: 'bpmnGatewayExclusive', parallelGw: 'bpmnGatewayParallel',
  inclusiveGw: 'bpmnGatewayInclusive', multiple: 'bpmnGatewayEvent',
  complexGw: 'bpmnGatewayEvent', annotation1: 'bpmnAnnotation', annotation2: 'bpmnAnnotation',
};

/** draw.io arrow name → our ArrowHead. */
const ARROW_BY_NAME: Record<string, ArrowHead> = {
  none: 'none', classic: 'arrow', classicthin: 'arrow', open: 'open', openthin: 'open',
  openasync: 'open', async: 'open', block: 'triangle', blockthin: 'triangle',
  diamond: 'diamond', diamondthin: 'diamond', oval: 'circle', dash: 'bar', cross: 'bar',
  erone: 'crowOne', ermany: 'crowMany', erzerotoone: 'crowZeroOne',
  eronetomany: 'crowOneMany', ermandone: 'crowZeroMany', erzerotomany: 'crowZeroMany',
};

const PORT_BY_XY: Record<string, PortSide> = {
  '0.5,0': 'n', '1,0': 'ne', '1,0.5': 'e', '1,1': 'se',
  '0.5,1': 's', '0,1': 'sw', '0,0.5': 'w', '0,0': 'nw',
};

// ───────────────────────────────────────────────── helpers
export type StyleMap = Record<string, string>;

/** `rounded=1;shape=note;fillColor=#fff` → `{rounded:'1',shape:'note',…}` (flags map to ''). */
export function parseStyle(style: string): StyleMap {
  const out: StyleMap = {};
  for (const part of (style ?? '').split(';')) {
    const bit = part.trim();
    if (!bit) continue;
    const eq = bit.indexOf('=');
    if (eq < 0) out[bit.toLowerCase()] = '';
    else out[bit.slice(0, eq).trim().toLowerCase()] = bit.slice(eq + 1).trim();
  }
  return out;
}

const num = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const colour = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const v = value.trim();
  if (!v || v.toLowerCase() === 'default') return undefined;
  if (v.toLowerCase() === 'none') return 'none';
  return /^[0-9a-f]{3,8}$/i.test(v) ? `#${v}` : v;
};

/** Decide which of our shapes a draw.io style string means. */
export function styleToKind(style: StyleMap): ShapeKind {
  const shape = (style.shape ?? '').toLowerCase();

  if (shape.startsWith('mxgraph.bpmn')) {
    const symbol = style.symbol ?? '';
    if (BPMN_SYMBOL[symbol]) return BPMN_SYMBOL[symbol];
    const outline = style.outline ?? '';
    if (BPMN_OUTLINE[outline]) return BPMN_OUTLINE[outline];
    return 'bpmnTask';
  }
  if (shape.startsWith('mxgraph.networks.')) {
    return NETWORK_BY_NAME[shape.slice('mxgraph.networks.'.length)] ?? 'netServer';
  }
  if (shape.startsWith('mxgraph.rack')) return 'netRack';
  // draw.io's AWS / Azure / GCP group frames (VPC, region, subnet, account)
  if (/^mxgraph\.(aws\d?|gcp\d?|azure)\.(group|groupcenter)$/.test(shape)) return 'group';
  if (shape.startsWith('mxgraph.')) return 'process';

  if (shape === 'process') {
    // our own `queue` export is `shape=process;rounded=1;arcSize=50`
    return style.rounded === '1' && num(style.arcsize, 0) >= 40 ? 'queue' : 'process';
  }
  if (shape && SHAPE_BY_NAME[shape]) return SHAPE_BY_NAME[shape];

  if ('swimlane' in style) {
    if (style.childlayout === 'stackLayout') return 'umlClass';
    return 'lane';
  }
  if ('ellipse' in style) return shape === 'cloud' ? 'cloud' : 'ellipse';
  if ('rhombus' in style) return 'decision';
  if ('triangle' in style) return 'triangle';
  if ('text' in style || style.text === '1') return 'text';
  if (style.image || shape === 'image') return 'icon';
  if (style.rounded === '1') return num(style.arcsize, 0) >= 40 ? 'start' : 'process';
  return 'rect';
}

/**
 * The cloud service a draw.io cell draws, as an icon word for `resolveIcon`.
 *
 * draw.io's cloud libraries spell a service three ways — a `resourceIcon` or
 * `productIcon` frame naming it in `resIcon`/`prIcon`, a shape that *is* the
 * service (`mxgraph.aws4.dynamodb_table`, `mxgraph.gcp2.bigquery`), or an image
 * from the Azure library (`img/lib/azure2/compute/Function_Apps.svg`). Every
 * one of them used to import as a plain `process` box with the service name in
 * it: the mark was lost and the drawing stopped being an architecture.
 */
export function vendorIconWord(style: StyleMap): string | undefined {
  const shape = (style.shape ?? '').toLowerCase();
  const word = (vendor: string, name: string): string =>
    `${vendor}-${name.replace(/^(amazon|aws|google|gcp|azure)_/, '').replace(/[_\s.]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')}`;
  for (const ref of [style.resicon, style.pricon].map((v) => (v ?? '').toLowerCase())) {
    const m = /^mxgraph\.(aws\d?|gcp\d?|azure)\.(.+)$/.exec(ref);
    if (m) return word(m[1].startsWith('aws') ? 'aws' : m[1].startsWith('gcp') ? 'gcp' : 'azure', m[2]);
  }
  const m = /^mxgraph\.(aws\d?|gcp\d?|azure)\.(.+)$/.exec(shape);
  if (m && !/^(group|groupcenter|resourceicon|producticon|generic|label|arrow\w*|line|text)$/.test(m[2])) {
    return word(m[1].startsWith('aws') ? 'aws' : m[1].startsWith('gcp') ? 'gcp' : 'azure', m[2]);
  }
  const img = (style.image ?? '').toLowerCase();
  const az = /img\/lib\/(?:azure\d?|mscae)\/(?:[^/]+\/)*([^/]+)\.svg$/.exec(img);
  if (az) return word('azure', az[1].replace(/^\d+-icon-service-/, ''));
  return undefined;
}

/** draw.io writes inline images as `data:image/svg+xml,<base64>` with no `;base64` marker. */
export function drawioImageSrc(image: string | undefined): string | undefined {
  const v = (image ?? '').trim();
  if (!v) return undefined;
  const m = /^data:(image\/[\w+.-]+),(.*)$/s.exec(v);
  if (m && !/;base64$/.test(m[1]) && /^[A-Za-z0-9+/=\s]+$/.test(m[2]) && !m[2].startsWith('%')) return `data:${m[1]};base64,${m[2]}`;
  return /^(data:|https?:)/.test(v) ? v : undefined;
}

function styleToNodeStyle(style: StyleMap): NodeStyle {
  const st: NodeStyle = {};
  const fill = colour(style.fillcolor);
  const stroke = colour(style.strokecolor);
  const font = colour(style.fontcolor);
  if (fill) st.fill = fill;
  if (stroke) st.stroke = stroke;
  if (font) st.color = font;
  if (style.strokewidth) st.strokeWidth = num(style.strokewidth, 1.6);
  if (style.fontsize) st.fontSize = num(style.fontsize, 15);
  if (style.fontfamily) st.fontFamily = style.fontfamily;
  if (style.fontstyle) {
    const bits = num(style.fontstyle, 0);
    if (bits & 1) st.fontWeight = 700;
  }
  if (style.dashed === '1') st.strokeStyle = (style.dashpattern ?? '').startsWith('1 ') ? 'dotted' : 'dashed' as LineStyle;
  if (style.opacity) st.opacity = Math.min(1, Math.max(0, num(style.opacity, 100) / 100));
  // mxGraph writes 0–100; 100 is the default and is not worth an override
  if (style.fillopacity !== undefined) {
    const a = Math.min(1, Math.max(0, num(style.fillopacity, 100) / 100));
    if (a < 1) st.fillOpacity = a;
  }
  if (style.shadow === '1') st.shadow = true;
  if (style.align === 'left' || style.align === 'right' || style.align === 'center') st.align = style.align;
  if (style.verticalalign === 'top' || style.verticalalign === 'bottom') {
    st.valign = style.verticalalign === 'top' ? 'top' : 'bottom';
  } else if (style.verticalalign === 'middle') st.valign = 'middle';
  return st;
}

const geometryOf = (cell: XmlNode): XmlNode | undefined =>
  cell.children.find((c) => c.tag === 'mxgeometry');

const cellIsTrue = (value: string | undefined): boolean => value === '1' || value === 'true';

function edgeRouting(style: StyleMap): EdgeRouting {
  if (style.curved === '1') return 'curved';
  const kind = style.edgestyle ?? '';
  if (kind === 'elbowEdgeStyle') return 'elbow';
  if (kind === 'orthogonalEdgeStyle' || kind === 'entityRelationEdgeStyle') return 'orthogonal';
  if (kind === 'none' || style.edgestyle === '') return 'straight';
  return 'orthogonal';
}

const portFrom = (x: string | undefined, y: string | undefined): PortSide | undefined => {
  if (x === undefined || y === undefined) return undefined;
  return PORT_BY_XY[`${Number(x)},${Number(y)}`];
};

const arrowOf = (name: string | undefined, fallback: ArrowHead): ArrowHead =>
  (name === undefined ? fallback : (ARROW_BY_NAME[name.toLowerCase()] ?? fallback));

// ───────────────────────────────────────────────── extraction
/** Pull the `<mxGraphModel>` XML out of a clipboard string, or report the compressed payload. */
export function extractDrawioXml(text: string): { xml: string } | { compressed: string } | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!/<(mxgraphmodel|mxfile|mxlibrary)\b/i.test(trimmed)) return null;

  // A library has to be recognised BEFORE the bare-model regex: its JSON
  // payload contains an escaped `<mxGraphModel id=\"0\">` copy, which the
  // regex below happily matches and hands on with the backslashes still in it.
  //   <mxlibrary>[{"xml":"…"}]</mxlibrary>
  const library = /<mxlibrary[^>]*>([\s\S]*?)<\/mxlibrary>/i.exec(trimmed);
  if (library) {
    try {
      const entries = JSON.parse(library[1].trim()) as { xml?: string }[];
      const xmls = (Array.isArray(entries) ? entries : []).map((e) => e?.xml).filter(Boolean) as string[];
      if (xmls.length) {
        // plain-XML entries are concatenated; a compressed one is decoded by
        // the caller. A mixed library keeps whichever plain entries it has.
        const plain = xmls.filter((x) => /^\s*</.test(x));
        if (plain.length === xmls.length) return { xml: plain.join('\n') };
        if (plain.length) return { xml: plain.join('\n') };
        return { compressed: xmls[0] };
      }
    } catch { /* not a library we understand */ }
  }

  const direct = /<mxGraphModel[\s\S]*?<\/mxGraphModel>/i.exec(trimmed);
  if (direct) return { xml: direct[0] };

  // <mxfile><diagram>…</diagram></mxfile> — inner text is either XML or base64
  const diagram = /<diagram\b[^>]*>([\s\S]*?)<\/diagram>/i.exec(trimmed);
  if (diagram) {
    const body = diagram[1].trim();
    if (/^</.test(body)) return { xml: body };
    if (body) return { compressed: body };
  }
  return null;
}

/** deflate-raw + base64 (+ optional URI encoding) → XML. */
export async function inflateDrawio(payload: string): Promise<string> {
  const bytes = base64ToBytes(payload);
  const raw = await inflateRawAsync(bytes);
  const text = new TextDecoder().decode(raw);
  try { return decodeURIComponent(text); } catch { return text; }
}

// ───────────────────────────────────────────────── main parse
/** Parse decoded mxGraph XML into an importable diagram. Never throws. */
export function drawioXmlToDiagram(xml: string, title = 'draw.io paste'): ImportOutcome {
  if (typeof xml !== 'string' || !/<mxCell|<mxGraphModel|<object|<UserObject/i.test(xml)) {
    return { ok: false, error: 'not a draw.io document' };
  }
  const tree = parseXml(xml);
  const model = findAll(tree, 'mxgraphmodel')[0];
  const diagram: ImportedDiagram = emptyDiagram(title);
  if (model) {
    diagram.width = num(model.attrs.pageWidth ?? model.attrs.pagewidth, diagram.width);
    diagram.height = num(model.attrs.pageHeight ?? model.attrs.pageheight, diagram.height);
  }

  // `<object label="…"><mxCell …/></object>` wrappers carry the label + metadata
  const labels = new Map<XmlNode, { label: string; meta: Record<string, unknown> }>();
  for (const tag of ['object', 'userobject']) {
    for (const wrapper of findAll(tree, tag)) {
      const inner = wrapper.children.find((c) => c.tag === 'mxcell');
      if (!inner) continue;
      const { label = '', id, ...rest } = wrapper.attrs;
      if (id && !inner.attrs.id) inner.attrs.id = id;
      labels.set(inner, { label, meta: rest });
    }
  }

  const cells = findAll(tree, 'mxcell');
  const nodeIds = new Set<ID>();
  const warnings: string[] = [];
  let counter = 0;

  // ── pass 1: vertices
  for (const cell of cells) {
    if (!cellIsTrue(cell.attrs.vertex)) continue;
    const geo = geometryOf(cell);
    if (!geo) continue;
    const wrap = labels.get(cell);
    const style = parseStyle(cell.attrs.style ?? '');
    const kind = styleToKind(style);
    const id: ID = cell.attrs.id || `dio_${counter += 1}`;
    const lines = htmlToLines(wrap?.label ?? cell.attrs.value ?? '');
    const node: DNode = {
      id,
      kind,
      x: Math.round(num(geo.attrs.x, 0)),
      y: Math.round(num(geo.attrs.y, 0)),
      w: Math.max(8, Math.round(num(geo.attrs.width, 120))),
      h: Math.max(8, Math.round(num(geo.attrs.height, 60))),
      layer: 'base',
      styleKey: kind,
    };
    if (lines.length) node.text = lines[0];
    if (lines.length > 1) node.body = lines.slice(1).join(' · ');
    const st = styleToNodeStyle(style);
    // a cloud service is a service tile: its mark, its caption beneath
    const service = kind === 'group' ? undefined : vendorIconWord(style);
    const mark = service ? resolveIcon(service) : undefined;
    if (mark) {
      const [tw, th] = defaultSize('cloudTile');
      const cx = node.x + node.w / 2;
      node.kind = 'cloudTile';
      node.styleKey = 'cloudTile';
      // the draw.io icon is the glyph alone with its label below it; the tile
      // is glyph + caption, so it keeps the glyph's centre column and top
      node.x = Math.round(cx - tw / 2);
      node.y = Math.round(node.y - 8);
      node.w = tw; node.h = th;
      node.image = { src: mark.src, fit: 'contain', alt: mark.name, naturalW: 24, naturalH: 24 };
      node.meta = { ...(node.meta ?? {}), iconWord: service, iconId: mark.id };
      if (!node.text) node.text = mark.name;
      // the cell's fill is the mark's own colour, not a box to paint
      delete st.fill; delete st.stroke; delete st.strokeWidth;
    } else if (kind === 'icon') {
      const src = drawioImageSrc(style.image);
      if (src) node.image = { src, fit: 'contain', alt: node.text ?? 'image' };
    }
    if (Object.keys(st).length) node.style = st;
    if (style.rotation) node.rotation = num(style.rotation, 0);
    if (wrap && Object.keys(wrap.meta).length) node.meta = { ...(node.meta ?? {}), drawio: wrap.meta };
    diagram.nodes[id] = node;
    diagram.order.push(id);
    nodeIds.add(id);
  }

  // Parents (groups / swimlanes): mxGraph stores a child's geometry *relative to
  // its parent*, so link the two and promote the child to absolute coordinates.
  for (const cell of cells) {
    const id = cell.attrs.id;
    const parent = cell.attrs.parent;
    if (id && parent && diagram.nodes[id] && diagram.nodes[parent]) diagram.nodes[id].parent = parent;
  }
  const absolute = new Set<ID>();
  const toAbsolute = (id: ID, seen: Set<ID> = new Set()): void => {
    const node = diagram.nodes[id];
    if (!node || absolute.has(id) || seen.has(id)) return;
    seen.add(id);
    if (node.parent && diagram.nodes[node.parent]) {
      toAbsolute(node.parent, seen);
      node.x += diagram.nodes[node.parent].x;
      node.y += diagram.nodes[node.parent].y;
    }
    absolute.add(id);
  };
  for (const id of diagram.order) toAbsolute(id);

  // ── pass 2: edges
  for (const cell of cells) {
    if (!cellIsTrue(cell.attrs.edge)) continue;
    const wrap = labels.get(cell);
    const style = parseStyle(cell.attrs.style ?? '');
    const id: ID = cell.attrs.id || `dio_e${counter += 1}`;
    const source = cell.attrs.source && nodeIds.has(cell.attrs.source) ? cell.attrs.source : undefined;
    const target = cell.attrs.target && nodeIds.has(cell.attrs.target) ? cell.attrs.target : undefined;
    const geo = geometryOf(cell);
    const points = geo?.children.find((c) => c.tag === 'array' && c.attrs.as === 'points');
    const mxPoints = (geo?.children ?? []).filter((c) => c.tag === 'mxpoint');
    const at = (as: string): { x: number; y: number } | undefined => {
      const p = mxPoints.find((c) => c.attrs.as === as);
      return p ? { x: num(p.attrs.x, 0), y: num(p.attrs.y, 0) } : undefined;
    };
    const from = source
      ? { node: source, port: portFrom(style.exitx, style.exity) }
      : { point: at('sourcePoint') ?? { x: 0, y: 0 } };
    const to = target
      ? { node: target, port: portFrom(style.entryx, style.entryy) }
      : { point: at('targetPoint') ?? { x: 120, y: 0 } };
    if (!source && !target && !at('sourcePoint') && !at('targetPoint')) {
      warnings.push(`edge ${id} has no endpoints and was skipped`);
      continue;
    }
    const label = htmlToLines(wrap?.label ?? cell.attrs.value ?? '').join(' ');
    const edge: DEdge = {
      id,
      from,
      to,
      routing: edgeRouting(style),
      layer: 'base',
      style: {
        ...(colour(style.strokecolor) ? { stroke: colour(style.strokecolor) } : {}),
        ...(style.strokewidth ? { strokeWidth: num(style.strokewidth, 2) } : {}),
        ...(style.dashed === '1' ? { strokeStyle: ((style.dashpattern ?? '').startsWith('1 ') ? 'dotted' : 'dashed') as LineStyle } : {}),
        ...(colour(style.fontcolor) ? { color: colour(style.fontcolor) } : {}),
        ...(style.fontsize ? { fontSize: num(style.fontsize, 11) } : {}),
        start: arrowOf(style.startarrow, 'none'),
        end: arrowOf(style.endarrow, 'arrow'),
      },
    };
    if (label) edge.label = label;
    if (points?.children.length) {
      edge.waypoints = points.children
        .filter((p) => p.tag === 'mxpoint')
        .map((p) => ({ x: num(p.attrs.x, 0), y: num(p.attrs.y, 0) }));
    }
    diagram.edges[id] = edge;
  }

  if (!diagram.order.length && !Object.keys(diagram.edges).length) {
    return { ok: false, error: 'no draw.io cells found' };
  }
  diagram.warnings = warnings;
  return { ok: true, diagram: fitDiagram(diagram) };
}

/** Clipboard string (any of the three wrappers) → diagram. Async: may inflate. */
export async function drawioTextToDiagram(text: string, title = 'draw.io paste'): Promise<ImportOutcome> {
  const found = extractDrawioXml(text);
  if (!found) return { ok: false, error: 'not a draw.io payload' };
  if ('xml' in found) return drawioXmlToDiagram(found.xml, title);
  try {
    return drawioXmlToDiagram(await inflateDrawio(found.compressed), title);
  } catch (err) {
    return { ok: false, error: `could not decompress draw.io payload: ${(err as Error).message}` };
  }
}

/** Quick predicate used by the clipboard sniffer. */
export const isDrawioPayload = (text: string): boolean => extractDrawioXml(text) !== null;
