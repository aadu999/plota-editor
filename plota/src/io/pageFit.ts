/**
 * What the page is, versus what is on it.
 *
 * The exported box is the document's declared `width × height`. Nothing keeps
 * that in step with the shapes, so it drifts two ways, and both were reported
 * as bugs:
 *
 * - **Blank area.** A page taller than its content exports the empty
 *   remainder. Measured on the OAuth sequence template with one stray shape
 *   removed: a 1095×1058 page whose content ends at y=978 — 8% dead space,
 *   and far worse on a page left over from a bigger diagram.
 * - **Silent clipping.** A shape *past* the declared page is on the canvas and
 *   simply absent from the file. Measured: a node at y=1400 on a 1058-high
 *   page vanished from the SVG, with no warning anywhere.
 *
 * This module states the discrepancy as a number, so the export UI can say
 * which of the two is happening, and computes the page that would end it. It
 * is pure: no store, no DOM, so both are unit-testable.
 */
import type { Doc, Rect } from '../engine/types';

/** Nothing smaller than this is worth calling a page. */
export const MIN_PAGE = 200;
/** The breathing room "fit" leaves around the content. */
export const DEFAULT_MARGIN = 24;

/** The union of every visible shape's box. `null` when the page is empty. */
export function contentBounds(doc: Doc): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of Object.keys(doc.nodes)) {
    const n = doc.nodes[id];
    if (n.hidden) continue;
    if (![n.x, n.y, n.w, n.h].every((v) => Number.isFinite(v))) continue;
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
  }
  if (!Number.isFinite(x0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export interface PageDiagnosis {
  /** the page as declared */
  page: { w: number; h: number };
  /** how many shapes have any part outside it — these are dropped on export */
  clipped: number;
  /** the fraction of the page a fit would remove: 0.31 = 31% dead space */
  blank: number;
  /** true when a fit would change the page at all */
  fits: boolean;
  /** what `pageFitPatch` would produce, or null when it cannot help */
  suggestion: { w: number; h: number } | null;
  /** why it cannot help, when it cannot */
  blocked?: 'empty' | 'negative';
}

/**
 * Compare the page with its contents.
 *
 * `blank` is defined as exactly what a fit would remove — the area outside the
 * content measured from the origin — so the number the UI shows and the change
 * the button makes are the same thing. It deliberately ignores space above and
 * to the left of the content: that is a margin the author chose (it is where
 * the banner sits on every A9 figure), and reclaiming it would mean moving
 * every shape, which is not what "the export has a blank area" asks for.
 */
export function diagnosePage(doc: Doc, margin = DEFAULT_MARGIN): PageDiagnosis {
  const w = Math.max(1, doc.width || 1200);
  const h = Math.max(1, doc.height || 800);
  const page = { w, h };
  const b = contentBounds(doc);
  if (!b) return { page, clipped: 0, blank: 0, fits: false, suggestion: null, blocked: 'empty' };

  let clipped = 0;
  for (const id of Object.keys(doc.nodes)) {
    const n = doc.nodes[id];
    if (n.hidden) continue;
    if (n.x < 0 || n.y < 0 || n.x + n.w > w || n.y + n.h > h) clipped += 1;
  }

  const usedW = Math.min(w, Math.max(0, b.x + b.w));
  const usedH = Math.min(h, Math.max(0, b.y + b.h));
  const blank = Math.max(0, 1 - (usedW * usedH) / (w * h));

  // content above or left of the origin cannot be fixed by resizing the page:
  // it would have to move, and moving somebody's diagram is their decision
  if (b.x < 0 || b.y < 0) {
    return { page, clipped, blank, fits: false, suggestion: null, blocked: 'negative' };
  }

  const suggestion = {
    w: Math.max(MIN_PAGE, Math.round(b.x + b.w + margin)),
    h: Math.max(MIN_PAGE, Math.round(b.y + b.h + margin)),
  };
  return {
    page, clipped, blank,
    fits: suggestion.w !== w || suggestion.h !== h,
    suggestion,
  };
}

/** The one-sentence version, for a dialog. Empty string when all is well. */
export function pageNotice(d: PageDiagnosis): string {
  if (d.blocked === 'negative') {
    return `${d.clipped} shape${d.clipped === 1 ? '' : 's'} sit above or left of the page and will be cut off. `
      + 'Move them onto the page — resizing it cannot reach them.';
  }
  if (d.clipped > 0) {
    return `${d.clipped} shape${d.clipped === 1 ? ' extends' : 's extend'} past the `
      + `${d.page.w}×${d.page.h} page and will be cut off in the export.`;
  }
  if (d.blank >= 0.12) {
    return `About ${Math.round(d.blank * 100)}% of the page is empty, and the export includes it.`;
  }
  return '';
}

// ═══════════════════════════════════════════════ automatic page sizing
/**
 * THE RULE, in full, for `Doc.autoPage`:
 *
 * 1. **Opt-in, and only new documents opt in.** `emptyDoc` switches it on;
 *    every other way a document arrives — the figure library, a `.diagram`
 *    file, a draw.io/Lucid import — leaves the field absent, which is off. The
 *    31 bundled A9 figures declare exact page sizes whose banners span the
 *    full width, and nothing here may touch them.
 * 2. **Grow to fit.** Content past the right or bottom edge pushes the page
 *    out to `content + AUTO_MARGIN`, so a shape dragged off the sheet is
 *    exported instead of silently clipped.
 * 3. **Shrink back to `base`, never past it.** `base` is the size the user
 *    last chose by hand (initially the new document's 1400×900). When the
 *    content retreats, the page returns to exactly that — not to the content,
 *    because a page that hugged its drawing would twitch on every edit and
 *    would take away the empty space an author is deliberately working into.
 * 4. **A hand-set page re-bases.** Typing a size in the Inspector, or dragging
 *    the page handle, replaces `base`. The user's number is the new floor;
 *    auto-sizing only ever adds to it.
 * 5. **Content above or left of the origin is not resizable-away** (the same
 *    limit `diagnosePage` reports): the page cannot start at a negative
 *    coordinate, so those shapes are left to the manual notice.
 *
 * Convergence: the target is a pure function of (content, base) and never of
 * the current page, so applying it repeatedly is idempotent — with one
 * exception, which is (6):
 * 6. **Full-bleed chrome cannot demand a bigger page.** A banner or footer
 *    that spans the sheet is sized *from* the page; measuring it would make
 *    the page grow by a margin, which would widen the banner, for ever. Any
 *    node that reaches from the left edge past the right edge is ignored when
 *    measuring width (and likewise, top to bottom, for height) — the test is
 *    deliberately one-sided, because "spans it exactly" would ratchet: a strip
 *    left momentarily wider than a page that has just shrunk would ask for the
 *    page back, for ever. The cost is that an ordinary shape anchored at x ≤ 0
 *    and running past the right edge is indistinguishable from chrome and is
 *    treated as chrome; move it off the edge and it is measured normally.
 *    `tests/autoPage.test.mjs` runs that feedback loop and asserts it reaches
 *    a fixed point.
 * 7. **Growth follows the body of the drawing, not an outlier.** One shape a
 *    long way from everything else must not drag the whole sheet after it.
 *    Measured on a new 1400×900 document: a single empty shape left near the
 *    page's right edge grew the page to 1540, and each further one walked it
 *    out again — eight of them reached 2520 wide with 46% of the page empty,
 *    which is the "About 49% of the page is empty" the Inspector reported.
 *    So, per axis: sort the shapes by their far edge, cut the list wherever a
 *    band of empty page wider than `AUTO_OUTLIER_GAP` separates one from
 *    everything nearer in, and drop trailing clusters for as long as the
 *    dropped shapes stay a *strict minority*. The minority test is what keeps
 *    a genuinely wide drawing whole — a two-shape diagram spread across the
 *    sheet, or a diagram whose right-hand half is a second column, is never
 *    truncated, because half is not a minority. What is dropped is not
 *    silently lost: it is off the page, so `diagnosePage` counts it as clipped,
 *    `pageNotice` says so, and `view/navigator.ts` paints it as a warning.
 *    This too is a pure function of the node set, so (6)'s fixed point holds.
 */
export const AUTO_MARGIN = 40;
/**
 * How much empty page has to separate a shape from the drawing before growth
 * stops following it: three default shapes' worth, so ordinary rank-to-rank
 * spacing (a shape plus a gap, ~250) never reads as a gap in the drawing.
 */
export const AUTO_OUTLIER_GAP = 600;
/** Grown pages snap to this, so a 1 px drag jitter is not a page resize. */
export const AUTO_STEP = 20;

/** True when `n` is sized from the page rather than laid out on it. */
const fullBleedW = (n: { x: number; w: number }, pageW: number): boolean =>
  n.x <= 0.5 && n.x + n.w >= pageW - 0.5;
const fullBleedH = (n: { y: number; h: number }, pageH: number): boolean =>
  n.y <= 0.5 && n.y + n.h >= pageH - 0.5;

/** One shape's footprint on one axis: where it starts and where it ends. */
export interface Span { near: number; far: number }

/**
 * The far edge of the body of `spans`, per rule (7). Pure, order-independent.
 *
 * The minority test counts only what is measured on this axis, so full-bleed
 * chrome — already excluded by rule (6) — cannot pad the denominator and make
 * an outlier look like a bigger share of the drawing than it is.
 */
export function bodyExtent(spans: Span[]): number {
  const total = spans.length;
  if (!total) return 0;
  const sorted = [...spans].sort((a, b) => a.far - b.far);
  // clusters, as index ranges: a new one starts wherever the next shape begins
  // more than a gap past everything before it
  const ends: number[] = [];
  let reach = -Infinity;
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i].near - reach > AUTO_OUTLIER_GAP) ends.push(i);
    reach = Math.max(reach, sorted[i].far);
  }
  ends.push(sorted.length);

  let keep = ends.length;
  // drop whole trailing clusters while what is dropped stays a strict minority
  while (keep > 1 && (total - ends[keep - 2]) * 2 < total) keep--;
  let right = 0;
  for (let i = 0; i < ends[keep - 1]; i++) right = Math.max(right, sorted[i].far);
  return right;
}

/**
 * The furthest right and bottom edge auto-sizing takes notice of.
 *
 * Full-bleed chrome is excluded per rule (6) and hidden shapes for the same
 * reason `contentBounds` excludes them — they are not exported; what is left is
 * reduced to its body by rule (7).
 */
export function autoPageExtent(doc: Doc): { right: number; bottom: number } {
  const pageW = Math.max(1, doc.width || 1200);
  const pageH = Math.max(1, doc.height || 800);
  const across: Span[] = [], down: Span[] = [];
  for (const id of Object.keys(doc.nodes)) {
    const n = doc.nodes[id];
    if (n.hidden) continue;
    if (![n.x, n.y, n.w, n.h].every((v) => Number.isFinite(v))) continue;
    if (!fullBleedW(n, pageW)) across.push({ near: n.x, far: n.x + n.w });
    if (!fullBleedH(n, pageH)) down.push({ near: n.y, far: n.y + n.h });
  }
  return { right: bodyExtent(across), bottom: bodyExtent(down) };
}

/** One side of the rule: the floor, or the content plus a snapped margin. */
const side = (extent: number, base: number): number => {
  const floor = Math.max(MIN_PAGE, Math.round(base));
  if (extent <= floor) return floor;
  return Math.max(floor, Math.ceil((extent + AUTO_MARGIN) / AUTO_STEP) * AUTO_STEP);
};

/**
 * Room the page's note (footer) needs below the drawing: its rule and its
 * wrapped lines, as both renderers draw it (`exportSvg.noteBlock`, 11.5 px
 * type, 15 px leading, last baseline 37 px above the edge). Sized without it,
 * the note was drawn over the drawing's bottom row.
 */
export function noteRoom(doc: Pick<Doc, 'note' | 'width'> & { meta?: { legend?: unknown } }): number {
  const legendRoom = Array.isArray(doc.meta?.legend) && doc.meta.legend.length ? 64 : 0;
  if (!doc.note) return legendRoom;
  const perLine = Math.max(20, Math.floor(((doc.width || 800) - 68) / (11.5 * 0.56)));
  const lines = doc.note.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
  return 64 + (lines - 1) * 15 + legendRoom;
}

/**
 * The page grown, if it must, so the note sits below everything drawn. Called
 * when a note is written and after any fit. Returns whether the page changed.
 */
export function ensureNoteRoom(doc: Doc, extent?: (doc: Doc) => { x: number; y: number }): boolean {
  if (!doc.note) return false;
  const b = contentBounds(doc);
  if (!b) return false;
  const far = extent?.(doc) ?? { x: 0, y: 0 };
  const need = Math.ceil(Math.max(b.y + b.h, far.y) + AUTO_MARGIN + noteRoom(doc));
  if (doc.height >= need) return false;
  doc.height = need;
  if (doc.autoPage?.on) doc.autoPage = { ...doc.autoPage, baseH: Math.max(doc.autoPage.baseH ?? 0, need) };
  return true;
}

/**
 * The page grown, if it must, to hold everything drawn — connectors and their
 * labels included, which run past the outermost shape (a return routed up the
 * side channel, a chip on it) — with the usual margin and the note's room.
 * Grows only: the page around a drawing that is being added to never shrinks
 * under the author. Returns whether the page changed.
 */
export function growPageToExtent(doc: Doc, extent: (doc: Doc) => { x: number; y: number }): boolean {
  const far = extent(doc);
  const w = Math.ceil(far.x + AUTO_MARGIN);
  const h = Math.ceil(far.y + AUTO_MARGIN + noteRoom(doc));
  if (doc.width >= w && doc.height >= h) return false;
  doc.width = Math.max(doc.width, w);
  doc.height = Math.max(doc.height, h);
  if (doc.autoPage?.on) doc.autoPage = { ...doc.autoPage, baseW: doc.width, baseH: doc.height };
  return true;
}

/**
 * The page fitted to a drawing that has just replaced an empty canvas: the
 * same size `placeArrival` gives a paste onto an empty page — everything
 * drawn plus one margin, room for the note, never narrower than
 * `ARRIVAL_MIN_W` — shrinking as well as growing.
 */
export function fitPageToExtent(doc: Doc, extent: (doc: Doc) => { x: number; y: number }): void {
  const far = extent(doc);
  const w = Math.max(ARRIVAL_MIN_W, Math.ceil(far.x + AUTO_MARGIN));
  const h = Math.max(MIN_PAGE, Math.ceil(far.y + AUTO_MARGIN + noteRoom(doc)));
  doc.width = w;
  doc.height = h;
  if (doc.autoPage?.on) doc.autoPage = { ...doc.autoPage, baseW: w, baseH: h };
}

/**
 * What "zoom to fit" should frame: the shapes and everything routed from them
 * (to `extent`'s far corner), plus the page chrome that belongs to the
 * drawing — the banner across the top and the note along the bottom. The
 * shapes' box alone cut off a connector or label running past the outermost
 * shape, and the note entirely.
 */
export function drawingFrame(
  doc: Doc, bannerH: number, extent?: (doc: Doc) => { x: number; y: number },
): Rect | null {
  const b = contentBounds(doc);
  if (!b) return null;
  let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
  const far = extent?.(doc);
  if (far) { x1 = Math.max(x1, far.x); y1 = Math.max(y1, far.y); }
  if (doc.banner) { x0 = Math.min(x0, 0); y0 = Math.min(y0, 0); x1 = Math.max(x1, doc.width); y1 = Math.max(y1, bannerH); }
  if (doc.note) { x0 = Math.min(x0, 0); x1 = Math.max(x1, doc.width); y1 = Math.max(y1, doc.height); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * A document that arrives whole (a paste onto an empty canvas, an opened file,
 * a code build) with its drawing up under the banner: moved down below it.
 */
const BANNER_CLEAR = 16;
export function clearOfBanner(doc: Doc, bannerH: number): void {
  if (!doc.banner) return;
  const ids = Object.keys(doc.nodes).filter((id) => !doc.nodes[id].hidden && !generated(doc.nodes[id]));
  const b = nodesBounds(doc, ids);
  if (!b) return;
  // only a drawing that runs into the banner moves (a template's own top
  // margin is its own), and then to the usual margin below it
  if (b.y >= bannerH + BANNER_CLEAR) return;
  const dy = Math.ceil(bannerH + AUTO_MARGIN - b.y);
  shiftArrivals(doc, { nodes: ids, edges: Object.keys(doc.edges) }, 0, dy);
  doc.height = Math.max(doc.height, Math.ceil(b.y + b.h + dy + AUTO_MARGIN + noteRoom(doc)));
}

/** The page `doc` should have, given the size it returns to. Pure. */
export function autoPageTarget(doc: Doc, base: { w: number; h: number }): { w: number; h: number } {
  const { right, bottom } = autoPageExtent(doc);
  return { w: side(right, base.w), h: side(bottom + noteRoom(doc), base.h) };
}

// ═══════════════════════════════════════════ making room for arriving content
/**
 * The page that fits `rect` as well as the page it already has.
 *
 * THE RULE above governs *drift* — shapes wandering off the sheet during
 * editing — and is deliberately conservative: opt-in (1), and it refuses to
 * follow an outlier cluster (7). A paste is neither. The user has just handed
 * the document a block of content and can see where it landed; if the sheet
 * does not grow, every shape of it is clipped out of the export, silently,
 * which is the first failure this module was written to stop. Measured on the
 * report: a diagram pasted at the viewport centre while scrolled to x≈2882 on
 * a 1400-wide page left all of it off the sheet and the page unchanged — rule
 * (7) reading the paste as an outlier, correctly by its own terms.
 *
 * So arriving content gets its own rule: grow, once, to whatever it needs, and
 * never shrink. It is one shot per paste, so there is no feedback loop for
 * rules (6) and (7) to guard against, and because it only ever enlarges it
 * cannot take away space the author is working into.
 *
 * Content at a negative coordinate is not reachable by resizing (clause 5), so
 * this measures from the origin and leaves those to the clipping notice.
 *
 * Pure. `null` when the page already fits, so the caller can stay quiet.
 */
export function pageGrowthFor(
  page: { w: number; h: number },
  rect: Rect | null,
  margin = AUTO_MARGIN,
): { w: number; h: number } | null {
  if (!rect) return null;
  if (![rect.x, rect.y, rect.w, rect.h].every((v) => Number.isFinite(v))) return null;
  const w = Math.max(1, Math.round(page.w || 0));
  const h = Math.max(1, Math.round(page.h || 0));
  const need = (far: number, cur: number): number => {
    if (!(far > cur)) return cur;
    return Math.max(cur, MIN_PAGE, Math.ceil((far + margin) / AUTO_STEP) * AUTO_STEP);
  };
  const next = {
    w: need(rect.x + rect.w, w),
    h: need(rect.y + rect.h, h),
  };
  return next.w !== w || next.h !== h ? next : null;
}

/** The union box of a named set of nodes. `null` when none of them exist. */
export function nodesBounds(doc: Doc, ids: readonly string[]): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of ids) {
    const n = doc.nodes[id];
    if (!n) continue;
    if (![n.x, n.y, n.w, n.h].every((v) => Number.isFinite(v))) continue;
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
  }
  if (!Number.isFinite(x0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// ═══════════════════════════════════════════ where arriving content goes
/** Gap between an existing drawing and a diagram pasted below it. */
export const ARRIVAL_GAP = 80;
/** A page fitted to a pasted diagram is never narrower than this, so the banner's title still fits. */
export const ARRIVAL_MIN_W = 640;

const generated = (n: { meta?: unknown; hidden?: boolean }): boolean => {
  const m = n.meta as Record<string, unknown> | undefined;
  return !!n.hidden || (!!m && (m.legendRole !== undefined || m.brandingRole !== undefined));
};

/** Move the arrivals (and their free connector points) by `dx, dy`. */
function shiftArrivals(doc: Doc, added: { nodes: readonly string[]; edges: readonly string[] }, dx: number, dy: number): void {
  if (!dx && !dy) return;
  for (const id of added.nodes) {
    const n = doc.nodes[id];
    if (n) { n.x += dx; n.y += dy; }
  }
  const move = <T extends { x: number; y: number }>(q: T): T => ({ ...q, x: q.x + dx, y: q.y + dy });
  for (const id of added.edges) {
    const e = doc.edges[id];
    if (!e) continue;
    if (e.from.point) e.from = { ...e.from, point: move(e.from.point) };
    if (e.to.point) e.to = { ...e.to, point: move(e.to.point) };
    if (e.waypoints) e.waypoints = e.waypoints.map(move);
  }
}

/**
 * Seat a pasted or imported diagram, and size the page for it.
 *
 * Reported: "when a diagram is imported or pasted it should go onto the canvas
 * after the kicker, and the canvas should resize accordingly". It used to land
 * centred on wherever the view happened to be — over the banner, over what was
 * already there (nudged diagonally until clear), or off the sheet — and the
 * page only ever grew, so a small chart pasted onto a new 1400×900 document
 * sat in a corner of a mostly empty export.
 *
 * - **Onto an empty page:** top-left, one margin in and one margin below the
 *   banner (the kicker and title), and the page is fitted to the drawing —
 *   shrunk as well as grown, never narrower than `ARRIVAL_MIN_W`. An automatic
 *   page re-bases on that size, or rule (3) would pull it back to 1400×900.
 * - **Onto a page with a drawing:** below it, left-aligned with it, one
 *   `ARRIVAL_GAP` down, and the page grows to hold both. Nothing overlaps.
 * - **Dropped at a point** (`at` given by the caller): that is the user's
 *   choice; it stays, and is only kept below the banner and on the page.
 *
 * Returns how it was seated, for the notice.
 */
export function placeArrival(
  doc: Doc,
  added: { nodes: readonly string[]; edges: readonly string[] },
  bannerH: number,
  opts: {
    dropped?: boolean;
    /**
     * The far corner of everything drawn, connectors and labels included
     * (`routedExtent`): a return routed up the side channel, or its label,
     * runs past the outermost shape. Passed in so this module stays pure.
     */
    extent?: (doc: Doc) => { x: number; y: number };
  } = {},
): 'fitted' | 'below' | 'dropped' | null {
  const b = nodesBounds(doc, added.nodes);
  if (!b) return null;
  const top = (doc.banner ? bannerH : 0) + AUTO_MARGIN;
  if (opts.dropped) {
    keepArrivalsOnPage(doc, added, bannerH);
    return 'dropped';
  }
  const arrived = new Set(added.nodes);
  const others = Object.values(doc.nodes).filter((n) => !arrived.has(n.id) && !generated(n));
  if (!others.length) {
    shiftArrivals(doc, added, Math.round(AUTO_MARGIN - b.x), Math.round(top - b.y));
    const fit = nodesBounds(doc, added.nodes)!;
    const far = opts.extent?.(doc) ?? { x: 0, y: 0 };
    const w = Math.max(ARRIVAL_MIN_W, Math.ceil(Math.max(fit.x + fit.w, far.x) + AUTO_MARGIN));
    const h = Math.max(MIN_PAGE, Math.ceil(Math.max(fit.y + fit.h, far.y) + AUTO_MARGIN + noteRoom(doc)));
    doc.width = w;
    doc.height = h;
    if (doc.autoPage?.on) doc.autoPage = { ...doc.autoPage, baseW: w, baseH: h };
    return 'fitted';
  }
  const ob = nodesBounds(doc, others.map((n) => n.id))!;
  shiftArrivals(doc, added, Math.round(ob.x - b.x), Math.round(Math.max(top, ob.y + ob.h + ARRIVAL_GAP) - b.y));
  keepArrivalsOnPage(doc, added, bannerH);
  // the page holds what the arrivals route and label, not just their shapes
  if (opts.extent) growPageToExtent(doc, opts.extent);
  ensureNoteRoom(doc, opts.extent);
  return 'below';
}

/**
 * Move content that has *just arrived* onto the page, if any of it landed
 * above or to the left of where the page's content begins.
 *
 * `diagnosePage` refuses to move shapes that sit off the page's top-left,
 * because moving somebody's diagram is their decision. Content that is
 * arriving is different: where it lands is ours to choose, and a paste lands
 * centred on the view, so any paste larger than the view hangs off the page's
 * top-left and no amount of growing the page right and down can reach it.
 * Measured on the reported 15-frame aircraft chart: 49 of 90 shapes cut off,
 * with the page's title banner running through the middle of the drawing.
 *
 * Only the arrivals move, and only as far as they must: to `AUTO_MARGIN` from
 * the left, and to below the banner when the page draws one. The existing
 * contents are never touched. Returns the shift applied, or null when none
 * was needed.
 */
export function keepArrivalsOnPage(
  doc: Doc, added: { nodes: readonly string[]; edges: readonly string[] }, bannerH: number,
): { dx: number; dy: number } | null {
  const b = nodesBounds(doc, added.nodes);
  if (!b) return null;
  const top = (doc.banner ? bannerH : 0) + AUTO_MARGIN;
  const dx = Math.max(0, Math.ceil(AUTO_MARGIN - b.x));
  const dy = Math.max(0, Math.ceil(top - b.y));
  if (!dx && !dy) return null;
  for (const id of added.nodes) {
    const n = doc.nodes[id];
    if (!n) continue;
    n.x += dx;
    n.y += dy;
  }
  const move = <T extends { x: number; y: number }>(p: T): T => ({ ...p, x: p.x + dx, y: p.y + dy });
  for (const id of added.edges) {
    const e = doc.edges[id];
    if (!e) continue;
    if (e.from.point) e.from = { ...e.from, point: move(e.from.point) };
    if (e.to.point) e.to = { ...e.to, point: move(e.to.point) };
    if (e.waypoints) e.waypoints = e.waypoints.map(move);
  }
  return { dx, dy };
}

/**
 * Apply `pageGrowthFor` to a draft document in place, for content that has
 * just arrived as `ids`. Returns the new page, or null when none was needed.
 *
 * Writing `width`/`height` inside the same `mutate` is what re-bases
 * `autoPage` (see `store.autoPageDraft`): the store sees the edit changed the
 * page, treats that as the user's number and does not fit on this pass — so a
 * grown page stays grown instead of springing back on the next edit.
 */
export function growPageForNodes(doc: Doc, ids: readonly string[]): { w: number; h: number } | null {
  const next = pageGrowthFor(
    { w: doc.width, h: doc.height },
    nodesBounds(doc, ids),
  );
  if (!next) { return ensureNoteRoom(doc) ? { w: doc.width, h: doc.height } : null; }
  doc.width = next.w;
  doc.height = next.h;
  ensureNoteRoom(doc);
  return { w: doc.width, h: doc.height };
}

/**
 * The same growth, for a door that applies an op plan rather than a paste.
 *
 * `applyPlanTo` reports the nodes it added; everything else is identical. This
 * exists because the paste fix was applied door by door and five of the seven
 * doors were missed — both copilot apply paths among them, which is what "auto
 * resize is still not happening for copilot generated content" was. The doors
 * are enumerated and checked in `tests/arrivingContent.test.mjs`, so a new one
 * cannot quietly be added without it.
 */
export function growPageForApply(
  doc: Doc,
  result: { addedNodes?: readonly string[] } | undefined | null,
): { w: number; h: number } | null {
  return growPageForNodes(doc, result?.addedNodes ?? []);
}
