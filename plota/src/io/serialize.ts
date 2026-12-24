/**
 * Document (de)serialization: JSON in, JSON out, plus the two tiny browser
 * helpers every exporter needs. `jsonToDoc` never throws — it validates,
 * migrates old payloads and reports what it had to repair.
 */
import { safeBadgeColor } from '../engine/badge';
import { scrubDocInPlace } from './markupSafe';
import type {
  Doc, DiagramFile, PageEntry, DEdge, DNode, EdgeRouting, ExportOptions, ID, Layer, ShapeKind, Theme,
} from '../engine/types.ts';
import { DEFAULT_EXPORT } from '../engine/types.ts';
import { normalizeNodeImage } from './normalizeNodeImage.ts';
import { normalizeChartSpec } from '../chart/data.ts';
import { SHAPES } from '../engine/shapes.ts';
import { THEME } from '../engine/theme.ts';
import { TECHNICAL_THEME } from '../engine/themeTechnical.ts';
import { cleanBorders } from '../style/borderGeometry.ts';
import { cleanNotes, cleanNotesPanel, migrateLegacyNotes } from '../notes/model.ts';
import { resolveFileAssets, stringifyWithAssets } from './assetStore.ts';

// the interactive page is one more document-to-file writer; re-exported here so
// every consumer that already reads serialize gets it without a new import path
export { docToHtml } from './htmlViewer.ts';

export const SCHEMA_VERSION = 1;
export const DIAGRAM_FILE_VERSION = 2;

export interface LoadOk { ok: true; doc: Doc; warnings: string[] }
export interface LoadErr { ok: false; error: string }
export type LoadResult = LoadOk | LoadErr;

// ───────────────────────────────────────────────── read helpers
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const numOr = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

// ───────────────────────────────────────────────── export options
const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : fallback;

/**
 * Validate/repair a persisted `exportOptions` block. Missing or badly typed
 * fields fall back to `DEFAULT_EXPORT`; `padding` stays absent unless the input
 * carries a real number, so the result round-trips byte-for-byte.
 *
 * `includeReference` is deliberately opt-in: anything other than a literal
 * `true` reads as false. An always-on overlay is what washed out earlier
 * exports.
 */
export function cleanExportOptions(raw: unknown): ExportOptions {
  const o = isObj(raw) ? raw : {};
  const out: ExportOptions = {
    includeHeader: bool(o.includeHeader, DEFAULT_EXPORT.includeHeader),
    includeFooter: bool(o.includeFooter, DEFAULT_EXPORT.includeFooter),
    includeReference: o.includeReference === true,
    referenceText: str(o.referenceText) ?? DEFAULT_EXPORT.referenceText ?? '',
    referenceOpacity: Math.max(0, Math.min(1,
      numOr(o.referenceOpacity, DEFAULT_EXPORT.referenceOpacity ?? 0.06))),
    transparent: bool(o.transparent, DEFAULT_EXPORT.transparent ?? false),
    scale: Math.max(0.1, Math.min(16, numOr(o.scale, DEFAULT_EXPORT.scale ?? 3))),
    // smartRoute used to be dropped here, which silently pinned every export to
    // "on" no matter what the document or the caller asked for
    smartRoute: bool(o.smartRoute, DEFAULT_EXPORT.smartRoute ?? true),
  };
  const padRaw = numOr(o.padding, NaN);
  if (Number.isFinite(padRaw)) out.padding = Math.max(0, Math.min(4000, padRaw));
  if (typeof o.edgeJumps === 'boolean') out.edgeJumps = o.edgeJumps;
  return out;
}

// ───────────────────────────────────────────────── write
/** Stable, pretty JSON. `space` 0 gives the compact form. */
export function docToJson(doc: Doc, space: number = 1): string {
  // export metadata travels with the document; fill it so a saved file always
  // states what it wants rather than inheriting whatever the next app defaults to
  const out: Doc = { ...doc, exportOptions: cleanExportOptions(doc.exportOptions) };
  return JSON.stringify(out, null, space);
}

export function diagramFileToJson(file: DiagramFile, space: number = 1): string {
  const pages = file.pages.map((p) => ({
    ...p,
    doc: { ...p.doc, exportOptions: cleanExportOptions(p.doc.exportOptions) },
  }));
  const title = file.title || pages[0]?.doc.title || 'Untitled diagram';
  // large data URIs (pictures, fonts) are written once, in the file's `assets` store (io/assetStore.ts)
  return stringifyWithAssets({ ...file, title, pages, version: DIAGRAM_FILE_VERSION }, space);
}

export interface DiagramFileLoadOk { ok: true; file: DiagramFile; warnings: string[] }
export interface DiagramFileLoadErr { ok: false; error: string }
export type DiagramFileLoadResult = DiagramFileLoadOk | DiagramFileLoadErr;

export function jsonToDiagramFile(text: string): DiagramFileLoadResult {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (err) { return { ok: false, error: `not valid JSON: ${(err as Error).message}` }; }
  if (!isObj(raw)) return { ok: false, error: 'document must be a JSON object' };
  return diagramFileFromValue(raw);
}

/** `jsonToDiagramFile` for an already-parsed value (resolved in place: see `io/assetStore.ts`). */
export function diagramFileFromValue(raw: Record<string, unknown>): DiagramFileLoadResult {
  const store = resolveFileAssets(raw);
  if (Array.isArray(raw.pages)) {
    const warnings: string[] = [];
    if (store.missing.length) warnings.push(`${store.missing.length} picture${store.missing.length === 1 ? ' is' : 's are'} missing from the file's asset store`);
    const pages: PageEntry[] = [];
    for (const [index, entry] of raw.pages.entries()) {
      if (!isObj(entry) || !isObj(entry.doc)) { warnings.push(`page ${index + 1} was invalid and skipped`); continue; }
      const page = normalizeDoc(entry.doc);
      if (!page.ok) { warnings.push(`page ${index + 1} failed validation: ${page.error}`); continue; }
      pages.push({ id: str(entry.id) ?? page.doc.id, name: str(entry.name) ?? `Page ${index + 1}`, doc: page.doc });
      warnings.push(...page.warnings.map((w) => `page ${index + 1}: ${w}`));
    }
    if (!pages.length) return { ok: false, error: 'document contains no valid pages' };
    const active = str(raw.activePageId);
    return { ok: true, file: { id: str(raw.id) ?? `file_${Math.random().toString(36).slice(2, 9)}`, version: 2, title: str(raw.title) ?? pages[0].name, pages, activePageId: pages.some((p) => p.id === active) ? active : pages[0].id, meta: isObj(raw.meta) ? raw.meta : undefined }, warnings };
  }
  const page = normalizeDoc(raw);
  if (!page.ok) return page;
  return { ok: true, file: { id: `file_${page.doc.id}`, version: 2, title: page.doc.title, pages: [{ id: page.doc.id, name: page.doc.title || 'Page 1', doc: page.doc }], activePageId: page.doc.id }, warnings: page.warnings.map((w) => `legacy page: ${w}`) };
}

const KINDS = new Set(Object.keys(SHAPES));
const ROUTINGS = new Set<EdgeRouting>(['orthogonal', 'straight', 'curved', 'elbow', 'smart']);
const PORTS = new Set(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);

function migrateKind(raw: unknown, warn: (s: string) => void): ShapeKind {
  const k = str(raw) ?? 'process';
  if (KINDS.has(k)) return k as ShapeKind;
  // legacy aliases from the python generator / older schemas
  const ALIAS: Record<string, ShapeKind> = {
    proc: 'process', dec: 'decision', terminator: 'stop', cylinder: 'store',
    db: 'database', diamond: 'decision', hexagon: 'gate', parallelogram: 'data',
    roundrect: 'process', box: 'rect', swimlane: 'lane', layer: 'plane',
    subgraph: 'group', label: 'text', msg: 'text',
  };
  if (ALIAS[k]) return ALIAS[k];
  warn(`unknown shape kind "${k}" → process`);
  return 'process';
}

function cleanEnd(raw: unknown): DEdge['from'] {
  if (!isObj(raw)) return {};
  const out: DEdge['from'] = {};
  const node = str(raw.node);
  if (node) out.node = node;
  const port = str(raw.port);
  if (port && PORTS.has(port)) out.port = port as NonNullable<DEdge['from']['port']>;
  // a soft port (a face the importer chose, the point the router's to slide) stays soft: dropped
  // here, a saved diagram re-opened, rendered by the CLI or loaded by the MCP routed every
  // imported connector with hard ports — two connectors on one track that the app never drew
  if (out.port && raw.soft === true) out.soft = true;
  if (isObj(raw.point)) out.point = { x: numOr(raw.point.x, 0), y: numOr(raw.point.y, 0) };
  return out;
}

function cleanTheme(raw: unknown, warn: (s: string) => void): Theme {
  // A file with no theme was drawn on the reference theme; it keeps that look.
  if (!isObj(raw)) { warn('missing theme → default'); return THEME; }
  const node = isObj(raw.node) ? raw.node as Theme['node'] : {};
  const edge = isObj(raw.edge) ? raw.edge as Theme['edge'] : {};
  // Missing keys are filled from the preset the file was drawn in, so a
  // Technical file never picks up a stray Classic default, and a Classic file
  // (every file saved before M15) is filled exactly as it always was.
  const technical = raw.preset === 'technical';
  const base = technical ? TECHNICAL_THEME : THEME;
  return {
    id: str(raw.id) ?? base.id,
    name: str(raw.name) ?? base.name,
    canvasBg: str(raw.canvasBg) ?? base.canvasBg,
    gridColor: str(raw.gridColor) ?? base.gridColor,
    node: { ...base.node, ...node },
    edge: { ...base.edge, ...edge },
    palette: Array.isArray(raw.palette) && raw.palette.length
      ? raw.palette.filter((p): p is string => typeof p === 'string')
      : base.palette,
    ...(technical ? { preset: 'technical' as const } : {}),
  };
}

// ───────────────────────────────────────────────── read
/** Parse + validate + migrate. Never throws. */
export function jsonToDoc(text: string): LoadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `not valid JSON: ${(err as Error).message}` };
  }
  return normalizeDoc(raw);
}

/** Same validation as `jsonToDoc`, for an already-parsed value. */
export function normalizeDoc(raw: unknown): LoadResult {
  if (!isObj(raw)) return { ok: false, error: 'document must be a JSON object' };
  if (!isObj(raw.nodes) && !Array.isArray(raw.nodes)) {
    return { ok: false, error: 'document has no `nodes` map' };
  }

  const warnings: string[] = [];
  const warn = (s: string) => { if (!warnings.includes(s)) warnings.push(s); };

  const version = numOr(raw.version, 0);
  if (version !== SCHEMA_VERSION) warn(`migrated from version ${version || 'unset'}`);

  // nodes ------------------------------------------------------------
  const nodes: Record<ID, DNode> = {};
  const rawNodes: [string, unknown][] = Array.isArray(raw.nodes)
    ? raw.nodes.map((n, i) => [isObj(n) && str(n.id) ? str(n.id)! : `n${i}`, n])
    : Object.entries(raw.nodes as Record<string, unknown>);

  for (const [id, rn] of rawNodes) {
    if (!isObj(rn)) { warn(`node ${id} is not an object — dropped`); continue; }
    const kind = migrateKind(rn.kind, warn);
    const def = SHAPES[kind];
    const [dw, dh] = def?.size ?? [180, 84];
    const n: DNode = {
      id: str(rn.id) ?? id,
      kind,
      x: numOr(rn.x, 0),
      y: numOr(rn.y, 0),
      w: Math.max(1, numOr(rn.w, dw)),
      h: Math.max(1, numOr(rn.h, dh)),
    };
    if (!Number.isFinite(numOr(rn.x, NaN)) || !Number.isFinite(numOr(rn.y, NaN))) {
      warn(`node ${n.id} had non-finite geometry — clamped`);
    }
    if (typeof rn.rotation === 'number' && Number.isFinite(rn.rotation)) n.rotation = rn.rotation;
    if (str(rn.text) !== undefined) n.text = str(rn.text);
    if (str(rn.body) !== undefined) n.body = str(rn.body);
    if (rn.badge !== undefined && rn.badge !== null) n.badge = String(rn.badge);
    if (isObj(rn.badgeStyle)) {
      const bs: NonNullable<DNode['badgeStyle']> = {};
      // colours reach a style attribute on export: keep only real colours
      const color = safeBadgeColor(rn.badgeStyle.color, '');
      const textColor = safeBadgeColor(rn.badgeStyle.textColor, '');
      if (color) bs.color = color;
      if (textColor) bs.textColor = textColor;
      if (rn.badgeStyle.position === 'top-left' || rn.badgeStyle.position === 'top-right' ||
          rn.badgeStyle.position === 'bottom-left' || rn.badgeStyle.position === 'bottom-right') {
        bs.position = rn.badgeStyle.position;
      }
      if (rn.badgeStyle.shape === 'auto' || rn.badgeStyle.shape === 'circle' || rn.badgeStyle.shape === 'pill') {
        bs.shape = rn.badgeStyle.shape;
      }
      if (typeof rn.badgeStyle.scale === 'number' && Number.isFinite(rn.badgeStyle.scale)) {
        bs.scale = Math.max(0.7, Math.min(1.6, rn.badgeStyle.scale));
      }
      if (Object.keys(bs).length) n.badgeStyle = bs;
    }
    const image = normalizeNodeImage(rn.image);
    if (image) n.image = image;
    // a chart's data and its raw ECharts override are validated: JSON only, bounded
    if (rn.chart !== undefined) {
      const chart = normalizeChartSpec(rn.chart);
      if (chart) n.chart = chart;
      else warn(`node ${n.id} had an unusable \`chart\` — dropped`);
    }
    if (isObj(rn.flag) && str(rn.flag.text)) {
      n.flag = {
        text: str(rn.flag.text)!,
        ...(rn.flag.critical === undefined ? {} : { critical: rn.flag.critical === true }),
      };
    }
    if (str(rn.styleKey) !== undefined) n.styleKey = str(rn.styleKey);
    if (isObj(rn.style)) {
      n.style = rn.style as DNode['style'];
      // `borders` is the one style field that becomes path arithmetic, so it is
      // the one that gets validated: a hand-edited `{"left": {"width": "3px"}}`
      // would otherwise reach `borderSegments` and put NaN in a `d` attribute.
      // Everything else in `style` still passes through untouched, so documents
      // written before this property existed round-trip byte for byte — the key
      // is deleted rather than written as `undefined`, which would have added
      // nothing to JSON but would have changed the in-memory object.
      if ('borders' in rn.style) {
        // copied, never mutated in place: `n.style` is the caller's own object
        // and `normalizeDoc` is also handed live documents
        const st = { ...(rn.style as Record<string, unknown>) };
        const clean = cleanBorders(st.borders);
        if (clean) st.borders = clean;
        else {
          warn(`node ${n.id} had an unusable \`style.borders\` — dropped`);
          delete st.borders;
        }
        n.style = st as DNode['style'];
      }
    }
    if (str(rn.parent) !== undefined) n.parent = str(rn.parent);
    if (rn.locked === true) n.locked = true;
    if (rn.hidden === true) n.hidden = true;
    if (str(rn.layer) !== undefined) n.layer = str(rn.layer);
    if (typeof rn.z === 'number') n.z = rn.z;
    if (isObj(rn.meta)) n.meta = rn.meta;
    nodes[n.id] = n;
  }

  // A shape that is its own parent, or a ring of parents, has no place in the
  // hierarchy: every layout, the frame sizer and the compiler walk parents up
  // to the root and either loop or refuse the document (LAYOUT-ROBUST-1). The
  // link that closes the ring is dropped; the shapes stay.
  for (const n of Object.values(nodes)) {
    const seen = new Set<ID>();
    for (let p = n.parent; p !== undefined && nodes[p] && !seen.has(p); p = nodes[p].parent) {
      if (p === n.id) {
        warn(`node ${n.id} was inside itself — moved to the top level`);
        delete n.parent;
        break;
      }
      seen.add(p);
    }
  }

  // edges ------------------------------------------------------------
  const edges: Record<ID, DEdge> = {};
  const rawEdges: [string, unknown][] = Array.isArray(raw.edges)
    ? raw.edges.map((e, i) => [isObj(e) && str(e.id) ? str(e.id)! : `e${i}`, e])
    : isObj(raw.edges) ? Object.entries(raw.edges as Record<string, unknown>) : [];

  for (const [id, re] of rawEdges) {
    if (!isObj(re)) { warn(`edge ${id} is not an object — dropped`); continue; }
    const from = cleanEnd(re.from);
    const to = cleanEnd(re.to);
    if (from.node && !nodes[from.node]) { warn(`edge ${id} → missing node ${from.node}`); continue; }
    if (to.node && !nodes[to.node]) { warn(`edge ${id} → missing node ${to.node}`); continue; }
    const routing = str(re.routing) as EdgeRouting | undefined;
    const e: DEdge = {
      id: str(re.id) ?? id,
      from, to,
      routing: routing && ROUTINGS.has(routing) ? routing : 'orthogonal',
    };
    if (Array.isArray(re.waypoints)) {
      const wp = re.waypoints
        .filter(isObj)
        .map((p) => ({ x: numOr(p.x, 0), y: numOr(p.y, 0) }));
      if (wp.length) e.waypoints = wp;
    }
    if (str(re.label) !== undefined) e.label = str(re.label);
    if (typeof re.labelPos === 'number' && Number.isFinite(re.labelPos)) {
      e.labelPos = Math.max(0, Math.min(1, re.labelPos));
    }
    // the routing mode and the bus name are the edge's own settings: dropping
    // them here would silently reset a document every time it round-tripped
    if (str(re.bus) !== undefined) e.bus = str(re.bus);
    if (str(re.styleKey) !== undefined) e.styleKey = str(re.styleKey);
    if (isObj(re.style)) e.style = re.style as DEdge['style'];
    if (re.locked === true) e.locked = true;
    if (re.hidden === true) e.hidden = true;
    if (str(re.layer) !== undefined) e.layer = str(re.layer);
    if (typeof re.z === 'number') e.z = re.z;
    if (isObj(re.meta)) e.meta = re.meta;
    edges[e.id] = e;
  }

  // order / layers ----------------------------------------------------
  const known = new Set(Object.keys(nodes));
  let order: ID[] = Array.isArray(raw.order)
    ? raw.order.filter((id): id is string => typeof id === 'string' && known.has(id))
    : [];
  if (!order.length && known.size) { order = Object.keys(nodes); warn('rebuilt `order`'); }
  for (const id of known) if (!order.includes(id)) order.push(id);

  let layers: Layer[] = Array.isArray(raw.layers)
    ? raw.layers.filter(isObj).map((l, i) => ({
        id: str(l.id) ?? `layer${i}`,
        name: str(l.name) ?? `Layer ${i + 1}`,
        visible: l.visible !== false,
        locked: l.locked === true,
      }))
    : [];
  if (!layers.length) {
    layers = [{ id: 'base', name: 'Base', visible: true, locked: false }];
    warn('added default layer');
  }
  const layerIds = new Set(layers.map((l) => l.id));
  for (const n of Object.values(nodes)) if (n.layer && !layerIds.has(n.layer)) delete n.layer;
  for (const e of Object.values(edges)) if (e.layer && !layerIds.has(e.layer)) delete e.layer;

  // page --------------------------------------------------------------
  let width = numOr(raw.width, 0);
  let height = numOr(raw.height, 0);
  if (width <= 0 || height <= 0) {
    let mx = 0, my = 0;
    for (const n of Object.values(nodes)) { mx = Math.max(mx, n.x + n.w); my = Math.max(my, n.y + n.h); }
    width = width > 0 ? width : Math.max(400, mx + 34);
    height = height > 0 ? height : Math.max(300, my + 60);
    warn('derived page size from content');
  }

  const doc: Doc = {
    id: str(raw.id) ?? `doc_${Math.random().toString(36).slice(2, 9)}`,
    version: SCHEMA_VERSION,
    title: str(raw.title) ?? 'Untitled diagram',
    width, height,
    nodes, edges, order, layers,
    theme: cleanTheme(raw.theme, warn),
    exportOptions: cleanExportOptions(raw.exportOptions),
  };
  if (raw.exportOptions !== undefined && !isObj(raw.exportOptions)) {
    warn('exportOptions was not an object → defaults');
  }
  if (str(raw.kicker) !== undefined) doc.kicker = str(raw.kicker);
  if (str(raw.note) !== undefined) doc.note = str(raw.note);
  if (str(raw.speakerNotes)) doc.speakerNotes = str(raw.speakerNotes);
  const present = cleanPresent(raw.present);
  if (present) doc.present = present;
  if (str(raw.badge) !== undefined) doc.badge = str(raw.badge);
  if (raw.banner !== undefined) doc.banner = raw.banner === true;
  if (raw.canvasBackground === 'plain' || raw.canvasBackground === 'dots' || raw.canvasBackground === 'lines') {
    doc.canvasBackground = raw.canvasBackground;
  }
  if (typeof raw.edgesOnTop === 'boolean') doc.edgesOnTop = raw.edgesOnTop;
  if (raw.flow === 'comet' || raw.flow === 'dash' || raw.flow === 'pulse' || raw.flow === 'packets') {
    doc.flow = raw.flow;
  }
  if (raw.flowPalette === 'spectrum' || raw.flowPalette === 'edge') doc.flowPalette = raw.flowPalette;
  if (raw.flowMode === 'sequential' || raw.flowMode === 'simultaneous') {
    doc.flowMode = raw.flowMode;
  }
  if (isObj(raw.titleBar) && typeof raw.titleBar.from === 'string' && typeof raw.titleBar.to === 'string') {
    doc.titleBar = raw.titleBar as unknown as Doc['titleBar'];
  }
  if (isObj(raw.autoPage) && typeof raw.autoPage.on === 'boolean') {
    doc.autoPage = {
      on: raw.autoPage.on,
      baseW: numOr(raw.autoPage.baseW, width),
      baseH: numOr(raw.autoPage.baseH, height),
    };
  }
  if (isObj(raw.meta)) doc.meta = raw.meta;
  // notes and badges (NOTES-BADGES-2): kept, cleaned, and a shape-data note
  // (`Note` / `Note #`, the earlier model) moved into them
  const notes = cleanNotes(raw.notes);
  if (notes) doc.notes = notes;
  else if (raw.notes !== undefined && !(Array.isArray(raw.notes) && !raw.notes.length)) warn('notes were unreadable — dropped');
  const panel = cleanNotesPanel(raw.notesPanel);
  if (panel) doc.notesPanel = panel;
  const moved = migrateLegacyNotes(doc);
  if (moved) warn(`moved ${moved} shape-data note${moved === 1 ? '' : 's'} into notes`);
  if (doc.notes) {
    const gone = doc.notes.filter((x) => x.anchor.type !== 'page' && !(x.anchor.type === 'edge' ? edges[x.anchor.id!] : nodes[x.anchor.id!]));
    if (gone.length) warn(`${gone.length} note${gone.length === 1 ? '' : 's'} anchored to a missing shape or connector`);
  }

  // key order that matches the on-disk figures, so round-trips are byte stable
  const out = reorder(doc, raw);
  // colours/fonts/chart options from a file or a share link never break out of markup
  if (scrubDocInPlace(out)) warn('removed characters that are not allowed in colours, fonts or chart options');
  return { ok: true, doc: out, warnings };
}

/** `Doc.present`, kept only where it is well formed. */
export function cleanPresent(v: unknown): Doc['present'] | undefined {
  if (!isObj(v)) return undefined;
  const out: NonNullable<Doc['present']> = {};
  if (v.transition === 'none' || v.transition === 'fade' || v.transition === 'push' || v.transition === 'morph') out.transition = v.transition;
  if (typeof v.advance === 'number' && Number.isFinite(v.advance) && v.advance > 0) out.advance = Math.min(3600, Math.round(v.advance * 10) / 10);
  if (v.flow === 'click' || v.flow === 'auto') out.flow = v.flow;
  if (isObj(v.build)) {
    const b = v.build;
    const effect = b.effect === 'appear' || b.effect === 'fade' || b.effect === 'fly' || b.effect === 'zoom' ? b.effect : 'fade';
    out.build = { effect, ...(b.by === 'all' || b.by === 'item' ? { by: b.by } : {}) };
  }
  if (isObj(v.tour)) {
    const t = v.tour;
    const tour: NonNullable<NonNullable<Doc['present']>['tour']> = {};
    if (Array.isArray(t.stops)) {
      tour.stops = t.stops.filter(isObj).slice(0, 40).map((s) => ({
        focus: Array.isArray(s.focus) ? s.focus.filter((x): x is string => typeof x === 'string').slice(0, 60) : [],
        ...(typeof s.title === 'string' && s.title.trim() ? { title: s.title.slice(0, 120) } : {}),
        ...(typeof s.caption === 'string' && s.caption.trim() ? { caption: s.caption.slice(0, 400) } : {}),
        ...(typeof s.ms === 'number' && s.ms > 0 ? { ms: Math.min(60000, Math.round(s.ms)) } : {}),
      }));
    }
    if (typeof t.ms === 'number' && t.ms > 0) tour.ms = Math.min(60000, Math.round(t.ms));
    if (typeof t.autoplay === 'boolean') tour.autoplay = t.autoplay;
    out.tour = tour;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Re-emit the doc with the same top-level key order as the input. */
function reorder(doc: Doc, raw: Record<string, unknown>): Doc {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(raw)) if (k in doc) out[k] = (doc as unknown as Record<string, unknown>)[k];
  for (const k of Object.keys(doc)) if (!(k in out)) out[k] = (doc as unknown as Record<string, unknown>)[k];
  return out as unknown as Doc;
}

// ───────────────────────────────────────────────── browser helpers
/** Trigger a download of `data` (string or Blob) as `filename`. */
export function download(filename: string, data: string | Blob, mime = 'application/octet-stream'): void {
  if (typeof document === 'undefined') throw new Error('download() needs a browser');
  const blob = typeof data === 'string' ? new Blob([data], { type: mime }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Open the OS file picker and resolve with the file's text. Rejects on cancel. */
export function pickFile(accept = '.json,application/json'): Promise<string> {
  if (typeof document === 'undefined') return Promise.reject(new Error('pickFile() needs a browser'));
  return new Promise<string>((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    const done = (fn: () => void) => { input.remove(); fn(); };
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) { done(() => reject(new Error('no file chosen'))); return; }
      file.text().then(
        (t) => done(() => resolve(t)),
        (e: unknown) => done(() => reject(e instanceof Error ? e : new Error(String(e)))),
      );
    };
    input.oncancel = () => done(() => reject(new Error('cancelled')));
    document.body.appendChild(input);
    input.click();
  });
}

/** Convenience: read a file the user picked and parse it as a Doc. */
export async function openDoc(accept = '.json,application/json'): Promise<LoadResult> {
  try {
    return jsonToDoc(await pickFile(accept));
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
