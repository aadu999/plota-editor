/**
 * Crash and close recovery — the autosave that does not need a file.
 *
 * `src/workspace` already autosaves, but only into a file the user has already
 * picked, and only once they switch it on: `autosaveArmed` requires either a
 * granted directory permission with a filename, or a file handle. That covers
 * the user who has set up a workspace and nobody else. Someone who opened the
 * app, drew for an hour and closed the tab had no autosave of any kind and no
 * warning — the work was simply gone.
 *
 * This is the other half, and it is deliberately the opposite in every way:
 * always on, needs no permission, no picker and no secure context, and writes
 * to browser storage rather than to the user's disk. It is a *recovery*
 * snapshot, not a save — exactly one slot, overwritten continuously, offered
 * back once on the next start and then cleared. It never replaces saving, and
 * the UI says so.
 *
 * Everything that decides anything here is pure and takes its storage and its
 * clock as arguments, so the rules are unit-testable with no browser.
 */
import { resolveFileAssets, stringifyWithAssets } from './assetStore.ts';
import type { DiagramFile } from '../engine/types';
import type { DocStore } from './docStore';

/** One slot. A history of crash snapshots is a file manager, not a safety net. */
export const RECOVERY_KEY = 'plota.recovery.v1';

/**
 * Above this, a snapshot is not written to `localStorage`; it goes to
 * IndexedDB instead (`writeRecoveryLarge`).
 *
 * `localStorage` is a per-origin budget of about 5 MB shared with the diagram
 * library (`savedDiagrams.ts`, itself capped at 2 MB). A document with embedded
 * images passes that easily, and a failed `setItem` can evict nothing and throw
 * mid-write, so the size is checked *before* the write rather than caught
 * after. A diagram too big for the slot is reported once, honestly, rather than
 * silently going unprotected.
 */
export const MAX_RECOVERY_CHARS = 2_000_000;

/** How long after the last edit the snapshot is written. */
export const RECOVERY_DELAY_MS = 1200;

/**
 * How stale a snapshot may be and still be offered.
 *
 * A month-old snapshot from a browser the user forgot about is noise, and
 * offering it invites restoring over newer work.
 */
export const RECOVERY_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export interface RecoverySnapshot {
  /** the document id, so a snapshot of what is already open is not offered */
  id: string;
  title: string;
  /** epoch ms of the write */
  at: number;
  /** page count, so the prompt can describe it without parsing the file */
  pages: number;
  file: DiagramFile;
}

export type WriteOutcome = 'written' | 'too-big' | 'unavailable';

const isFile = (v: unknown): v is DiagramFile => {
  if (!v || typeof v !== 'object') return false;
  const f = v as Partial<DiagramFile>;
  return typeof f.id === 'string' && f.version === 2 && typeof f.title === 'string'
    && Array.isArray(f.pages) && f.pages.length > 0;
};

/** Validate whatever came out of storage. Anything odd is treated as absent. */
export function parseRecovery(raw: string | null): RecoverySnapshot | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    resolveFileAssets(v as Record<string, unknown>);
    const s = v as Partial<RecoverySnapshot>;
    if (typeof s.id !== 'string' || typeof s.at !== 'number' || !isFile(s.file)) return null;
    return {
      id: s.id,
      title: typeof s.title === 'string' ? s.title : s.file.title,
      at: s.at,
      pages: typeof s.pages === 'number' ? s.pages : s.file.pages.length,
      file: s.file,
    };
  } catch {
    return null;
  }
}

/** Write one snapshot, replacing any previous one. Never throws. */
export function writeRecovery(file: DiagramFile, storage: Storage | undefined, at: number): WriteOutcome {
  if (!storage) return 'unavailable';
  const snap: RecoverySnapshot = { id: file.id, title: file.title, at, pages: file.pages.length, file };
  let text: string;
  try {
    text = stringifyWithAssets(snap as unknown as Record<string, unknown>);
  } catch {
    return 'unavailable';
  }
  if (text.length > MAX_RECOVERY_CHARS) return 'too-big';
  try {
    storage.setItem(RECOVERY_KEY, text);
    return 'written';
  } catch {
    // quota, private mode, storage disabled by policy — all the same to us
    return 'unavailable';
  }
}

export function readRecovery(storage: Storage | undefined): RecoverySnapshot | null {
  if (!storage) return null;
  try {
    return parseRecovery(storage.getItem(RECOVERY_KEY));
  } catch {
    return null;
  }
}

export function clearRecovery(storage: Storage | undefined): void {
  try { storage?.removeItem(RECOVERY_KEY); } catch { /* nothing to do */ }
}

// ───────────────────────────────────────────── the large slot (IndexedDB)
/**
 * The same one slot, in IndexedDB, for snapshots `localStorage` cannot hold:
 * a 91-page deck with images is 3.6 M characters, past both our 2 MB cap and
 * the ~5 MB origin budget, and used to get no crash protection at all — just
 * a toast saying so. Same JSON text and the same validation, so a snapshot
 * read from either slot is indistinguishable.
 */
export const RECOVERY_STORE_KEY = 'recovery:v1';

export async function writeRecoveryLarge(
  file: DiagramFile, store: DocStore | null | undefined, at: number,
): Promise<WriteOutcome> {
  if (!store) return 'unavailable';
  let text: string;
  try {
    text = stringifyWithAssets({ id: file.id, title: file.title, at, pages: file.pages.length, file } satisfies RecoverySnapshot as unknown as Record<string, unknown>);
  } catch {
    return 'unavailable';
  }
  try {
    await store.set(RECOVERY_STORE_KEY, text);
    return 'written';
  } catch {
    return 'unavailable';
  }
}

export async function readRecoveryLarge(store: DocStore | null | undefined): Promise<RecoverySnapshot | null> {
  if (!store) return null;
  try {
    const raw = await store.get<unknown>(RECOVERY_STORE_KEY);
    return typeof raw === 'string' ? parseRecovery(raw) : null;
  } catch {
    return null;
  }
}

export async function clearRecoveryLarge(store: DocStore | null | undefined): Promise<void> {
  try { await store?.delete(RECOVERY_STORE_KEY); } catch { /* nothing to do */ }
}

/** Of a snapshot from each slot, the one written last. */
export function newestRecovery(
  a: RecoverySnapshot | null, b: RecoverySnapshot | null,
): RecoverySnapshot | null {
  if (!a) return b;
  if (!b) return a;
  return b.at > a.at ? b : a;
}

/**
 * Should this snapshot be offered back?
 *
 * The three noes, each one a way of doing harm rather than good:
 *   - it is the document already open, so restoring it would achieve nothing
 *     and the prompt would look like a bug;
 *   - it is older than `RECOVERY_MAX_AGE_MS`, so it is a forgotten session
 *     rather than an interrupted one;
 *   - a snapshot dated in the future (a clock change, a shared browser) is not
 *     trusted, because "newer than what you have" is the only claim this
 *     feature makes and it cannot make it here.
 */
export function recoveryWorthOffering(
  snap: RecoverySnapshot | null,
  currentFileId: string,
  now: number,
): boolean {
  if (!snap) return false;
  if (snap.id === currentFileId) return false;
  const age = now - snap.at;
  if (age < 0) return false;
  return age <= RECOVERY_MAX_AGE_MS;
}

/** "3 pages · 4 minutes ago" — the line the restore prompt shows. */
export function describeRecovery(snap: RecoverySnapshot, now: number): string {
  // floor, not round: 30 seconds ago is "less than a minute", and a snapshot
  // must never sound older than it is when the user is deciding whether to
  // trust it over what is on screen
  const mins = Math.max(0, Math.floor((now - snap.at) / 60000));
  const when = mins < 1 ? 'less than a minute ago'
    : mins < 60 ? `${mins} minute${mins === 1 ? '' : 's'} ago`
      : mins < 60 * 24 ? `${Math.floor(mins / 60)} hour${Math.floor(mins / 60) === 1 ? '' : 's'} ago`
        : `${Math.floor(mins / (60 * 24))} day${Math.floor(mins / (60 * 24)) === 1 ? '' : 's'} ago`;
  const pages = `${snap.pages} page${snap.pages === 1 ? '' : 's'}`;
  return `${pages} · ${when}`;
}

/**
 * Whether closing the tab should be interrupted.
 *
 * Only unsaved changes justify it. A browser will not show custom text and
 * some ignore the prompt entirely after a page with no interaction, so this
 * stays a last line of defence behind the snapshot above — the snapshot is
 * what actually saves the work; the prompt only gives the user the chance to
 * save it properly.
 */
export function shouldBlockExit(dirty: boolean, hasContent: boolean): boolean {
  return dirty && hasContent;
}
