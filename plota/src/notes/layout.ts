/**
 * Notes and badges — where everything goes (NOTES-BADGES-2).
 *
 * `layoutNotes` places, for one document:
 *   - a numbered **marker** per note on its anchor: a shape's top-right corner
 *     (several notes on one shape step left along its top edge), inside a
 *     frame's top-right corner, on a connector at the first point along it
 *     clear of shapes, labels and other markers;
 *   - the note's **badge** (short chip) beside its marker;
 *   - the **side-notes panel**: beside the drawing, or under it when the
 *     drawing is wide, always outside everything drawn — the room is reserved
 *     around the drawing (the export grows its page to hold it), so a note
 *     never lands on a shape or a label;
 *   - **leader lines** from a marker to its entry, routed round the shapes by
 *     the connector router, and drawn only where they stay clear (`leaders:
 *     'auto'`): through no shape, label, connector or other leader.
 *
 * Pure and deterministic: the caller hands in the connectors' drawn routes
 * and label chips, so the canvas and every export place notes identically.
 */
import type { DNode, Doc, NoteKind, Rect, Vec } from '../engine/types.ts';
import { THEME } from '../engine/theme.ts';
import { routeOrthogonal, pathIsClear } from '../engine/router.ts';
import { crossingsBetween } from '../routing/crossings.ts';
import { captionBand } from '../style/labelGeometry.ts';
import { iconTileIconBox } from '../style/iconTileGeometry.ts';
import { textWidth } from '../style/interMetrics.ts';
import { parseRich, wrapRuns, type RichRun } from '../style/richText.ts';
import { NOTE_KIND_TAG, anchorName, anchorTarget, effectiveNotes, markedNotes, numberNotes, type DNote } from './model.ts';

// ───────────────────────────────────────────── metrics
export const MARKER_R = 9;
export const MARKER_STEP = 21;
export const PANEL_W = 312;
export const PANEL_PAD = 14;
export const PANEL_GAP = 48;
export const COL_GAP = 24;
const HEAD_H = 26;
const ENTRY_GAP = 12;
const TEXT_X = 28;
export const TITLE_FS = 12, TITLE_LH = 16, TITLE_W = 600;
export const TAG_FS = 9.5, TAG_LH = 15, TAG_W = 600, TAG_LS = 0.6;
export const BODY_FS = 11, BODY_LH = 15, BODY_W = 400;
export const BADGE_FS = 9.5, BADGE_H = 16, BADGE_W = 600;
const BULLET_INDENT = 12;

export interface MarkerGeom {
  noteId: string; n: number; kind: NoteKind;
  cx: number; cy: number; r: number;
  /** the anchor (node / frame / connector id), absent for a page note */
  anchorId?: string;
  /** the first marker on a shape (where a leader may leave) */
  lead: boolean;
  /** direction a leader leaves the marker in */
  out: Vec;
}
export interface BadgeGeom { noteId: string; kind: NoteKind; text: string; x: number; y: number; w: number; h: number; anchorId?: string }
export interface BodyLine { runs: RichRun[]; x: number; y: number; bullet?: string; bulletX?: number }
export interface EntryGeom {
  noteId: string; n: number; kind: NoteKind; note: DNote;
  x: number; y: number; w: number; h: number;
  marker: { cx: number; cy: number; r: number };
  titleLines: RichRun[][]; titleX: number; titleY: number;
  tagY: number; tagX: number; tag: string;
  /** badge pill on the tag line */
  badge?: { x: number; y: number; w: number; h: number; text: string };
  /** the anchor's name, already cut to fit, after the tag */
  about?: { text: string; x: number };
  body: BodyLine[];
  orphan: boolean;
}
export interface LeaderGeom { noteId: string; kind: NoteKind; pts: Vec[] }
export interface NotesLayout {
  markers: MarkerGeom[];
  badges: BadgeGeom[];
  /** kind tags on note shapes that draw their own note (`display: 'shape'`), straddling the top edge */
  tags: BadgeGeom[];
  entries: EntryGeom[];
  panel: Rect | null;
  side: 'right' | 'left' | 'top' | 'bottom' | 'custom';
  header: { x: number; y: number } | null;
  leaders: LeaderGeom[];
  /** notes whose anchor is gone (drawn in the panel only) */
  orphans: string[];
  /** everything the notes paint, for the page box and the review */
  extent: Rect | null;
  /** the drawing the panel was placed against */
  content: Rect | null;
}

export interface NotesContext {
  /** a connector's drawn route */
  route?: (edgeId: string) => Vec[] | undefined;
  /** a connector's label chip */
  chip?: (edgeId: string) => Rect | undefined;
}

const EMPTY: NotesLayout = { markers: [], badges: [], tags: [], entries: [], panel: null, side: 'right', header: null, leaders: [], orphans: [], extent: null, content: null };

// ───────────────────────────────────────────── helpers
function polyDist(p: Vec, pts: Vec[]): number {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
    let t = L ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    d = Math.min(d, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return d;
}
const hits = (a: Rect, b: Rect, pad = 0): boolean =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const circleBox = (cx: number, cy: number, r: number): Rect => ({ x: cx - r, y: cy - r, w: 2 * r, h: 2 * r });
const union = (a: Rect | null, b: Rect): Rect => {
  if (!a) return { ...b };
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
const FRAMES = new Set(['group', 'lane', 'plane', 'fragment', 'pool', 'container', 'bpmnPool', 'bpmnLane']);
const PASS = new Set(['lifeline', 'activation']);

function styleOf(doc: Doc, n: DNode) {
  const key = n.styleKey ?? n.kind;
  const theme = doc.theme ?? THEME;
  return { ...(THEME.node[n.kind] ?? {}), ...(THEME.node[key] ?? {}), ...(theme.node?.[n.kind] ?? {}), ...(theme.node?.[key] ?? {}), ...(n.style ?? {}) };
}

/**
 * The box a shape's marker sits on: the drawn glyph for a service tile or an
 * icon (whose box is wider than the picture, so a corner marker floated ~40 px
 * off it), the shape's box otherwise.
 */
export function markBox(doc: Doc, n: DNode): Rect {
  const r = { x: n.x, y: n.y, w: n.w, h: n.h };
  if (n.kind === 'cloudTile') return iconTileIconBox(r);
  const graphic = n.kind === 'icon' || n.kind === 'image' || (!!n.image?.src && styleOf(doc, n).iconOnly === true);
  if (graphic) {
    const side = Math.max(8, Math.min(r.w, r.h) - 8);
    return { x: r.x + (r.w - side) / 2, y: r.y + (r.h - side) / 2, w: side, h: side };
  }
  return r;
}

/** Shapes and connectors the export draws (not hidden, not on a hidden layer). */
function shownNodes(doc: Doc): DNode[] {
  const hiddenLayers = new Set((doc.layers ?? []).filter((l) => !l.visible).map((l) => l.id));
  return Object.values(doc.nodes ?? {}).filter((n) => !n.hidden && !(n.layer && hiddenLayers.has(n.layer)));
}

function lengthOf(pts: Vec[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return L;
}
/** The point `t` of the way along a polyline, with the direction of its segment. */
function along(pts: Vec[], t: number): { p: Vec; d: Vec } {
  const L = lengthOf(pts);
  let want = L * t;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const s = Math.hypot(b.x - a.x, b.y - a.y);
    if (s <= 0) continue;
    if (want <= s || i === pts.length - 1) {
      const k = Math.min(1, want / s);
      return { p: { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }, d: { x: (b.x - a.x) / s, y: (b.y - a.y) / s } };
    }
    want -= s;
  }
  return { p: pts[0] ?? { x: 0, y: 0 }, d: { x: 1, y: 0 } };
}

const clipTo = (text: string, maxW: number, fs: number, w: number): string => {
  if (textWidth(text, fs, w) <= maxW) return text;
  let s = text;
  while (s.length > 1 && textWidth(s + '…', fs, w) > maxW) s = s.slice(0, -1);
  return s.trimEnd() + '…';
};

/** Body text as laid-out lines: paragraphs wrap, `- ` / `1. ` lines are hanging list items. */
export function bodyLines(body: string | undefined, width: number): { runs: RichRun[]; indent: number; bullet?: string; gapBefore: number }[] {
  if (!body) return [];
  const out: { runs: RichRun[]; indent: number; bullet?: string; gapBefore: number }[] = [];
  let gap = 0;
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { gap = out.length ? 5 : 0; continue; }
    const li = /^\s*([-*•])\s+(.*)$/.exec(line);
    const ol = /^\s*(\d{1,3})[.)]\s+(.*)$/.exec(line);
    const text = li ? li[2] : ol ? ol[2] : line.trim();
    const bullet = li ? '•' : ol ? `${ol[1]}.` : undefined;
    const indent = bullet ? (ol ? Math.max(BULLET_INDENT, textWidth(bullet, BODY_FS, BODY_W) + 5) : BULLET_INDENT) : 0;
    const wrapped = wrapRuns(parseRich(text), width - indent, BODY_FS, BODY_W);
    wrapped.forEach((runs, i) => {
      out.push({ runs, indent, bullet: i === 0 ? bullet : undefined, gapBefore: i === 0 ? gap : 0 });
    });
    gap = 0;
  }
  return out;
}

// ───────────────────────────────────────────── layout
/**
 * A note shape that is itself a note of a kind other than plain info (a
 * Mermaid `Note right of A: Security: …`) wears its kind: a tag straddling its
 * top edge, left, in the kind's colour — so the drawing says what the note is.
 */
function shapeTags(doc: Doc): BadgeGeom[] {
  const out: BadgeGeom[] = [];
  const seen = new Set<string>();
  for (const note of effectiveNotes(doc)) {
    if (note.display !== 'shape' || note.kind === 'info') continue;
    const t = anchorTarget(doc, note);
    if (t.type !== 'node' && t.type !== 'group') continue;
    if (t.node.hidden || seen.has(t.node.id)) continue;
    seen.add(t.node.id);
    const text = NOTE_KIND_TAG[note.kind].toUpperCase();
    const w = Math.ceil(textWidth(text, TAG_FS, TAG_W, TAG_LS) + 12 + 13);
    out.push({ noteId: note.id, kind: note.kind, text, x: t.node.x + 10, y: t.node.y - 8, w, h: BADGE_H, anchorId: t.node.id });
  }
  return out;
}

export function layoutNotes(doc: Doc, ctx: NotesContext = {}): NotesLayout {
  const tags = shapeTags(doc);
  const all = markedNotes(doc);
  if (!all.length) {
    let ex: Rect | null = null;
    for (const t of tags) ex = union(ex, t);
    return { ...EMPTY, tags, extent: ex };
  }
  const numbered = numberNotes(all);
  const shown = shownNodes(doc);
  const shownIds = new Set(shown.map((n) => n.id));
  const solids = shown.filter((n) => !FRAMES.has(n.kind) && !PASS.has(n.kind));
  const hiddenLayers = new Set((doc.layers ?? []).filter((l) => !l.visible).map((l) => l.id));
  const shownEdge = (id: string): boolean => {
    const e = doc.edges?.[id];
    return !!e && !e.hidden && !(e.layer && hiddenLayers.has(e.layer));
  };

  // what is drawn: every shape, its outside caption, every route and label chip
  let content: Rect | null = null;
  const captions: Rect[] = [];
  for (const n of shown) {
    content = union(content, { x: n.x, y: n.y, w: n.w, h: n.h });
    try {
      const cap = captionBand(n, styleOf(doc, n));
      if (cap) { captions.push(cap); content = union(content, cap); }
    } catch { /* a shape the label geometry cannot read — its box is enough */ }
  }
  const routes = new Map<string, Vec[]>();
  const chips: Rect[] = [];
  for (const e of Object.values(doc.edges ?? {})) {
    if (!shownEdge(e.id)) continue;
    const pts = ctx.route?.(e.id);
    if (pts && pts.length >= 2) { routes.set(e.id, pts); for (const p of pts) content = union(content, { x: p.x, y: p.y, w: 0, h: 0 }); }
    const c = ctx.chip?.(e.id);
    if (c) { chips.push(c); content = union(content, c); }
  }

  // ── markers
  const markers: MarkerGeom[] = [];
  const badges: BadgeGeom[] = [];
  const taken: Rect[] = [];
  const perAnchor = new Map<string, number>();
  const orphans: string[] = [];
  const blockersFor = (own?: string): Rect[] => [
    ...solids.filter((n) => n.id !== own).map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
    ...captions, ...chips, ...taken,
  ];
  for (const { note, n } of numbered) {
    const t = anchorTarget(doc, note);
    if (t.type === 'orphan') { orphans.push(note.id); continue; }
    if (t.type === 'page') continue;
    if (t.type === 'edge' && !shownEdge(t.edge.id)) { orphans.push(note.id); continue; }
    if ((t.type === 'node' || t.type === 'group') && !shownIds.has(t.node.id)) { orphans.push(note.id); continue; }
    const aid = t.type === 'edge' ? t.edge.id : t.node.id;
    const i = perAnchor.get(aid) ?? 0;
    perAnchor.set(aid, i + 1);
    let cx: number, cy: number, out: Vec = { x: 1, y: 0 };
    if (t.type === 'node' || t.type === 'group') {
      // the first clear slot: along the top edge from the right, then the top-left,
      // then the bottom edge — clear of other shapes, labels, captions, markers and lines
      const b = t.type === 'node' ? markBox(doc, t.node) : { x: t.node.x, y: t.node.y, w: t.node.w, h: t.node.h };
      const inset = t.type === 'group' ? 16 : 4, dy = t.type === 'group' ? 15 : 4;
      const slots: { cx: number; cy: number }[] = [];
      const along = Math.max(1, Math.floor((b.w - 2 * inset) / MARKER_STEP) + 1);
      const pushRow = (y: number, fromLeft: boolean): void => {
        for (let k = 0; k < along; k++) {
          slots.push({ cx: fromLeft ? b.x + inset + k * MARKER_STEP : b.x + b.w - inset - k * MARKER_STEP, cy: y });
        }
      };
      const corner = note.markerCorner ?? 'auto';
      if (corner === 'tl') { pushRow(b.y + dy, true); pushRow(b.y + b.h - dy, true); }
      else if (corner === 'br') { pushRow(b.y + b.h - dy, false); pushRow(b.y + dy, false); }
      else if (corner === 'bl') { pushRow(b.y + b.h - dy, true); pushRow(b.y + dy, true); }
      else { pushRow(b.y + dy, false); pushRow(b.y + b.h - dy, false); }
      const block = blockersFor(t.node.id);
      const lines = [...routes.values()];
      const clear = (c: { cx: number; cy: number }): boolean =>
        !block.some((r) => hits(circleBox(c.cx, c.cy, MARKER_R), r, 1)) &&
        !lines.some((r) => polyDist({ x: c.cx, y: c.cy }, r) < MARKER_R + 2);
      const free = (c: { cx: number; cy: number }): boolean => !taken.some((r) => hits(circleBox(c.cx, c.cy, MARKER_R), r, 1));
      const pick = slots.find((c) => clear(c)) ?? slots.find(free) ?? { cx: b.x + b.w - inset - i * MARKER_STEP, cy: b.y + dy };
      cx = pick.cx; cy = pick.cy;
    } else {
      const pts = routes.get(aid);
      if (!pts) { orphans.push(note.id); continue; }
      const ts = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.15, 0.85];
      const block = blockersFor();
      const others = [...routes.entries()].filter(([id]) => id !== aid).map(([, r]) => r);
      const clear = (c: { cx: number; cy: number }): boolean =>
        !block.some((r) => hits(circleBox(c.cx, c.cy, MARKER_R), r, 2)) &&
        !others.some((r) => polyDist({ x: c.cx, y: c.cy }, r) < MARKER_R + 3) &&
        polyDist({ x: c.cx, y: c.cy }, pts) >= MARKER_R + 3;
      let best: { cx: number; cy: number } | null = null;
      search: for (const off of [MARKER_R + 5, MARKER_R + 16]) {
        for (const tt of ts) {
          const { p, d } = along(pts, tt);
          // beside the line: above / below a horizontal run, right / left of a vertical one
          const horiz = Math.abs(d.x) >= Math.abs(d.y);
          for (const sgn of [1, -1]) {
            const c = horiz ? { cx: p.x, cy: p.y - sgn * off } : { cx: p.x + sgn * off, cy: p.y };
            if (clear(c)) { best = c; break search; }
          }
        }
      }
      if (!best) {
        // nothing clear along the line: beside its label, else at its middle
        const chip = ctx.chip?.(aid);
        const mid = along(pts, 0.5).p;
        best = chip ? { cx: chip.x + chip.w + MARKER_R + 3, cy: chip.y + chip.h / 2 } : { cx: mid.x + MARKER_R + 5, cy: mid.y - MARKER_R - 5 };
      }
      cx = best!.cx; cy = best!.cy;
      out = { x: 1, y: 0 };
    }
    const m: MarkerGeom = { noteId: note.id, n, kind: note.kind, cx, cy, r: MARKER_R, anchorId: aid, lead: t.type === 'edge' || i === 0, out };
    markers.push(m);
    taken.push(circleBox(cx, cy, MARKER_R));
  }
  // badges: beside their own marker — left of it, else right of it, else under or over it —
  // at the first spot clear of other markers and badges, shapes, labels and captions
  for (const { note } of numbered) {
    if (!note.badge) continue;
    const m = markers.find((x) => x.noteId === note.id);
    if (!m || !m.anchorId) continue;
    const w = Math.ceil(textWidth(note.badge, BADGE_FS, BADGE_W) + 12);
    const own = circleBox(m.cx, m.cy, m.r);
    const spots = [
      { x: m.cx - m.r - 3 - w, y: m.cy - BADGE_H / 2 },
      { x: m.cx + m.r + 3, y: m.cy - BADGE_H / 2 },
      { x: m.cx - w / 2, y: m.cy + m.r + 3 },
      { x: m.cx - w / 2, y: m.cy - m.r - 3 - BADGE_H },
    ];
    const block = [...blockersFor(m.anchorId).filter((r) => !(r.x === own.x && r.y === own.y && r.w === own.w)), ...badges.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h }))];
    const t = anchorTarget(doc, note);
    if (t.type === 'edge') spots.unshift(spots.splice(1, 1)[0]);
    const pick = spots.find((s) => !block.some((r) => hits({ x: s.x, y: s.y, w, h: BADGE_H }, r, 1))) ?? spots[0];
    badges.push({ noteId: note.id, kind: note.kind, text: note.badge, x: pick.x, y: pick.y, w, h: BADGE_H, anchorId: m.anchorId });
  }

  // ── the panel
  const hidden = doc.notesPanel?.hidden === true;
  let drawn: Rect | null = content;
  for (const m of markers) drawn = union(drawn, circleBox(m.cx, m.cy, m.r));
  for (const b of badges) drawn = union(drawn, b);
  const B = drawn ?? { x: 40, y: 40, w: 0, h: 0 };
  const want = doc.notesPanel?.side ?? 'auto';
  const hasCustom = want === 'custom' && typeof doc.notesPanel?.x === 'number' && typeof doc.notesPanel?.y === 'number';
  const side: NotesLayout['side'] = hasCustom ? 'custom'
    : want === 'right' || want === 'left' || want === 'top' || want === 'bottom' ? want
    : B.w > 1.6 * Math.max(B.h, 1) && B.w >= 2 * PANEL_W + COL_GAP ? 'bottom' : 'right';
  const align = doc.notesPanel?.align ?? 'start';
  const tw = PANEL_W - 2 * PANEL_PAD - TEXT_X;

  // measure each entry
  const measured = numbered.map(({ note, n }) => {
    const orphan = orphans.includes(note.id);
    const titleText = note.title ?? (anchorName(doc, note) || (note.body ? '' : 'Note'));
    const titleLines = titleText ? wrapRuns(parseRich(titleText), tw, TITLE_FS, TITLE_W) : [];
    const lines = bodyLines(note.body, tw);
    const bodyH = lines.reduce((s, l) => s + BODY_LH + l.gapBefore, 0);
    const h = Math.max(2 * MARKER_R, titleLines.length * TITLE_LH + TAG_LH + bodyH + 2);
    return { note, n, orphan, titleText, titleLines, lines, h };
  });

  const entries: EntryGeom[] = [];
  let panel: Rect | null = null;
  let header: { x: number; y: number } | null = null;
  if (!hidden) {
    const horiz = side === 'top' || side === 'bottom';
    const cols = !horiz ? 1
      : Math.max(1, Math.min(measured.length, Math.floor((B.w + COL_GAP) / (PANEL_W + COL_GAP))));
    // fill columns in number order, each about the same height
    const total = measured.reduce((s, m) => s + m.h + ENTRY_GAP, 0);
    const target = total / cols;
    const colOf: number[] = [];
    let col = 0, acc = 0;
    measured.forEach((m, i) => {
      const left = measured.length - i;
      if (col < cols - 1 && acc > 0 && (acc + (m.h + ENTRY_GAP) / 2 > target || left < cols - col)) { col++; acc = 0; }
      colOf.push(col);
      acc += m.h + ENTRY_GAP;
    });
    const usedCols = Math.max(...colOf) + 1;
    const ysRel = new Array(usedCols).fill(PANEL_PAD + HEAD_H);
    const placedRel = measured.map((m, i) => {
      const c = colOf[i];
      const rx = PANEL_PAD + c * (PANEL_W + COL_GAP);
      const ry = ysRel[c];
      ysRel[c] += m.h + ENTRY_GAP;
      return { m, rx, ry };
    });
    const panelW = usedCols * PANEL_W + (usedCols - 1) * COL_GAP;
    const panelH = Math.max(HEAD_H + 2 * PANEL_PAD, Math.max(...ysRel) - ENTRY_GAP + PANEL_PAD);
    const alignY = align === 'center' ? B.y + (B.h - panelH) / 2 : align === 'end' ? B.y + B.h - panelH : B.y;
    const alignX = align === 'center' ? B.x + (B.w - panelW) / 2 : align === 'end' ? B.x + B.w - panelW : B.x;
    const px = side === 'custom' ? Math.round(doc.notesPanel!.x!)
      : side === 'right' ? B.x + B.w + PANEL_GAP
      : side === 'left' ? B.x - PANEL_GAP - panelW
      : alignX;
    const py = side === 'custom' ? Math.round(doc.notesPanel!.y!)
      : side === 'bottom' ? B.y + B.h + PANEL_GAP
      : side === 'top' ? B.y - PANEL_GAP - panelH
      : alignY;
    for (const { m, rx, ry } of placedRel) {
      const x = px + rx;
      const y = py + ry;
      const titleY = y + 12.5;
      const tagY = y + m.titleLines.length * TITLE_LH + 11;
      const tag = NOTE_KIND_TAG[m.note.kind].toUpperCase();
      const tagX = x + TEXT_X + 14;
      let cursor = tagX + textWidth(tag, TAG_FS, TAG_W, TAG_LS) + 6;
      let badge: EntryGeom['badge'];
      if (m.note.badge) {
        const bw = Math.ceil(textWidth(m.note.badge, BADGE_FS, BADGE_W) + 12);
        badge = { x: cursor, y: tagY - 11, w: bw, h: BADGE_H - 1, text: m.note.badge };
        cursor += bw + 6;
      }
      let about: EntryGeom['about'];
      const own = m.orphan ? 'anchor missing' : m.note.title ? anchorName(doc, m.note) : '';
      const name = own && own !== m.note.title ? own : '';
      if (name) {
        const room = x + TEXT_X + tw - cursor - 8;
        if (room > 30) about = { text: clipTo(`· ${name}`, room, TAG_FS, 500), x: cursor };
      }
      let by = tagY + TAG_LH - 1;
      const body: BodyLine[] = m.lines.map((l) => {
        by += l.gapBefore;
        const line: BodyLine = { runs: l.runs, x: x + TEXT_X + l.indent, y: by };
        if (l.bullet) { line.bullet = l.bullet; line.bulletX = x + TEXT_X; }
        by += BODY_LH;
        return line;
      });
      entries.push({
        noteId: m.note.id, n: m.n, kind: m.note.kind, note: m.note,
        x, y, w: PANEL_W - 2 * PANEL_PAD, h: m.h,
        marker: { cx: x + 10, cy: y + 8, r: MARKER_R },
        titleLines: m.titleLines, titleX: x + TEXT_X, titleY,
        tagY, tagX, tag, badge, about, body, orphan: m.orphan,
      });
    }
    panel = { x: px, y: py, w: panelW, h: panelH };
    header = { x: px + PANEL_PAD, y: py + PANEL_PAD + 9 };
  }

  // ── leaders
  // A leader leaves its marker sideways, runs to a lane of its own in the gutter
  // before the panel, and turns into its entry at the entry's own height: it
  // never runs inside the panel. Routed round the shapes when the straight run
  // is blocked; drawn only when the result touches no shape, caption, label or
  // marker (and, for `auto`, crosses no connector and no other leader).
  const leaders: LeaderGeom[] = [];
  const mode = doc.notesPanel?.leaders ?? 'auto';
  if (panel && mode !== 'none' && (side === 'right' || side === 'left' || side === 'custom')) {
    const routeList = [...routes.values()];
    const entryOf = new Map(entries.map((e) => [e.noteId, e]));
    const lead = markers.filter((m) => m.lead && entryOf.has(m.noteId)).sort((a, b) => entryOf.get(a.noteId)!.n - entryOf.get(b.noteId)!.n);
    const obstacleNodes = solids.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h, id: n.id }));
    let lane = 0;
    for (const m of lead) {
      const en = entryOf.get(m.noteId)!;
      const toRight = side === 'right' || (side === 'custom' && panel.x >= m.cx);
      const toLeft = side === 'left' || (side === 'custom' && panel.x + panel.w <= m.cx);
      if (!toRight && !toLeft) continue;
      const gx = toRight ? panel.x - 12 - lane * 6 : panel.x + panel.w + 12 + lane * 6;
      if (toRight && gx < m.cx + m.r + 12) continue;
      if (toLeft && gx > m.cx - m.r - 12) continue;
      const from = toRight ? { x: m.cx + m.r, y: m.cy } : { x: m.cx - m.r, y: m.cy };
      const entryY = en.marker.cy;
      const to = toRight ? { x: en.marker.cx - en.marker.r, y: entryY } : { x: panel.x + panel.w, y: entryY };
      let head: Vec[] = [from, { x: gx, y: from.y }];
      const own = m.anchorId;
      const ownNode = own ? doc.nodes[own] : undefined;
      const hard: Rect[] = [
        ...solids.filter((n) => n.id !== own).map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
        ...captions, ...chips,
        ...markers.filter((x) => x !== m).map((x) => circleBox(x.cx, x.cy, x.r)),
        ...badges.filter((b) => b.noteId !== m.noteId).map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
      ];
      if (ownNode && !FRAMES.has(ownNode.kind)) hard.push({ x: ownNode.x, y: ownNode.y, w: ownNode.w, h: ownNode.h });
      if (!pathIsClear(head, hard, 1)) {
        if (mode === 'auto') continue;
        try {
          head = routeOrthogonal({
            from, fromDir: { x: toRight ? 1 : -1, y: 0 }, to: { x: gx, y: from.y }, toDir: { x: toRight ? -1 : 1, y: 0 },
            obstacles: obstacleNodes, clearance: 8, bendCost: 40, stub: 10,
          }).points;
        } catch { continue; }
        if (!pathIsClear(head, hard, 1)) continue;
      }
      const pts: Vec[] = [...head];
      if (Math.abs(entryY - from.y) > 0.5 || pts.length > 2) pts.push({ x: gx, y: entryY });
      pts.push(to);
      const simple = pts.filter((p, i) => i === 0 || Math.abs(p.x - pts[i - 1].x) > 0.1 || Math.abs(p.y - pts[i - 1].y) > 0.1);
      if (!pathIsClear(simple.slice(0, -1), hard, 1)) continue;
      if (mode === 'auto') {
        if (routeList.some((r) => crossingsBetween(simple, r) > 0)) continue;
        if (leaders.some((l) => crossingsBetween(simple, l.pts) > 0)) continue;
      }
      leaders.push({ noteId: m.noteId, kind: m.kind, pts: simple });
      lane++;
    }
  }

  let extent: Rect | null = null;
  for (const t of tags) extent = union(extent, t);
  for (const m of markers) extent = union(extent, circleBox(m.cx, m.cy, m.r));
  for (const b of badges) extent = union(extent, b);
  if (panel) extent = union(extent, panel);
  return { markers, badges, tags, entries, panel, side, header, leaders, orphans, extent, content };
}

/** Rectangles the notes paint, by part — what the review checks for overlaps. */
export function noteBoxes(L: NotesLayout): { kind: 'marker' | 'badge' | 'entry' | 'panel'; rect: Rect; anchorId?: string; noteId?: string }[] {
  return [
    ...L.markers.map((m) => ({ kind: 'marker' as const, rect: circleBox(m.cx, m.cy, m.r), anchorId: m.anchorId, noteId: m.noteId })),
    ...[...L.badges, ...L.tags].map((b) => ({ kind: 'badge' as const, rect: { x: b.x, y: b.y, w: b.w, h: b.h }, anchorId: b.anchorId, noteId: b.noteId })),
    ...(L.panel ? [{ kind: 'panel' as const, rect: L.panel }] : []),
  ];
}
