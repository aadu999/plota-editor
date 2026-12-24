/**
 * What the editor does with a deck's slide layouts: "Add slide" with a chosen
 * layout after the slide in view, and "Change layout" of the slide in view.
 * The page strip, the Inspector and the command palette all open the same
 * picker (`SlideLayoutDialog.tsx`), which calls these.
 *
 * Changing a layout is one undoable edit of the page (Ctrl+Z brings the old
 * layout back); adding a slide is undone by deleting it.
 */
import { create } from 'zustand';
import type { DiagramFile } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import type { LayoutName, SlideSpec } from './types.ts';
import { THEMES } from './themes.ts';
import { deckSpecOf, isDeck, lookOf, templateKind } from './templateKit.ts';
import { findTemplate, loadTemplate } from './templateLibrary.ts';
import { listUserDeckThemes } from './userThemes.ts';
import { type SlideBuildOptions, convertSlide, deckBuildOptions, layoutLabel, sampleSlide, slideOfPage, withSlide } from './slideLayout.ts';

export type LayoutPickMode = 'add' | 'change';

export const useSlideLayout = create<{ mode: LayoutPickMode | null; set: (m: LayoutPickMode | null) => void }>((set) => ({
  mode: null,
  set: (mode) => set({ mode }),
}));

const ui = () => useUI.getState();
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** True when the open document is a deck (built by the deck engine). */
export const deckIsOpen = (): boolean => isDeck({ meta: useEditor.getState().fileMeta });

/** Open the layout picker: to add a slide after the one in view, or to change its layout. */
export function openLayoutPicker(mode: LayoutPickMode): void {
  if (!deckIsOpen()) { ui().notify('Slide layouts are for presentations: start one from the Presentations panel'); return; }
  useSlideLayout.getState().set(mode);
}

/** The layout of the slide in view, when the deck knows it. */
export function currentLayout(): LayoutName | undefined {
  const ed = useEditor.getState();
  return slideOfPage(ed.diagramFile(), ed.activePageId)?.layout;
}

/**
 * How the deck's slides are drawn: on its template when the library still has
 * it, else in its theme (a bundled one, or one imported from PowerPoint),
 * with its brand kit.
 */
export async function deckLook(deck: DiagramFile): Promise<SlideBuildOptions> {
  const base = deckBuildOptions(deck);
  const meta = (deck.meta ?? {}) as { presentation?: { template?: string; theme?: string }; brand?: Record<string, unknown> };
  const name = meta.presentation?.template;
  if (name) {
    try {
      const e = await findTemplate(name);
      const f = e ? await loadTemplate(e.id) : undefined;
      if (f && templateKind(f) === 'pptx') return { template: f, ...(meta.brand ? { brand: meta.brand } : {}) };
      const look = f ? lookOf(f) : undefined;
      if (look) return { theme: look.theme, ...(meta.brand ? { brand: meta.brand } : look.brand ? { brand: look.brand } : {}) };
    } catch { /* the library is unavailable: the theme below */ }
  }
  const id = meta.presentation?.theme;
  if (id && !THEMES[id]) {
    try {
      const t = (await listUserDeckThemes()).find((u) => u.id === id || u.theme.id === id);
      if (t) return { ...base, theme: t.theme };
    } catch { /* fall through */ }
    return { ...base, theme: 'aero' };
  }
  return base;
}

/** Add a slide with `layout` after the slide in view (its sample content, to replace). */
export async function addSlide(layout: LayoutName): Promise<boolean> {
  const ed = useEditor.getState();
  const deck = ed.diagramFile();
  try {
    const look = await deckLook(deck);
    const { file, pageId } = withSlide(deck, ed.activePageId, sampleSlide(layout), { ...look, insert: true });
    const at = file.pages.findIndex((p) => p.id === pageId);
    const entry = file.pages[at];
    useEditor.getState().addPages([entry], at);
    syncDeck(file);
    ui().notify(`${layoutLabel(layout)} slide added: double-click a text to replace the sample`);
    return true;
  } catch (e) { ui().notify(`Could not add the slide: ${errText(e)}`); return false; }
}

/** Re-lay out the slide in view as `layout`, carrying its words over. One undoable edit. */
export async function changeLayout(layout: LayoutName): Promise<boolean> {
  stampSlideIndexes();
  const ed = useEditor.getState();
  const deck = ed.diagramFile();
  const from = slideOfPage(deck, ed.activePageId);
  if (from?.layout === layout) return true;
  const hand = !from;
  if (hand) {
    const ok = await ui().confirm('Change layout', 'This slide was drawn by hand, so the deck has no content to carry over: its shapes are replaced by the layout’s sample. Undo brings them back.', 'Change layout');
    if (!ok) return false;
  }
  try {
    const look = await deckLook(deck);
    const next: SlideSpec = from ? convertSlide(from, layout) : sampleSlide(layout);
    const { file } = withSlide(deck, ed.activePageId, next, look);
    const page = file.pages.find((p) => p.id === ed.activePageId);
    if (!page) return false;
    const built = page.doc;
    useEditor.getState().mutate(`Layout: ${layoutLabel(layout)}`, (d) => {
      const keep = d.id;
      for (const k of Object.keys(d)) delete (d as unknown as Record<string, unknown>)[k];
      Object.assign(d, structuredClone(built), { id: keep });
    });
    useEditor.getState().select({ nodes: [], edges: [] });
    syncDeck(file, page.name);
    ui().notify(`Now a ${layoutLabel(layout)} slide${from ? ', with its words carried over' : ''} · Ctrl+Z undoes`);
    return true;
  } catch (e) { ui().notify(`Could not change the layout: ${errText(e)}`); return false; }
}

/**
 * An older deck ties pages to its slides by position: write each page's
 * index down (outside the undo history), so an undone layout change finds
 * its old slide again.
 */
function stampSlideIndexes(): void {
  const s = useEditor.getState();
  const n = deckSpecOf(s.diagramFile())?.slides.length ?? 0;
  if (n !== s.pages.length || s.pages.some((p) => typeof (p.doc.meta as Record<string, unknown> | undefined)?.slideIndex === 'number')) return;
  const stamp = <T extends { meta?: Record<string, unknown> }>(d: T, i: number): T => ({ ...d, meta: { ...(d.meta ?? {}), slideIndex: i } });
  const active = s.pages.findIndex((p) => p.id === s.activePageId);
  useEditor.setState({
    pages: s.pages.map((p, i) => ({ ...p, doc: stamp(p.id === s.activePageId ? s.doc : p.doc, i) })),
    doc: stamp(s.doc, active),
  });
}

/** The deck's source and every page's slide index, from the rebuilt file; the page in view is already up to date. */
function syncDeck(file: DiagramFile, activeName?: string): void {
  const byId = new Map(file.pages.map((p) => [p.id, p] as const));
  useEditor.setState((s) => ({
    fileMeta: file.meta,
    dirty: true,
    pages: s.pages.map((p, i) => {
      const f = byId.get(p.id);
      if (!f) return p;
      const doc = p.id === s.activePageId ? s.doc : { ...p.doc, meta: { ...(p.doc.meta ?? {}), slideIndex: (f.doc.meta as Record<string, unknown> | undefined)?.slideIndex } };
      const name0 = p.id === s.activePageId && activeName ? activeName : p.name;
      // "03 · Thank you" follows the slide to where it now sits
      const name = name0.replace(/^\d{2} · /, `${String(i + 1).padStart(2, '0')} · `);
      return { ...p, doc, name };
    }),
  }));
}
