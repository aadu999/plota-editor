/**
 * Browser side of "Use your own PowerPoint template": pick a .pptx, reproduce
 * every layout and sample slide as Plota pages (`pptx/convert.ts`), show the
 * preview dialog (`PptxTemplateDialog`), then
 *   - save it as a template (the pages in IndexedDB, the theme and brand kit
 *     in the template list) and open a starter deck built on its layouts,
 *   - open the reproduced pages as a document, and/or
 *   - download an agent skill (.zip: SKILL.md, theme.json, brand.json,
 *     template.diagram.json).
 * Opening a template .diagram.json later offers "Save as template" again.
 */
import { create } from 'zustand';
import type { DiagramFile } from '../engine/types';
import { useUI } from '../ui/uiState';
import { fileLoadHooks, useEditor } from '../engine/store';
import type { UserDeckTheme } from './pptxTemplate.ts';
import { templateOf } from './pptx/template.ts';

export type ImportedTemplate = UserDeckTheme & {
  notes: string[];
  /** the reproduced template document */
  file?: DiagramFile;
  /** the dialog was opened from a template document already open */
  opened?: boolean;
};

interface PptxImportState {
  pending: ImportedTemplate | null;
  busy: boolean;
  set(p: Partial<Pick<PptxImportState, 'pending' | 'busy'>>): void;
}

export const usePptxImport = create<PptxImportState>((set) => ({
  pending: null,
  busy: false,
  set: (p) => set(p),
}));

const MAX_PPTX = 200 * 1024 * 1024;

function pickBytes(accept: string): Promise<{ name: string; bytes: ArrayBuffer } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    const done = (v: { name: string; bytes: ArrayBuffer } | null): void => { input.remove(); resolve(v); };
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) { done(null); return; }
      if (file.size > MAX_PPTX) { useUI.getState().notify('That file is over 200 MB, too large to import'); done(null); return; }
      file.arrayBuffer().then((bytes) => done({ name: file.name, bytes }), () => done(null));
    };
    input.oncancel = () => done(null);
    document.body.appendChild(input);
    input.click();
  });
}

/** Large photos are resampled to at most 2400 px on the long side (the template is stored in the browser). */
async function shrinkImage(bytes: Uint8Array, mime: string): Promise<{ bytes: Uint8Array; mime: string } | undefined> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return undefined;
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const cv = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  cv.getContext('2d')?.drawImage(bmp, 0, 0, cv.width, cv.height);
  const type = mime === 'image/png' ? 'image/png' : 'image/jpeg';
  const blob = await cv.convertToBlob({ type, quality: 0.85 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: type };
}

/** Ask for a PowerPoint file, reproduce it and open the preview dialog. */
export async function pickPptxTemplate(): Promise<void> {
  const picked = await pickBytes('.pptx,.potx,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.presentationml.template');
  if (!picked) return;
  await importPptxBytes(picked.bytes, picked.name);
}

/** A PowerPoint file the user already picked (the Presentations panel's Import). */
export async function importPptxFile(file: File): Promise<void> {
  if (file.size > MAX_PPTX) { useUI.getState().notify('That file is over 200 MB, too large to import'); return; }
  await importPptxBytes(await file.arrayBuffer(), file.name);
}

async function importPptxBytes(bytes: ArrayBuffer, name: string): Promise<void> {
  const ui = useUI.getState();
  usePptxImport.getState().set({ busy: true });
  ui.notify('Reading the template…');
  try {
    const [{ importPptxTemplate }, { convertPptx }] = await Promise.all([import('./pptxTemplate.ts'), import('./pptx/convert.ts')]);
    const user = await importPptxTemplate(bytes.slice(0), name);
    let conv: Awaited<ReturnType<typeof convertPptx>> | undefined;
    try {
      conv = await convertPptx(bytes.slice(0), { fileName: name, shrinkImage, maxImageBytes: 3_000_000 });
    } catch (err) {
      user.notes.push(`the layouts could not be reproduced: ${err instanceof Error ? err.message : String(err)}`);
    }
    const pending: ImportedTemplate = conv
      ? { ...user, notes: [...new Set([...user.notes, ...conv.notes])], file: conv.file, templateId: conv.file.id, ...(conv.template.brand ? { brand: conv.template.brand } : {}) }
      : user;
    usePptxImport.getState().set({ pending, busy: false });
  } catch (err) {
    usePptxImport.getState().set({ busy: false });
    ui.notify(`Could not read the template: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The dialog's state for a template document that is already open. */
export function importedFromFile(file: DiagramFile): ImportedTemplate | undefined {
  const lt = templateOf(file);
  if (!lt) return undefined;
  const t = lt.template;
  const [cx, cy] = t.slide.emu;
  return {
    format: 'plota-deck-theme', version: 1, id: t.theme.id, name: t.name, source: 'pptx', createdAt: t.createdAt,
    theme: t.theme, colors: t.colors as unknown as UserDeckTheme['colors'], fonts: t.fonts,
    slide: { cx, cy, width: Math.round(cx / 9525), height: Math.round(cy / 9525), aspect: t.slide.aspect },
    layouts: t.layouts.map((l) => ({ name: l.name, ...(l.type ? { type: l.type } : {}) })),
    notes: t.notes ?? [], file, templateId: file.id, ...(t.brand ? { brand: t.brand } : {}), opened: true,
  };
}

let ownOpen = false;

/** Open the reproduced pages as the working document. */
export function openTemplateDocument(t: ImportedTemplate): void {
  if (!t.file) return;
  ownOpen = true;
  try { useEditor.getState().loadFile(structuredClone(t.file)); } finally { ownOpen = false; }
  useUI.getState().notify(`${t.name} · ${t.file.pages.length} pages reproduced from PowerPoint · edit them like any page`);
}

// a template document opened from disk (not from the library) offers to become a saved template
fileLoadHooks.add((file) => {
  if (ownOpen) return;
  if ((file.meta as { templateLibraryId?: unknown } | undefined)?.templateLibraryId) return;
  const t = importedFromFile(file);
  if (!t) return;
  useUI.getState().notifyAction(`“${t.name}” is a presentation template`, 'Save as template', () => {
    void import('./templateActions.ts').then((m) => m.saveCurrentAsTemplate());
  });
});

/**
 * The agent skill as one download: a Claude Code skill folder — SKILL.md with
 * front matter, references/ (layouts with capacities, brand, fidelity), the
 * worked example — plus theme.json, brand.json and template.diagram.json.
 */
export async function downloadSkill(t: ImportedTemplate): Promise<void> {
  const [{ brandSkillMarkdown, themeFileJson, skillFolderName }, { zipBlob }, { download }, { deckToCompactJson }, { templateOf: tplOf }, { templateSkillFiles, templateSkillName }] = await Promise.all([
    import('./pptxTemplate.ts'), import('../io/zip.ts'), import('../io/serialize.ts'), import('./deck.ts'), import('./pptx/template.ts'), import('./pptx/skill.ts'),
  ]);
  const lt = t.file ? tplOf(t.file) : undefined;
  const dir = lt ? templateSkillName(lt.template) : skillFolderName(t);
  const files = lt
    ? Object.entries(templateSkillFiles(lt.template)).map(([rel, data]) => ({ name: `${dir}/${rel}`, data }))
    : [{ name: `${dir}/SKILL.md`, data: brandSkillMarkdown(t, { template: false }) }];
  files.push({ name: `${dir}/theme.json`, data: themeFileJson(t) });
  if (t.brand) files.push({ name: `${dir}/brand.json`, data: JSON.stringify(t.brand, null, 2) + '\n' });
  if (t.file) files.push({ name: `${dir}/template.diagram.json`, data: deckToCompactJson(t.file) });
  download(`${dir}.zip`, zipBlob(files));
}

export interface SaveImportOptions {
  /** add it to the Presentation templates library */
  template: boolean;
  /** also download the agent skill (.zip) */
  skill: boolean;
  /** open the reproduced pages to edit */
  open?: boolean;
  /** open a deck built on it */
  deck?: boolean;
  name?: string;
  description?: string;
  tags?: string;
}

/** What the dialog's Save does. Returns false when nothing could be done. */
export async function saveImportedTemplate(t: ImportedTemplate, o: SaveImportOptions): Promise<boolean> {
  const ui = useUI.getState();
  let ok = false;
  if (o.skill) {
    try {
      await downloadSkill(t);
      ok = true;
    } catch (err) {
      ui.notify(`Could not create the skill: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  let savedId: string | undefined;
  if (o.template) {
    const [{ commitSave }, { lookTemplate }] = await Promise.all([import('./templateActions.ts'), import('./templateKit.ts')]);
    const file = t.file ?? lookTemplate({ name: t.name, theme: t.theme, ...(t.brand ? { brand: t.brand } : {}) });
    const entry = await commitSave({
      file, mode: 'template', name: o.name?.trim() || t.name, description: o.description ?? '', tags: o.tags ?? '',
      source: 'pptx', openDeck: !!o.deck && !o.open,
    });
    if (!entry) return ok;
    savedId = entry.id;
    ok = true;
  } else if (o.deck && t.file) {
    const { newDeckFromTemplate } = await import('./templateKit.ts');
    useEditor.getState().loadFile(newDeckFromTemplate(t.file).file);
    ok = true;
  }
  if (o.open && t.file) {
    ownOpen = true;
    try {
      useEditor.getState().loadFile(structuredClone({ ...t.file, meta: { ...(t.file.meta ?? {}), ...(savedId ? { templateLibraryId: savedId } : {}) } }));
    } finally { ownOpen = false; }
    ui.notify(`${t.name} · ${t.file.pages.length} pages reproduced from PowerPoint · edit them, then Save template in the Presentations panel`);
    ok = true;
  } else if (!o.template && o.skill && ok) {
    ui.notify(`Skill downloaded: unzip it into your agent's skills folder (e.g. ~/.claude/skills/)`);
  }
  return ok;
}
