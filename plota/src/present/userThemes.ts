/**
 * Deck themes the user imported from PowerPoint, kept in the browser.
 *
 * IndexedDB first (a theme can carry a background picture of up to 1.5 MB),
 * `localStorage` as the fallback, the same way `io/savedLibrary.ts` stores
 * diagrams. Every storage call is wrapped: a private window or a full disk
 * makes the list empty or the save fail with a message, never crash the app.
 */
import type { DocStore } from '../io/docStore';
import { docStore } from '../io/docStore';
import type { UserDeckTheme } from './pptxTemplate.ts';
import type { DiagramFile } from '../engine/types';
import type { BrandKit } from './brand.ts';

const KEY = 'deck-themes';
const LS_KEY = 'plota.deckThemes';
export const USER_THEMES_EVENT = 'plota:deck-themes-changed';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface UserThemeDeps {
  store?: DocStore | null;
  storage?: StorageLike | null;
}

const legacy = (): StorageLike | null => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};
const deps = (d: UserThemeDeps): { store: DocStore | null; storage: StorageLike | null } => ({
  store: d.store === undefined ? docStore() : d.store,
  storage: d.storage === undefined ? legacy() : d.storage,
});

const isTheme = (v: unknown): v is UserDeckTheme => {
  if (!v || typeof v !== 'object') return false;
  const t = v as Partial<UserDeckTheme>;
  return typeof t.id === 'string' && typeof t.name === 'string' && !!t.theme && typeof t.theme === 'object';
};

async function readStore(store: DocStore | null): Promise<UserDeckTheme[]> {
  if (!store) return [];
  try {
    const v = await store.get<unknown>(KEY);
    return Array.isArray(v) ? v.filter(isTheme) : [];
  } catch { return []; }
}

function readStorage(storage: StorageLike | null): UserDeckTheme[] {
  if (!storage) return [];
  try {
    const v = JSON.parse(storage.getItem(LS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter(isTheme) : [];
  } catch { return []; }
}

const emit = (): void => {
  try { globalThis.dispatchEvent?.(new Event(USER_THEMES_EVENT)); } catch { /* no window */ }
};

/** Every imported theme, newest first (IndexedDB and localStorage merged by id). */
export async function listUserDeckThemes(d: UserThemeDeps = {}): Promise<UserDeckTheme[]> {
  const { store, storage } = deps(d);
  const byId = new Map<string, UserDeckTheme>();
  for (const t of [...readStorage(storage), ...(await readStore(store))]) {
    const had = byId.get(t.id);
    if (!had || (t.createdAt ?? 0) >= (had.createdAt ?? 0)) byId.set(t.id, t);
  }
  return [...byId.values()].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/** Save (or replace, by id) one theme. Resolves with where it went; rejects when neither store took it. */
export async function saveUserDeckTheme(theme: UserDeckTheme, d: UserThemeDeps = {}): Promise<'indexeddb' | 'localstorage'> {
  const { store, storage } = deps(d);
  // only what a theme needs is kept (not the importer's notes)
  const clean: UserDeckTheme = {
    format: 'plota-deck-theme', version: 1, id: theme.id, name: theme.name, source: theme.source,
    createdAt: theme.createdAt, theme: theme.theme, colors: theme.colors, fonts: theme.fonts,
    slide: theme.slide, layouts: theme.layouts,
    ...(theme.templateId ? { templateId: theme.templateId } : {}), ...(theme.brand ? { brand: theme.brand } : {}),
  };
  let idbError: unknown;
  if (store) {
    try {
      const list = (await readStore(store)).filter((t) => t.id !== clean.id);
      await store.set(KEY, [clean, ...list]);
      // drop an older copy from the fallback so the two never disagree
      if (storage) {
        try {
          const rest = readStorage(storage).filter((t) => t.id !== clean.id);
          if (rest.length) storage.setItem(LS_KEY, JSON.stringify(rest)); else storage.removeItem(LS_KEY);
        } catch { /* best effort */ }
      }
      emit();
      return 'indexeddb';
    } catch (e) { idbError = e; }
  }
  if (storage) {
    try {
      const list = readStorage(storage).filter((t) => t.id !== clean.id);
      storage.setItem(LS_KEY, JSON.stringify([clean, ...list]));
      emit();
      return 'localstorage';
    } catch (e) {
      throw new Error(`could not save the template: ${(e as Error).message ?? e}${idbError ? ` (IndexedDB: ${(idbError as Error).message ?? idbError})` : ''}`);
    }
  }
  throw new Error(`could not save the template: ${idbError ? (idbError as Error).message ?? String(idbError) : 'this browser has no storage'}`);
}

export async function deleteUserDeckTheme(id: string, d: UserThemeDeps = {}): Promise<void> {
  const { store, storage } = deps(d);
  if (store) {
    try {
      const list = await readStore(store);
      if (list.some((t) => t.id === id)) await store.set(KEY, list.filter((t) => t.id !== id));
    } catch { /* fall through to the fallback */ }
  }
  if (storage) {
    try {
      const list = readStorage(storage);
      if (list.some((t) => t.id === id)) storage.setItem(LS_KEY, JSON.stringify(list.filter((t) => t.id !== id)));
    } catch { /* nothing more to do */ }
  }
  emit();
}

// ───────────────────────────────────────────── full templates and brand kits

const TPL_KEY = (id: string): string => `deck-template:${id}`;
const BRAND_KEY = 'brand-kits';

/**
 * Store a reproduced template (its pages can be megabytes, so IndexedDB only;
 * the light entry in the theme list points at it by `templateId`).
 */
export async function saveUserTemplate(file: DiagramFile, d: UserThemeDeps = {}): Promise<void> {
  const { store } = deps(d);
  if (!store) throw new Error('this browser has no IndexedDB: the template cannot be stored (export it as a file instead)');
  await store.set(TPL_KEY(file.id), file);
  emit();
}

export async function loadUserTemplate(id: string, d: UserThemeDeps = {}): Promise<DiagramFile | undefined> {
  const { store } = deps(d);
  if (!store) return undefined;
  try { return (await store.get<DiagramFile>(TPL_KEY(id))) ?? undefined; } catch { return undefined; }
}

export async function deleteUserTemplate(id: string, d: UserThemeDeps = {}): Promise<void> {
  const { store } = deps(d);
  if (store) { try { await store.delete(TPL_KEY(id)); } catch { /* best effort */ } }
}

const isKit = (v: unknown): v is BrandKit => !!v && typeof v === 'object' && (v as BrandKit).format === 'plota-brand-kit' && typeof (v as BrandKit).id === 'string';

/** Saved brand kits, newest first (IndexedDB, else localStorage). */
export async function listBrandKits(d: UserThemeDeps = {}): Promise<BrandKit[]> {
  const { store, storage } = deps(d);
  let list: unknown;
  if (store) { try { list = await store.get(BRAND_KEY); } catch { /* fall back */ } }
  if (!Array.isArray(list) && storage) { try { list = JSON.parse(storage.getItem(`plota.${BRAND_KEY}`) ?? '[]'); } catch { list = []; } }
  return Array.isArray(list) ? list.filter(isKit) : [];
}

export async function saveBrandKit(kit: BrandKit, d: UserThemeDeps = {}): Promise<void> {
  const { store, storage } = deps(d);
  const list = [kit, ...(await listBrandKits(d)).filter((k) => k.id !== kit.id)];
  if (store) {
    try { await store.set(BRAND_KEY, list); emit(); return; } catch { /* fall back */ }
  }
  if (!storage) throw new Error('this browser has no storage for brand kits');
  storage.setItem(`plota.${BRAND_KEY}`, JSON.stringify(list));
  emit();
}

export async function deleteBrandKit(id: string, d: UserThemeDeps = {}): Promise<void> {
  const { store, storage } = deps(d);
  const list = (await listBrandKits(d)).filter((k) => k.id !== id);
  if (store) { try { await store.set(BRAND_KEY, list); emit(); return; } catch { /* fall back */ } }
  if (storage) { try { storage.setItem(`plota.${BRAND_KEY}`, JSON.stringify(list)); } catch { /* nothing more */ } }
  emit();
}
