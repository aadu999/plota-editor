/**
 * Document pictures: a source document's figures exactly as it renders them,
 * one per caption, placed beside their editable redraws in `src/figures` — to
 * check fidelity, to trace over, or to drop a known-good picture onto a page.
 * See ./README.md; the pack ships empty.
 *
 * Every manifest entry carries an inline WebP thumbnail, so the asset grid
 * paints its previews with no network at all. The full-resolution pictures
 * are *not* bundled. They are fetched at
 * runtime from `/docfigures/`, as static assets, and only when something asks;
 * see the note on `MEDIA_BASE` below for why they are reached by a plain string
 * rather than an import.
 *
 * `loadDocFigure` still hands back a data URL, because that is what has to go
 * into the document's asset table for an exported diagram to keep working.
 *
 * Consequence worth knowing: the single-file build used to inline these as
 * `data:` URLs, which is what made the pack usable from `file://`. It no longer
 * can — a `file://` page cannot fetch a sibling. With the manifest empty that
 * is moot today, and if the pack is ever regenerated the single-file build will
 * need the media inlined some other way.
 */
import { DOC_FIGURE_MANIFEST } from './manifest.ts';
import type { DocFigure } from './types.ts';

export type { DocFigure, DocFigureMeta, DocFigureManifest } from './types.ts';

/**
 * The media directory is deliberately **not** referenced as a module.
 *
 * It used to be `import.meta.glob('./media/*.webp', { eager: true })`, which
 * makes Vite emit every file in the folder whether or not anything references
 * it. The manifest has shipped `figures: []` since the pack was stripped for
 * the public repository, so `DOC_FIGURES` was already empty and every consumer
 * already returned undefined — yet every image in the folder was still
 * built into `dist/assets` and served from the live site.
 *
 * `new URL('./media/' + file, import.meta.url)` does **not** fix it — Vite
 * statically analyses that form too and globs the directory just the same
 * (measured: every .webp in `dist/assets` either way). The only construction Vite
 * cannot follow is a plain runtime string, so the URL is built as one and the
 * bytes are served as static assets rather than bundled.
 *
 * Regenerating the pack therefore means putting the media under
 * `public/docfigures/` as well as rewriting the manifest — `npm run docfigures`
 * owns both. With an empty manifest this maps over nothing and ships nothing,
 * which is the honest outcome.
 */
const MEDIA_BASE = '/docfigures/';

/** Every document figure, in figure-number order. */
export const DOC_FIGURES: DocFigure[] = DOC_FIGURE_MANIFEST.figures
  .map((f) => ({ ...f, url: MEDIA_BASE + f.file }))
  .sort((a, z) => a.num - z.num);

export const DOC_FIGURE_COUNT = DOC_FIGURES.length;
export const DOC_FIGURE_SOURCE = DOC_FIGURE_MANIFEST.generatedFrom;
export const DOC_FIGURE_LONG_EDGE = DOC_FIGURE_MANIFEST.displayLongEdge;

const byNum = new Map<number, DocFigure>(DOC_FIGURES.map((f) => [f.num, f]));

export const getDocFigure = (num: number): DocFigure | undefined => byNum.get(num);

export const getDocFigureBySlug = (slug: string): DocFigure | undefined =>
  DOC_FIGURES.find((f) => f.slug === slug);

/**
 * The document image that corresponds to an editable vector figure, so the
 * Figures browser can show "the original" next to a rebuild.
 */
export const docFigureForVector = (vectorSlug: string): DocFigure | undefined =>
  vectorSlug ? DOC_FIGURES.find((f) => f.vectorSlug === vectorSlug) : undefined;

// ───────────────────────────────────────────────── full-resolution pixels
const cache = new Map<number, string>();
const inFlight = new Map<number, Promise<string>>();

/** The full-resolution picture if it is already in memory, else null. */
export const docFigureCached = (num: number): string | null => cache.get(num) ?? null;

const toDataURL = (blob: Blob): Promise<string> => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result));
  fr.onerror = () => rej(new Error('the browser could not read the image'));
  fr.readAsDataURL(blob);
});

/**
 * Load one figure's display-resolution pixels as a data URL. Memoised, and
 * concurrent callers share one promise. Rejects when the pack does not contain
 * that figure, so the caller can say so rather than drawing nothing.
 */
export async function loadDocFigure(num: number): Promise<string> {
  const hit = cache.get(num);
  if (hit) return hit;
  const pending = inFlight.get(num);
  if (pending) return pending;

  const fig = getDocFigure(num);
  if (!fig) throw new Error(`there is no Figure ${num} in the document image pack`);
  if (!fig.url) throw new Error(`Figure ${num} is listed in the manifest but ${fig.file} is not bundled`);

  const p = (async (): Promise<string> => {
    if (fig.url.startsWith('data:')) return fig.url;
    const res = await fetch(fig.url);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${fig.file}`);
    return toDataURL(await res.blob());
  })()
    .then((src) => { cache.set(num, src); inFlight.delete(num); return src; })
    .catch((err: unknown) => {
      inFlight.delete(num);
      throw err instanceof Error ? err : new Error(String(err));
    });
  inFlight.set(num, p);
  return p;
}

let warming = false;

/**
 * Warm the whole pack in the background, one figure at a time so it never
 * competes with the UI. Called when a panel that shows the collection opens;
 * from then on a drag-and-drop can be armed synchronously. Deliberately silent:
 * a figure that fails here is loaded again — and reported — when someone asks.
 */
export function prefetchDocFigures(): void {
  if (warming) return;
  warming = true;
  const queue = DOC_FIGURES.map((f) => f.num);
  const step = (): void => {
    const num = queue.shift();
    if (num === undefined) return;
    void loadDocFigure(num)
      .catch(() => undefined)
      .then(() => { setTimeout(step, 0); });
  };
  step();
}
