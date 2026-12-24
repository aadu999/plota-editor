/**
 * What the app does with presentation templates: save the open template or
 * deck to the library, start a deck on a template, re-apply a template to the
 * open deck, open a template to edit, export it (template file, agent skill,
 * .pptx / .potx), import one, delete with undo. The panel
 * (`TemplatesPanel.tsx`), the save dialog, the import dialog, the empty
 * canvas and the command palette all call these, so every door does the same
 * thing.
 */
import { create } from 'zustand';
import type { DiagramFile } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import type { LayoutName } from './types.ts';
import {
  type TemplateKind, applyTemplate, buildOnTemplate, builtInLook, coverPageId, deckLayouts, isDeck, isPresentationTemplate,
  lookFromDeck, lookOf, lookTemplate, readTemplateFile, settingsOf, slug, templateFileJson, templateKind, templateName, newDeckFromTemplate,
} from './templateKit.ts';
import {
  type TemplateEntry, type TemplateSource, deleteTemplate, duplicateTemplate, findTemplate, loadTemplate, renameTemplate,
  restoreDeleted, revertTemplate, saveTemplate,
} from './templateLibrary.ts';
import { outlineToSpec } from './outline.ts';

export const PANEL_ID = 'decks';

const ui = () => useUI.getState();
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Open the Presentations panel (the left rail). */
export function showTemplatesPanel(): void {
  ui().setLeftTab(PANEL_ID as never);
}

// ───────────────────────────────────────────── thumbnails

/** The cover slide as a small JPEG data URL (≈10-30 KB), or undefined when it cannot be drawn. */
export async function coverThumb(file: DiagramFile, width = 384): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  const id = coverPageId(file);
  const page = file.pages.find((p) => p.id === id) ?? file.pages[0];
  if (!page) return undefined;
  try {
    const { docToSvg } = await import('../io/exportSvg');
    const svg = docToSvg(page.doc, { embedFonts: false, watermark: false });
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('thumbnail')); img.src = url; });
      const h = Math.round(width * 9 / 16);
      const cv = document.createElement('canvas');
      cv.width = width; cv.height = h;
      const ctx = cv.getContext('2d');
      if (!ctx) return undefined;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, h);
      // cover: fill the 16:9 card, centred
      const iw = img.naturalWidth || 1400;
      const ih = img.naturalHeight || 840;
      const k = Math.max(width / iw, h / ih);
      ctx.drawImage(img, (width - iw * k) / 2, (h - ih * k) / 2, iw * k, ih * k);
      return cv.toDataURL('image/jpeg', 0.82);
    } finally { URL.revokeObjectURL(url); }
  } catch { return undefined; }
}

// ───────────────────────────────────────────── the save dialog

export interface PendingSave {
  /** a template document (save / re-save), or a deck whose look is saved */
  file: DiagramFile;
  mode: 'template' | 'deck';
  /** re-saving this library template (a new version) */
  id?: string;
  name: string;
  description: string;
  tags: string;
  /** deck mode: the layouts the look offers */
  layouts?: LayoutName[];
  allLayouts?: LayoutName[];
  source: TemplateSource;
  /** open a deck on the template once saved */
  openDeck?: boolean;
}

interface SaveState { pending: PendingSave | null; set(p: PendingSave | null): void }
export const useSaveTemplate = create<SaveState>((set) => ({ pending: null, set: (pending) => set({ pending }) }));

/** The library id a template document opened from the library carries. */
export const libraryIdOf = (file: DiagramFile): string | undefined => {
  const v = (file.meta as { templateLibraryId?: unknown } | undefined)?.templateLibraryId;
  return typeof v === 'string' ? v : undefined;
};

/** "Save as presentation template" on whatever is open. */
export async function saveCurrentAsTemplate(): Promise<void> {
  const file = useEditor.getState().diagramFile();
  if (isPresentationTemplate(file)) {
    const id = libraryIdOf(file);
    const entry = id ? await findTemplate(id) : undefined;
    const s = settingsOf(file);
    useSaveTemplate.getState().set({
      file, mode: 'template', ...(entry ? { id: entry.id } : {}), name: templateName(file),
      description: s.description ?? '', tags: (s.tags ?? []).join(', '), source: templateKind(file) === 'pptx' ? 'pptx' : 'file',
    });
    return;
  }
  if (isDeck(file)) {
    const used = deckLayouts(file);
    const { LAYOUT_NAMES } = await import('./layouts.ts');
    useSaveTemplate.getState().set({
      file, mode: 'deck', name: `${file.title || 'Deck'} look`, description: '', tags: '',
      layouts: used.length ? used : ['cover', 'bullets', 'closing'], allLayouts: [...LAYOUT_NAMES], source: 'deck',
    });
    return;
  }
  ui().notifyAction('Open a presentation first: a deck, or a template’s pages. Or import a PowerPoint template.', 'Import…', () => { void importTemplateFile(); });
}

/** Save what the dialog holds. Resolves with the saved card, or undefined on failure (the user was told why). */
export async function commitSave(p: PendingSave): Promise<TemplateEntry | undefined> {
  try {
    let file = p.file;
    if (p.mode === 'deck') {
      const meta = (p.file.meta ?? {}) as { presentation?: { template?: string } };
      let base: DiagramFile | undefined;
      if (meta.presentation?.template) {
        const e = await findTemplate(meta.presentation.template);
        base = e ? await loadTemplate(e.id) : undefined;
        if (base && templateKind(base) !== 'pptx') base = undefined;
      }
      file = lookFromDeck(p.file, { name: p.name, ...(p.layouts?.length ? { layouts: p.layouts } : {}), ...(base ? { base } : {}) });
    } else if (templateKind(file) === 'look') {
      // a look's pages are its sample slides: redrawn in its (possibly edited) brand kit
      const look = lookOf(file)!;
      const base = await baseOf(file);
      const fresh = lookTemplate({ name: p.name, theme: look.theme, ...(look.brand ? { brand: look.brand } : {}), ...(look.layouts ? { layouts: look.layouts } : {}), ...(look.baseTemplate ? { baseTemplate: look.baseTemplate } : {}), ...(base ? { base } : {}) });
      file = { ...fresh, id: file.id, meta: { ...(fresh.meta ?? {}), ...(file.meta?.templateSettings ? { templateSettings: file.meta.templateSettings } : {}) } };
    }
    const thumb = await coverThumb(file);
    const tags = p.tags.split(',').map((t) => t.trim()).filter(Boolean);
    const entry = await saveTemplate(file, { ...(p.id ? { id: p.id } : {}), name: p.name, description: p.description, tags, source: p.source, ...(thumb ? { thumb } : {}) });
    // the open template document now is that library entry
    const ed = useEditor.getState();
    if (p.mode === 'template' && ed.fileId === p.file.id) {
      useEditor.setState({ fileMeta: { ...(ed.fileMeta ?? {}), templateLibraryId: entry.id }, dirty: false });
    }
    const v = entry.version > 1 ? ` · version ${entry.version}` : '';
    const opened = p.openDeck ? await newDeckFrom(entry.id) : false;
    ui().notifyAction(`Saved “${entry.name}” to Presentation templates${v}${opened ? ' · a deck on it is open' : ''}`, 'Show', showTemplatesPanel);
    return entry;
  } catch (e) {
    ui().notify(errText(e));
    return undefined;
  }
}

// ───────────────────────────────────────────── decks on templates

/** A look's base PowerPoint template, from the library. */
async function baseOf(file: DiagramFile): Promise<DiagramFile | undefined> {
  const name = lookOf(file)?.baseTemplate;
  if (!name) return undefined;
  const e = await findTemplate(name);
  const f = e ? await loadTemplate(e.id) : undefined;
  return f && templateKind(f) === 'pptx' ? f : undefined;
}

async function replaceOk(title: string, action: string): Promise<boolean> {
  const ed = useEditor.getState();
  const hasWork = ed.dirty && ed.pages.some((p) => Object.keys(p.doc.nodes).length > 0);
  if (!hasWork) return true;
  return ui().confirm(title, 'This replaces the open document, which has unsaved changes.', action);
}

async function templateById(id: string): Promise<DiagramFile | undefined> {
  if (id.startsWith('builtin:')) return builtInLook(id.slice(8));
  const f = await loadTemplate(id);
  if (!f) ui().notify('That template is no longer in the library');
  return f;
}

/** "New deck": the template's sample deck, opened as the working document. */
export async function newDeckFrom(id: string): Promise<boolean> {
  if (id.startsWith('builtin:')) {
    const { openDeckTemplate } = await import('./openDeck.ts');
    return openDeckTemplate(id.slice(8));
  }
  const file = await templateById(id);
  if (!file || !(await replaceOk('New deck', 'Open deck'))) return false;
  try {
    const base = await baseOf(file);
    const res = newDeckFromTemplate(file, base ? { base } : {});
    useEditor.getState().loadFile(res.file);
    ui().notify(`${templateName(file)} deck · ${res.file.pages.length} sample slides · edit them, F5 to present`);
    return true;
  } catch (e) { ui().notify(`Could not build the deck: ${errText(e)}`); return false; }
}

/** "New deck from outline": a title and one point per line, laid out on the template. */
export async function newDeckFromOutline(id: string, text: string): Promise<boolean> {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) { ui().notify('Write a title on the first line and one point per line after it'); return false; }
  const file = await templateById(id);
  if (!file || !(await replaceOk('New deck', 'Open deck'))) return false;
  try {
    const spec = outlineToSpec({ title: lines[0].replace(/^#\s*/, ''), points: lines.slice(1) });
    const base = await baseOf(file);
    const res = buildOnTemplate(file, spec, base ? { base } : {});
    useEditor.getState().loadFile(res.file);
    // the same issue text the CLI and the MCP server give: problem, where, fix
    const first = res.issues.find((i) => i.severity === 'error') ?? res.issues[0];
    ui().notify(`${res.file.pages.length} slides on ${templateName(file)} · F5 to present${first ? ` · ${res.issues.length} issue(s), slide ${first.page}: ${first.message}${first.fix ? `. Fix: ${first.fix}` : ''}` : ''}`);
    return true;
  } catch (e) { ui().notify(`Could not build the deck: ${errText(e)}`); return false; }
}

/** Rebuild the open deck on a template. The deck is kept in My diagrams first; Undo brings it back. */
export async function applyToCurrent(id: string): Promise<boolean> {
  const ed = useEditor.getState();
  const deck = ed.diagramFile();
  if (isPresentationTemplate(deck)) { ui().notify('A template is open: start a deck from it (New deck), then apply another template to that'); return false; }
  if (!isDeck(deck)) { ui().notify('Open a deck first: Apply template rebuilds the slides of a presentation'); return false; }
  const file = await templateById(id);
  if (!file) return false;
  const name = templateName(file);
  const ok = await ui().confirm(`Apply “${name}”`, `Rebuild the ${deck.pages.length} slides of “${deck.title}” on this template’s layouts, colours and fonts. Changes made directly on the slides since the deck was built are not carried over; Undo brings the deck back as it is now.`, 'Apply template');
  if (!ok) return false;
  try {
    const before = structuredClone(deck);
    const base = await baseOf(file);
    const res = applyTemplate(deck, file, base ? { base } : {});
    useEditor.getState().loadFile(res.file);
    useEditor.setState({ dirty: true });
    ui().notifyAction(`“${deck.title}” rebuilt on ${name}${res.fromSpec ? '' : ' (slides read from the pages)'}`, 'Undo', () => { useEditor.getState().loadFile(before); useEditor.setState({ dirty: true }); }, 20000);
    return true;
  } catch (e) { ui().notify(`Could not apply the template: ${errText(e)}`); return false; }
}

/** Open a saved template's pages as the working document, to change and save again. */
export async function editTemplate(id: string): Promise<boolean> {
  const file = await templateById(id);
  if (!file || !(await replaceOk('Edit template', 'Open template'))) return false;
  useEditor.getState().loadFile({ ...file, meta: { ...(file.meta ?? {}), templateLibraryId: id } });
  showTemplatesPanel();
  ui().notify(`Editing “${templateName(file)}”: change its brand, layouts and pages, then Save template`);
  return true;
}

// ───────────────────────────────────────────── library card actions

export async function renameFlow(e: TemplateEntry): Promise<void> {
  const name = await ui().prompt('Rename template', 'The name decks, agents and the CLI know it by.', e.name);
  if (!name?.trim() || name.trim() === e.name) return;
  try { await renameTemplate(e.id, name.trim()); ui().notify(`Renamed to “${name.trim()}”`); } catch (err) { ui().notify(errText(err)); }
}

export async function duplicateFlow(e: TemplateEntry): Promise<void> {
  try { const c = await duplicateTemplate(e.id); ui().notify(`“${c.name}” added`); } catch (err) { ui().notify(errText(err)); }
}

export async function deleteFlow(e: TemplateEntry): Promise<void> {
  const ok = await ui().confirm('Delete template', `Delete “${e.name}” from your presentation templates? Decks already built on it keep their slides.`, 'Delete');
  if (!ok) return;
  try {
    await deleteTemplate(e.id);
    ui().notifyAction(`Deleted “${e.name}”`, 'Undo', () => {
      void restoreDeleted().then((r) => { if (r) ui().notify(`“${r.name}” is back`); }, (err) => ui().notify(errText(err)));
    }, 15000);
  } catch (err) { ui().notify(errText(err)); }
}

export async function revertFlow(e: TemplateEntry): Promise<void> {
  try { const r = await revertTemplate(e.id); ui().notify(`“${r.name}” is back to version ${r.version}`); } catch (err) { ui().notify(errText(err)); }
}

export async function detailsFlow(e: TemplateEntry): Promise<void> {
  const file = await loadTemplate(e.id);
  if (!file) { ui().notify('That template is no longer in the library'); return; }
  useSaveTemplate.getState().set({ file, mode: 'template', id: e.id, name: e.name, description: e.description ?? '', tags: e.tags.join(', '), source: e.source });
}

export async function duplicateBuiltIn(themeId: string): Promise<void> {
  try {
    const file = builtInLook(themeId);
    const thumb = await coverThumb(file);
    const e = await saveTemplate(file, { source: 'theme', ...(thumb ? { thumb } : {}) });
    ui().notifyAction(`“${e.name}” added to your templates: edit its brand kit to make it yours`, 'Edit', () => { void editTemplate(e.id); });
  } catch (err) { ui().notify(errText(err)); }
}

// ───────────────────────────────────────────── export

export type TemplateExport = 'json' | 'skill' | 'pptx' | 'potx';

export async function exportTemplate(id: string, as: TemplateExport): Promise<void> {
  const file = await templateById(id);
  if (!file) return;
  const name = templateName(file);
  const stem = slug(name);
  const { download } = await import('../io/serialize.ts');
  try {
    if (as === 'json') {
      download(`${stem}.template.diagram.json`, new Blob([templateFileJson(file)], { type: 'application/json' }));
      ui().notify(`${stem}.template.diagram.json: open it in Plota, or build on it with plota deck --template`);
    } else if (as === 'skill') {
      await downloadTemplateSkill(file);
    } else {
      ui().notify(`Writing ${as === 'potx' ? 'the PowerPoint template' : 'the PowerPoint file'}…`);
      const { fileToPptx } = await import('../io/index.ts');
      const blob = await fileToPptx(file, { potx: as === 'potx' });
      download(`${stem}.${as}`, blob);
      const faithful = templateKind(file) === 'pptx' && !!(file.meta as { presentationTemplate?: { ooxml?: unknown } }).presentationTemplate?.ooxml;
      ui().notify(`${stem}.${as}${faithful ? ': on the template’s own masters and layouts' : ''}`);
    }
  } catch (e) { ui().notify(`Could not export the template: ${errText(e)}`); }
}

/** The template as an agent skill (.zip): SKILL.md, references, theme, brand kit and the template file. */
async function downloadTemplateSkill(file: DiagramFile): Promise<void> {
  if (templateKind(file) === 'pptx') {
    const { importedFromFile, downloadSkill } = await import('./pptxImport.ts');
    const t = importedFromFile(file);
    if (t) { await downloadSkill(t); ui().notify('Skill downloaded: unzip it into your agent’s skills folder (e.g. ~/.claude/skills/)'); return; }
  }
  const look = lookOf(file)!;
  const [{ brandSkillMarkdown, themeFileJson, skillFolderName }, { zipBlob }, { download }] = await Promise.all([
    import('./pptxTemplate.ts'), import('../io/zip.ts'), import('../io/serialize.ts'),
  ]);
  const user = {
    format: 'plota-deck-theme' as const, version: 1 as const, id: look.theme.id, name: look.name, source: 'pptx' as const, createdAt: Date.now(),
    theme: look.theme, colors: {} as never, fonts: { major: look.theme.fontHead, minor: look.theme.fontBody },
    slide: { cx: 12192000, cy: 6858000, width: 1280, height: 720, aspect: '16:9' }, layouts: [], ...(look.brand ? { brand: look.brand } : {}),
  };
  const dir = skillFolderName(user);
  const files = [
    { name: `${dir}/SKILL.md`, data: brandSkillMarkdown(user, { template: false }) },
    { name: `${dir}/theme.json`, data: themeFileJson(user) },
    { name: `${dir}/template.diagram.json`, data: templateFileJson(file) },
    ...(look.brand ? [{ name: `${dir}/brand.json`, data: JSON.stringify(look.brand, null, 2) + '\n' }] : []),
  ];
  download(`${dir}.zip`, zipBlob(files));
  ui().notify('Skill downloaded: unzip it into your agent’s skills folder (e.g. ~/.claude/skills/)');
}

// ───────────────────────────────────────────── import

/** Import a template: a PowerPoint (.pptx/.potx) goes through the preview dialog; a template file opens the save dialog. */
export async function importTemplateFile(): Promise<void> {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.pptx,.potx,.json,application/json,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.presentationml.template';
  input.style.position = 'fixed';
  input.style.left = '-9999px';
  const file = await new Promise<File | undefined>((resolve) => {
    input.onchange = () => resolve(input.files?.[0]);
    input.oncancel = () => resolve(undefined);
    document.body.appendChild(input);
    input.click();
  });
  input.remove();
  if (!file) return;
  if (/\.(pptx|potx)$/i.test(file.name)) {
    const { importPptxFile } = await import('./pptxImport.ts');
    await importPptxFile(file);
    return;
  }
  try {
    const tpl = readTemplateFile(await file.text());
    const { diagramFileFromValue } = await import('../io/serialize.ts');
    const r = diagramFileFromValue(tpl as unknown as Record<string, unknown>);
    if (!r.ok) throw new Error(r.error);
    const s = settingsOf(tpl);
    useSaveTemplate.getState().set({
      file: { ...r.file, meta: tpl.meta }, mode: 'template', name: templateName(tpl), description: s.description ?? '', tags: (s.tags ?? []).join(', '),
      source: 'file',
    });
  } catch (e) { ui().notify(`${file.name}: ${errText(e)}`); }
}

export const kindLabel = (k: TemplateKind): string => (k === 'pptx' ? 'PowerPoint' : 'Deck look');
