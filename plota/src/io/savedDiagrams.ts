/**
 * The browser-storage diagram library.
 *
 * This is the *fallback* half of saving: `src/workspace` writes diagrams into a
 * folder the user picks, and falls back to this when the browser has no
 * `showDirectoryPicker` (Firefox, Safari) or the page is not a secure context
 * (anything opened from `file://`). It is per-browser and easy to lose, which
 * is why the workspace panel says so and pairs it with an explicit download.
 */
import type { DiagramFile } from '../engine/types';

const STORAGE_KEY = 'plota.saved-diagrams.v1';
const MAX_SAVED_DIAGRAMS = 20;
const MAX_STORAGE_CHARS = 2_000_000;

export const SAVED_DIAGRAMS_EVENT = 'plota:saved-diagrams-changed';

export interface SavedDiagramSummary {
  id: string;
  title: string;
  updatedAt: number;
  pageCount: number;
}

interface SavedDiagramRecord {
  id: string;
  title: string;
  updatedAt: number;
  file: DiagramFile;
}

const browserStorage = (): Storage => {
  if (!globalThis.localStorage) throw new Error('Browser storage is unavailable');
  return globalThis.localStorage;
};

const isDiagramFile = (value: unknown): value is DiagramFile => {
  if (!value || typeof value !== 'object') return false;
  const file = value as Partial<DiagramFile>;
  return typeof file.id === 'string' && file.version === 2 && typeof file.title === 'string' && Array.isArray(file.pages) && file.pages.length > 0;
};

const readRecords = (storage: Storage): SavedDiagramRecord[] => {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((record): record is SavedDiagramRecord => {
      if (!record || typeof record !== 'object') return false;
      const candidate = record as Partial<SavedDiagramRecord>;
      return typeof candidate.id === 'string'
        && typeof candidate.title === 'string'
        && typeof candidate.updatedAt === 'number'
        && isDiagramFile(candidate.file);
    });
  } catch {
    return [];
  }
};

const writeRecords = (storage: Storage, records: SavedDiagramRecord[]): void => {
  const value = JSON.stringify(records);
  if (value.length > MAX_STORAGE_CHARS) throw new Error('My diagrams storage limit reached. Export large diagrams as JSON and delete older browser saves.');
  storage.setItem(STORAGE_KEY, value);
};

export function listSavedDiagrams(storage: Storage = browserStorage()): SavedDiagramSummary[] {
  return readRecords(storage)
    .map(({ id, title, updatedAt, file }) => ({ id, title, updatedAt, pageCount: file.pages.length }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveDiagram(file: DiagramFile, storage: Storage = browserStorage(), updatedAt = Date.now()): SavedDiagramSummary {
  const records = readRecords(storage).filter((record) => record.id !== file.id);
  const record: SavedDiagramRecord = { id: file.id, title: file.title, updatedAt, file };
  writeRecords(storage, [record, ...records].slice(0, MAX_SAVED_DIAGRAMS));
  return { id: record.id, title: record.title, updatedAt, pageCount: file.pages.length };
}

export function loadSavedDiagram(id: string, storage: Storage = browserStorage()): DiagramFile | null {
  return readRecords(storage).find((record) => record.id === id)?.file ?? null;
}

export function deleteSavedDiagram(id: string, storage: Storage = browserStorage()): boolean {
  const records = readRecords(storage);
  const next = records.filter((record) => record.id !== id);
  if (next.length === records.length) return false;
  writeRecords(storage, next);
  return true;
}

export function emitSavedDiagramsChanged(): void {
  globalThis.dispatchEvent?.(new Event(SAVED_DIAGRAMS_EVENT));
}