/**
 * Entity-relationship stencils.
 *
 * An ERD entity is a *content driven* shape, like the `table` stencil: the
 * node's `body` holds one attribute per line and the stencil draws the whole
 * attribute list itself (dividers **and** text) inside `decor()`, so the rows
 * and the text can never disagree. That is deliberate — the shared label
 * renderer (`style/labelGeometry.ts` → `richText.wrapRuns`) treats a newline as
 * ordinary whitespace, re-wraps the whole body into a centred block and so
 * cannot line an attribute up with its divider.
 *
 * The node's own label still draws the entity **name**: `inset()` reports the
 * header band, so the title lands in it. The body must not be drawn twice, so
 * ERD entities carry `bodyColor: 'none'` (see `catalog.ts`), which both
 * renderers honour by painting the body with `fill:none`. `erdBodyHidden()`
 * reports whether a node is set up that way and `erdEntityStyle()` returns the
 * patch that fixes one that is not.
 *
 * Attribute syntax is plain text so it survives the inline editor, the
 * inspector, copy/paste and save/load:
 *
 *     PK id: uuid
 *     FK order_id: uuid
 *     email: text
 *
 * A leading key marker (PK / FK / PFK / UQ / NN / IX) is rendered as a small
 * muted chip, the name in the node ink, and the type muted and right aligned.
 */
import type { DNode, NodeStyle, Rect } from '../engine/types.ts';
import type { ShapeDef } from '../engine/shapes.ts';
import { clamp, decorPath, diamondIn, esc, fitLabel, inset, linePath, n2, polyPath, rrPath, safeH, safeW } from './geom.ts';
import { nodeAt, nodeInks } from './nodeContext.ts';
import { contrast } from '../engine/themeTechnical.ts';
import { textWidth as interWidth } from '../style/interMetrics.ts';

// ───────────────────────────────────────────── attribute model

/** Key markers an attribute line may start with. */
export const ERD_MARKERS = ['PK', 'FK', 'PFK', 'UQ', 'NN', 'IX'] as const;
export type ErdMarker = (typeof ERD_MARKERS)[number];

export interface ErdAttribute {
  /** key role marker, upper-cased, or null when the line has none */
  marker: ErdMarker | null;
  /** attribute name, without the marker and without the type */
  name: string;
  /** type after the first colon, or null */
  type: string | null;
  /** the line as written */
  raw: string;
}

const MARKER_RE = new RegExp(`^\\s*(${ERD_MARKERS.join('|')})\\b[\\s:]*`, 'i');

/** Parse one attribute line. Never throws; a blank line yields an empty name. */
export function parseAttribute(line: string): ErdAttribute {
  const raw = String(line ?? '');
  let rest = raw.trim();
  let marker: ErdMarker | null = null;
  const m = MARKER_RE.exec(rest);
  if (m) {
    marker = m[1].toUpperCase() as ErdMarker;
    rest = rest.slice(m[0].length).trim();
  }
  const at = rest.indexOf(':');
  const name = at >= 0 ? rest.slice(0, at).trim() : rest;
  const type = at >= 0 ? rest.slice(at + 1).trim() || null : null;
  return { marker, name, type, raw };
}

/** Split a node body into attributes, dropping blank lines. */
export function parseAttributes(body: string | undefined): ErdAttribute[] {
  return String(body ?? '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map(parseAttribute);
}

/** Render one attribute back to its plain-text line. */
export function formatAttribute(a: Pick<ErdAttribute, 'marker' | 'name' | 'type'>): string {
  const head = a.marker ? `${a.marker} ` : '';
  const tail = a.type ? `: ${a.type}` : '';
  return `${head}${a.name}${tail}`;
}

/** Rewrite one line of a body, e.g. to toggle a key marker. */
export function withAttribute(body: string | undefined, index: number, next: Partial<ErdAttribute>): string {
  const list = parseAttributes(body);
  if (index < 0 || index >= list.length) return String(body ?? '');
  const cur = list[index];
  list[index] = { ...cur, ...next, raw: '' };
  return list.map((a) => formatAttribute(a)).join('\n');
}

/** Toggle a key marker on one attribute (setting it to null when it matches). */
export function toggleMarker(body: string | undefined, index: number, marker: ErdMarker): string {
  const list = parseAttributes(body);
  if (index < 0 || index >= list.length) return String(body ?? '');
  return withAttribute(body, index, { marker: list[index].marker === marker ? null : marker });
}

// ───────────────────────────────────────────── row geometry

/**
 * Room for `s` when sizing an entity: the drawn width in the bundled face
 * (`style/interMetrics.ts`), never less than the 0.55 em (0.6 em bold) per
 * character the entities have always been sized with — that allowance is
 * the air the layouts were tuned on; the drawn width is what keeps capitals
 * and digits from being cut.
 */
export const textWidth = (s: string, size: number, weight = 400): number => {
  const t = String(s ?? '');
  return Math.max(t.length * size * (weight >= 600 ? 0.6 : 0.55), interWidth(t, size, weight));
};

export interface ErdRow {
  attr: ErdAttribute;
  /** top of the row band */
  y: number;
  /** height of the row band */
  h: number;
  /** baseline the row's text is drawn on — always inside [y, y + h] */
  baseline: number;
}

export interface ErdRowGeometry {
  /** height of the header band holding the entity name */
  headH: number;
  /** y of every *interior* divider (header divider excluded) */
  ys: number[];
  rows: ErdRow[];
  rowH: number;
  /** font size the attribute text is drawn at */
  size: number;
  /** horizontal padding inside the entity */
  pad: number;
}

export const HEADER_MIN = 15;
export const HEADER_MAX = 34;

export function headerHeight(r: Rect): number {
  const h = safeH(r);
  return clamp(h * 0.3, Math.min(HEADER_MIN, h * 0.5), HEADER_MAX);
}

/**
 * Row bands for an entity's attribute list.
 *
 * `ys` keeps its historical meaning — the interior dividers only — so the row
 * count is `ys.length + 1`; `rows` adds the band each attribute is drawn in.
 */
export function attributeRows(
  r: Rect, body: string | undefined, style?: NodeStyle,
): ErdRowGeometry {
  const h = safeH(r), w = safeW(r);
  const headH = headerHeight(r);
  const attrs = parseAttributes(body);
  const count = attrs.length || 3;
  const rest = h - headH;
  const rowH = rest / count;
  const ys: number[] = [];
  if (rest > 12 && count > 1) for (let i = 1; i < count; i++) ys.push(r.y + headH + rowH * i);

  const size = clamp(style?.bodySize ?? 11.5, 6, Math.max(6, rowH * 0.62));
  const rows: ErdRow[] = attrs.map((attr, i) => {
    const y = r.y + headH + rowH * i;
    return { attr, y, h: rowH, baseline: y + rowH / 2 + size * 0.34 };
  });
  return { headH, ys, rows, rowH, size, pad: clamp(w * 0.05, 4, 12) };
}

// ───────────────────────────────────────────── drawing

const MUTED = '#6B7C90';

/** A `<text>` for the entity's own drawing, tagged so tests and tooling can
 *  find the rows in the canvas DOM and in an exported file. */
function rowText(
  x: number, y: number, s: string,
  o: { size: number; fill: string; weight?: number; anchor?: 'start' | 'end'; row?: number; part?: string },
): string {
  if (!s) return '';
  return `<text x="${n2(x)}" y="${n2(y)}" font-size="${n2(o.size)}" ` +
    `text-anchor="${o.anchor ?? 'start'}" fill="${o.fill}" stroke="none" ` +
    `font-weight="${o.weight ?? 400}" font-family="'Inter Display', Inter, system-ui, sans-serif"` +
    (o.row === undefined ? '' : ` data-erd-row="${o.row}"`) +
    (o.part ? ` data-erd-part="${o.part}"` : '') +
    `>${esc(s)}</text>`;
}

/**
 * The attribute list: header divider, one divider per row boundary, and the
 * text of every attribute laid out inside its own band.
 *
 * `lookup` is the rect the node is indexed by (the outer rect), `draw` the rect
 * the grid is drawn in — they differ for a weak entity, whose inner frame holds
 * the rows. Passing both is what makes a weak entity show its own attributes
 * instead of the generic three-row fallback.
 */
export function entityDecor(lookup: Rect, draw: Rect = lookup): string {
  const node = nodeAt(lookup);
  // an entity with no attributes is its name alone (`headerOnly`): no empty
  // rows ruled under it (QUALITY-6); an unresolved rect (a palette thumbnail)
  // still draws the generic three-row entity
  if (headerOnly(node)) return '';
  const style = node?.style;
  const g = attributeRows(draw, node?.body, style);
  const w = safeW(draw);
  const right = draw.x + w;
  // the document's ink, not a fixed navy: on a dark palette the rows were
  // navy on navy (VISUAL-1); the muted type colour likewise falls back to the
  // theme's body ink when it would not read on this fill
  const { base, full } = nodeInks(node);
  const ink = full.color ?? '#0B1F3A';
  const fill = full.fill && /^#[0-9a-f]{6}$/i.test(full.fill) ? full.fill : '#FFFFFF';
  const muted = contrast(MUTED, fill) >= 4.5 ? MUTED : (base.bodyColor && base.bodyColor !== 'none' ? base.bodyColor : ink);

  const dividers = [
    linePath(draw.x, draw.y + g.headH, right, draw.y + g.headH),
    ...g.ys.map((y) => linePath(draw.x, y, right, y)),
  ];
  let out = decorPath(dividers.join(' '), { width: 1 });

  if (!g.rows.length || g.rowH < 7 || w < 40) return out;

  const size = g.size;
  const pad = g.pad;
  const hasMarker = g.rows.some((r) => r.attr.marker);
  const markerSize = size * 0.78;
  // the chip is the marker plus 0.3 em each side; the name starts a clear
  // 0.45 em after it (it used to start 0.4 px after the chip: "PKid")
  const markerW = hasMarker
    ? Math.max(...g.rows.map((r) => textWidth(r.attr.marker ?? '', markerSize, 700))) + markerSize * 0.6 + size * 0.45 : 0;
  const nameX = draw.x + pad + markerW;
  const typeX = right - pad;
  const avail = Math.max(8, typeX - nameX);

  g.rows.forEach((row, i) => {
    const { marker, name, type } = row.attr;
    if (marker) {
      const cw = textWidth(marker, markerSize, 700) + markerSize * 0.6;
      const ch = size * 1.25;
      out += `<rect x="${n2(draw.x + pad)}" y="${n2(row.baseline - ch * 0.78)}" ` +
        `width="${n2(cw)}" height="${n2(ch)}" rx="${n2(Math.min(3, ch / 2))}" ` +
        `fill="${ink}" opacity="0.08" stroke="none" data-erd-row="${i}" data-erd-part="chip"/>`;
      out += rowText(draw.x + pad + markerSize * 0.3, row.baseline, marker,
        { size: markerSize, fill: muted, weight: 700, row: i, part: 'marker' });
    }
    const typeW = type ? Math.min(textWidth(type, size), avail * 0.55) : 0;
    const nameW = Math.max(8, avail - (typeW ? typeW + size * 0.7 : 0));
    const nameWeight = marker === 'PK' || marker === 'PFK' ? 650 : 450;
    out += rowText(nameX, row.baseline, fitLabel(name, nameW, size, nameWeight),
      { size, fill: ink, weight: nameWeight, row: i, part: 'name' });
    if (type && typeW > size) {
      out += rowText(typeX, row.baseline, fitLabel(type, typeW, size),
        { size, fill: muted, anchor: 'end', row: i, part: 'type' });
    }
  });
  return out;
}

// ───────────────────────────────────────────── sizing

/** Room the header band needs, and the height of one attribute row. */
export const HEADER_H = 30;
export const ROW_H = 22;

/**
 * Natural size for an entity: tall enough for its attribute count, wide enough
 * for the widest `marker name : type` line (and for the entity name).
 */
export function erdEntitySize(
  n: { text?: string; body?: string; style?: NodeStyle }, weak = false,
): [number, number] {
  const attrs = parseAttributes(n.body);
  const size = n.style?.bodySize ?? 11.5;
  const titleSize = n.style?.fontSize ?? 13;
  const markerSize = size * 0.78;
  const hasMarker = attrs.some((a) => a.marker);
  const markerW = hasMarker
    ? Math.max(...attrs.map((a) => textWidth(a.marker ?? '', markerSize, 700))) + size * 0.5 : 0;
  const widest = attrs.reduce((acc, a) => {
    const line = textWidth(a.name, size, 500) + (a.type ? textWidth(a.type, size) + size * 0.9 : 0);
    return Math.max(acc, line);
  }, 0);
  const titleW = textWidth(n.text ?? '', titleSize, 650);
  const gutter = weak ? 40 : 26;
  const w = clamp(Math.ceil(Math.max(markerW + widest, titleW) + gutter), 170, 460);
  // no attributes: a box for the name alone, not a tall card of empty rows
  if (!attrs.length) return [Math.round(w / 2) * 2, weak ? 64 : 52];
  const rows = attrs.length;
  const h = clamp(Math.ceil((weak ? HEADER_H + 12 : HEADER_H) + rows * ROW_H + (weak ? 12 : 0)), 90, 900);
  return [Math.round(w / 2) * 2, Math.round(h / 2) * 2];
}

// ───────────────────────────────────────────── body suppression

export const isErdEntityKind = (kind: string | undefined): boolean =>
  kind === 'erdEntity' || kind === 'erdWeakEntity';

/** True when the shared label renderer will not paint this node's body. */
export const erdBodyHidden = (n: Pick<DNode, 'style'> | null | undefined): boolean =>
  (n?.style?.bodyColor ?? '') === 'none';

/** Style patch that hands the attribute list to the stencil. */
export const erdEntityStyle = (cur: NodeStyle | undefined): NodeStyle => ({
  ...(cur ?? {}), bodyColor: 'none', align: 'left', valign: 'top',
});

// ───────────────────────────────────────────── shapes

/** Title band: the header, so the node's own label draws the entity name in
 *  it, vertically centred on the band. */
/** True for a resolved entity node that lists no attributes. */
const headerOnly = (node: Pick<DNode, 'body'> | null | undefined): boolean =>
  !!node && parseAttributes(node.body).length === 0;

function headerInset(r: Rect, gap = 0): Rect {
  const node = nodeAt(r);
  const fs = node?.style?.fontSize ?? 13;
  const box = gap ? inset(r, gap, gap) : r;
  // with no attributes the whole box is the header: the name sits in its middle
  const headH = headerOnly(node) ? safeH(box) : headerHeight(box);
  const p = clamp(safeW(box) * 0.05, 4, 12);
  const y = box.y + Math.max(1, headH / 2 - fs * 0.64);
  return { x: box.x + p, y, w: Math.max(1, safeW(box) - 2 * p), h: Math.max(1, headH - (y - box.y) - 1) };
}

export const ERD_SHAPES: Record<string, ShapeDef> = {
  erdEntity: {
    label: 'Entity', group: 'uml', size: [220, 140],
    path: (r) => rrPath(r, 3),
    decor: (r) => entityDecor(r),
    inset: (r) => headerInset(r),
  },
  erdWeakEntity: {
    label: 'Weak entity', group: 'uml', size: [220, 140],
    path: (r) => rrPath(r, 3),
    decor: (r) => {
      const g = clamp(Math.min(safeW(r), safeH(r)) * 0.05, 2.5, 7);
      const innerR = { x: r.x + g, y: r.y + g, w: Math.max(1, safeW(r) - 2 * g), h: Math.max(1, safeH(r) - 2 * g) };
      return decorPath(rrPath(innerR, 2), { width: 1 }) + entityDecor(r, innerR);
    },
    inset: (r) => headerInset(r, clamp(Math.min(safeW(r), safeH(r)) * 0.05, 2.5, 7)),
  },
  erdRelationship: {
    label: 'Relationship', group: 'uml', size: [160, 100],
    path: diamondIn,
    decor: (r) => {
      const w = safeW(r), h = safeH(r);
      const k = 0.12;
      return decorPath(polyPath([
        [r.x + w / 2, r.y + h * k], [r.x + w * (1 - k), r.y + h / 2],
        [r.x + w / 2, r.y + h * (1 - k)], [r.x + w * k, r.y + h / 2],
      ]), { width: 0.9, opacity: 0.45 });
    },
    inset: (r) => inset(r, safeW(r) * 0.22, safeH(r) * 0.26),
  },
};
