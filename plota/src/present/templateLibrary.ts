/**
 * The presentation template library in the browser: every template the user
 * imported from PowerPoint, saved from a deck, or duplicated from a bundled
 * theme, kept in IndexedDB (`io/docStore.ts`) so it survives reloads.
 *
 *   tpl:index        the cards: name, description, tags, kind, facts, a cover thumbnail
 *   tpl:file:<id>    the template document as JSON with the file asset store
 *                    (`io/assetStore.ts`): a picture or font used on many
 *                    layout pages is written once, so a template stores at
 *                    about its media size, tens of MB at most
 *   tpl:prev:<id>    the version before the last save (one step of undo)
 *   tpl:trash        the last template deleted (Undo in the toast)
 *
 * No `localStorage` fallback: a template is far over its 5 MB budget. When the
 * browser refuses a write (storage full, a private window), the error says
 * which template, how big, and what to do (delete templates, export it as a
 * file). Templates saved by older builds (`userThemes.ts`) are brought in on
 * the first listing.
 *
 * Every function takes `deps` so `node --test` runs it on `memoryDocStore()`.
 */
import type { DiagramFile } from '../engine/types';
import type { DocStore } from '../io/docStore';
import { docStore } from '../io/docStore';
import { diagramFileFromValue } from '../io/serialize';
import {
  type TemplateFacts, type TemplateKind, type TemplateSettings,
  isPresentationTemplate, renamedTemplate, templateFacts, templateFileJson, templateName, withSettings, slug,
} from './templateKit.ts';

export const TEMPLATE_LIBRARY_EVENT = 'plota:presentation-templates-changed';

export type TemplateSource = 'pptx' | 'deck' | 'theme' | 'file' | 'copy';

export interface TemplateEntry {
  id: string;
  name: string;
  description?: string;
  tags: string[];
  kind: TemplateKind;
  source: TemplateSource;
  createdAt: number;
  updatedAt: number;
  /** 1 on the first save, +1 on every save after */
  version: number;
  /** the version before this one can be restored */
  hasPrevious: boolean;
  /** the cover slide, a small image data URL (made by the app; none from node) */
  thumb?: string;
  facts: Omit<TemplateFacts, 'settings' | 'logo' | 'name'>;
  /** characters stored */
  size: number;
}

export interface TemplateLibraryDeps {
  store?: DocStore | null;
  now?: number;
}

const INDEX = 'tpl:index';
const FILE = (id: string): string => `tpl:file:${id}`;
const PREV = (id: string): string => `tpl:prev:${id}`;
const TRASH = 'tpl:trash';
const MIGRATED = 'tpl:migrated';

const storeOf = (d: TemplateLibraryDeps): DocStore | null => (d.store === undefined ? docStore() : d.store);

const emit = (): void => {
  try { globalThis.dispatchEvent?.(new Event(TEMPLATE_LIBRARY_EVENT)); } catch { /* no window */ }
};

/** One index change at a time: two quick saves must not lose each other's card. */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
};

export const formatChars = (chars: number): string =>
  chars >= 1e6 ? `${(chars / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(chars / 1e3))} KB`;

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/[.\s]+$/, '');

const isQuota = (err: unknown): boolean => /quota|storage full|exceeded|aborted|no space/i.test(`${(err as Error)?.name ?? ''} ${reason(err)}`);

/** The message a failed write shows: what, how big, why, and what to do. */
export function storageError(name: string, chars: number, err: unknown): Error {
  const what = `“${name}” (${formatChars(chars)})`;
  if (isQuota(err)) {
    return new Error(`Browser storage is full: ${what} could not be saved. Delete templates or diagrams you no longer need, or use Export template to keep it as a file.`);
  }
  return new Error(`${what} could not be saved in this browser: ${reason(err)}. Use Export template to keep it as a file.`);
}

const isEntry = (v: unknown): v is TemplateEntry => {
  if (!v || typeof v !== 'object') return false;
  const e = v as Partial<TemplateEntry>;
  return typeof e.id === 'string' && typeof e.name === 'string' && typeof e.updatedAt === 'number' && !!e.facts;
};

async function readIndex(store: DocStore): Promise<TemplateEntry[]> {
  try {
    const v = await store.get<unknown>(INDEX);
    return Array.isArray(v) ? v.filter(isEntry) : [];
  } catch { return []; }
}

function parse(text: unknown): DiagramFile | undefined {
  if (typeof text !== 'string') return undefined;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return undefined; }
  if (!raw || typeof raw !== 'object') return undefined;
  const r = diagramFileFromValue(raw as Record<string, unknown>);
  return r.ok && isPresentationTemplate(r.file) ? r.file : undefined;
}

const newId = (name: string, now: number): string => `tpl_${slug(name).slice(0, 32)}_${now.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

function entryFor(file: DiagramFile, text: string, o: {
  id: string; now: number; prior?: TemplateEntry; source: TemplateSource; thumb?: string; hasPrevious: boolean;
}): TemplateEntry {
  const f = templateFacts(file)!;
  const { settings, logo: _logo, name, ...facts } = f;
  return {
    id: o.id, name, kind: f.kind, source: o.prior?.source ?? o.source,
    ...(settings.description ? { description: settings.description } : {}),
    tags: settings.tags ?? [],
    createdAt: o.prior?.createdAt ?? o.now, updatedAt: o.now,
    version: (o.prior?.version ?? 0) + 1, hasPrevious: o.hasPrevious,
    ...(o.thumb ?? o.prior?.thumb ? { thumb: o.thumb ?? o.prior?.thumb } : {}),
    facts, size: text.length,
  };
}

// ───────────────────────────────────────────── read

/** Every saved template, newest first. Never throws (an unreadable store is an empty library). */
export async function listTemplates(d: TemplateLibraryDeps = {}): Promise<TemplateEntry[]> {
  const store = storeOf(d);
  if (!store) return [];
  await migrateLegacy(d).catch(() => undefined);
  return (await readIndex(store)).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The template document, or undefined when it is gone or unreadable. */
export async function loadTemplate(id: string, d: TemplateLibraryDeps = {}): Promise<DiagramFile | undefined> {
  const store = storeOf(d);
  if (!store) return undefined;
  try { return parse(await store.get<string>(FILE(id))); } catch { return undefined; }
}

/** A saved template by exact id, else by name (case-insensitive). */
export async function findTemplate(ref: string, d: TemplateLibraryDeps = {}): Promise<TemplateEntry | undefined> {
  const list = await listTemplates(d);
  const low = ref.trim().toLowerCase();
  return list.find((e) => e.id === ref) ?? list.find((e) => e.name.toLowerCase() === low);
}

// ───────────────────────────────────────────── write

export interface SaveTemplateOptions {
  /** replace this saved template (a new version; the previous one is kept for undo) */
  id?: string;
  name?: string;
  description?: string;
  tags?: string[];
  thumb?: string;
  source?: TemplateSource;
}

/**
 * Save a template document. A new id makes a new card; an existing id makes a
 * new version of that card and keeps the one it replaces. Throws, with a
 * message fit for the user, when the browser will not store it.
 */
export function saveTemplate(file: DiagramFile, o: SaveTemplateOptions = {}, d: TemplateLibraryDeps = {}): Promise<TemplateEntry> {
  if (!isPresentationTemplate(file)) return Promise.reject(new Error(`“${(file as DiagramFile).title}” is not a presentation template`));
  const store = storeOf(d);
  const now = d.now ?? Date.now();
  let f = o.name?.trim() ? renamedTemplate(file, o.name) : file;
  if (o.description !== undefined || o.tags !== undefined) {
    f = withSettings(f, {
      ...(o.description !== undefined ? { description: o.description.trim() || undefined } : {}),
      ...(o.tags !== undefined ? { tags: cleanTags(o.tags) } : {}),
    } as TemplateSettings);
  }
  // the library's own bookkeeping never travels inside the file
  const meta = { ...(f.meta ?? {}) } as Record<string, unknown>;
  delete meta.templateLibraryId;
  f = { ...f, meta };
  const name = templateName(f);
  const text = templateFileJson(f);
  if (!store) return Promise.reject(storageError(name, text.length, new Error('this browser has no IndexedDB (a private window?)')));
  return serial(async () => {
    const index = await readIndex(store);
    const prior = o.id ? index.find((e) => e.id === o.id) : undefined;
    const id = prior?.id ?? o.id ?? newId(name, now);
    let hasPrevious = false;
    try {
      if (prior) {
        const old = await store.get<string>(FILE(id));
        if (typeof old === 'string') { await store.set(PREV(id), { text: old, entry: prior }); hasPrevious = true; }
      }
      await store.set(FILE(id), text);
      const entry = entryFor(f, text, { id, now, prior, source: o.source ?? 'file', thumb: o.thumb, hasPrevious });
      await store.set(INDEX, [entry, ...index.filter((e) => e.id !== id)]);
      emit();
      return entry;
    } catch (err) {
      throw storageError(name, text.length, err);
    }
  });
}

export const cleanTags = (tags: string[] | string): string[] =>
  [...new Set((Array.isArray(tags) ? tags : tags.split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 12);

/** Change a template's name, description, tags or settings (a new version). */
export async function updateTemplate(id: string, patch: { name?: string; description?: string; tags?: string[]; settings?: TemplateSettings; thumb?: string; file?: DiagramFile }, d: TemplateLibraryDeps = {}): Promise<TemplateEntry> {
  let file = patch.file ?? await loadTemplate(id, d);
  if (!file) throw new Error('that template is no longer in the library');
  if (patch.settings) file = withSettings(file, patch.settings);
  return saveTemplate(file, { id, ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.description !== undefined ? { description: patch.description } : {}), ...(patch.tags !== undefined ? { tags: patch.tags } : {}), ...(patch.thumb ? { thumb: patch.thumb } : {}) }, d);
}

export const renameTemplate = (id: string, name: string, d: TemplateLibraryDeps = {}): Promise<TemplateEntry> => {
  if (!name.trim()) return Promise.reject(new Error('a template needs a name'));
  return updateTemplate(id, { name }, d);
};

/** A copy under a new name ("… copy"). */
export async function duplicateTemplate(id: string, d: TemplateLibraryDeps = {}): Promise<TemplateEntry> {
  const store = storeOf(d);
  const file = await loadTemplate(id, d);
  const entry = store ? (await readIndex(store)).find((e) => e.id === id) : undefined;
  if (!file || !entry) throw new Error('that template is no longer in the library');
  const names = new Set((await listTemplates(d)).map((e) => e.name.toLowerCase()));
  let name = `${entry.name} copy`;
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `${entry.name} copy ${i}`;
  return saveTemplate(file, { name, source: 'copy', ...(entry.thumb ? { thumb: entry.thumb } : {}) }, d);
}

/** Delete a template; it stays in the trash until the next delete (`restoreDeleted`). */
export function deleteTemplate(id: string, d: TemplateLibraryDeps = {}): Promise<TemplateEntry | undefined> {
  const store = storeOf(d);
  if (!store) return Promise.resolve(undefined);
  return serial(async () => {
    const index = await readIndex(store);
    const entry = index.find((e) => e.id === id);
    if (!entry) return undefined;
    const text = await store.get<string>(FILE(id)).catch(() => undefined);
    // best effort: a full disk must not stop a delete
    try { if (typeof text === 'string') await store.set(TRASH, { entry, text }); } catch { /* no undo then */ }
    await store.set(INDEX, index.filter((e) => e.id !== id));
    await store.delete(FILE(id)).catch(() => undefined);
    await store.delete(PREV(id)).catch(() => undefined);
    emit();
    return entry;
  });
}

/** Undo the last delete. Resolves with the template restored, or undefined. */
export function restoreDeleted(d: TemplateLibraryDeps = {}): Promise<TemplateEntry | undefined> {
  const store = storeOf(d);
  if (!store) return Promise.resolve(undefined);
  return serial(async () => {
    const t = await store.get<{ entry: TemplateEntry; text: string }>(TRASH).catch(() => undefined);
    if (!t || !isEntry(t.entry) || typeof t.text !== 'string') return undefined;
    try {
      await store.set(FILE(t.entry.id), t.text);
      const entry = { ...t.entry, hasPrevious: false };
      await store.set(INDEX, [entry, ...(await readIndex(store)).filter((e) => e.id !== entry.id)]);
      await store.delete(TRASH);
      emit();
      return entry;
    } catch (err) { throw storageError(t.entry.name, t.text.length, err); }
  });
}

/**
 * Go back to the version before the last save. The version being replaced
 * becomes the "previous" one, so a second revert redoes.
 */
export function revertTemplate(id: string, d: TemplateLibraryDeps = {}): Promise<TemplateEntry> {
  const store = storeOf(d);
  if (!store) return Promise.reject(new Error('this browser has no IndexedDB'));
  return serial(async () => {
    const index = await readIndex(store);
    const cur = index.find((e) => e.id === id);
    const prev = await store.get<{ text: string; entry: TemplateEntry }>(PREV(id)).catch(() => undefined);
    if (!cur || !prev || typeof prev.text !== 'string') throw new Error('there is no earlier version of this template');
    const text = await store.get<string>(FILE(id));
    try {
      await store.set(FILE(id), prev.text);
      if (typeof text === 'string') await store.set(PREV(id), { text, entry: cur });
      const entry: TemplateEntry = { ...prev.entry, hasPrevious: typeof text === 'string', updatedAt: d.now ?? Date.now() };
      await store.set(INDEX, [entry, ...index.filter((e) => e.id !== id)]);
      emit();
      return entry;
    } catch (err) { throw storageError(cur.name, prev.text.length, err); }
  });
}

/** Set (or replace) a card's thumbnail without a new version. */
export function setThumbnail(id: string, thumb: string, d: TemplateLibraryDeps = {}): Promise<void> {
  const store = storeOf(d);
  if (!store) return Promise.resolve();
  return serial(async () => {
    const index = await readIndex(store);
    const i = index.findIndex((e) => e.id === id);
    if (i < 0) return;
    index[i] = { ...index[i], thumb };
    try { await store.set(INDEX, index); emit(); } catch { /* a thumbnail is optional */ }
  });
}

// ───────────────────────────────────────────── templates saved by older builds

/**
 * Bring the templates the earlier "Save as template" stored (`userThemes.ts`:
 * a theme list and the reproduced pages apart) into the library, once.
 */
const migrating = new WeakMap<DocStore, Promise<number>>();
export function migrateLegacy(d: TemplateLibraryDeps = {}): Promise<number> {
  const store = storeOf(d);
  if (!store) return Promise.resolve(0);
  let p = migrating.get(store);
  if (!p) { p = migrateOnce(store, d); migrating.set(store, p); }
  return p;
}

async function migrateOnce(store: DocStore, d: TemplateLibraryDeps): Promise<number> {
  if (await store.get(MIGRATED).catch(() => true)) return 0;
  const [{ listUserDeckThemes, loadUserTemplate }, { lookTemplate }] = await Promise.all([import('./userThemes.ts'), import('./templateKit.ts')]);
  const old = await listUserDeckThemes({ store, storage: null }).catch(() => []);
  const have = new Set((await readIndex(store)).map((e) => e.name.toLowerCase()));
  let n = 0;
  for (const t of old) {
    if (have.has(t.name.toLowerCase())) continue;
    try {
      const pages = t.templateId ? await loadUserTemplate(t.templateId, { store, storage: null }) : undefined;
      const file = pages && isPresentationTemplate(pages) ? pages : lookTemplate({ name: t.name, theme: t.theme, ...(t.brand ? { brand: t.brand } : {}) });
      await saveTemplate(file, { name: t.name, source: 'pptx' }, { ...d, store, now: t.createdAt || d.now });
      n++;
    } catch { /* leave it where it is */ }
  }
  await store.set(MIGRATED, true).catch(() => undefined);
  return n;
}
