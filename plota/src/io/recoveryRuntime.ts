/**
 * Wiring for `io/recovery.ts`: the debounced snapshot writer, the exit guard,
 * and the one-time offer to restore on start.
 *
 * Kept apart from the rules so the rules stay importable with no browser (see
 * that file's header). Nothing here decides anything; it only connects the
 * store, `window` and `localStorage` to the decisions made there.
 */
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import {
  RECOVERY_DELAY_MS, clearRecovery, clearRecoveryLarge, describeRecovery, newestRecovery,
  readRecovery, readRecoveryLarge, recoveryWorthOffering, shouldBlockExit, writeRecovery,
  writeRecoveryLarge,
} from './recovery';
import { docStore } from './docStore';

const storage = (): Storage | undefined => {
  try { return globalThis.localStorage ?? undefined; } catch { return undefined; }
};

const hasContent = (): boolean => {
  const d = useEditor.getState().doc;
  return Object.keys(d.nodes ?? {}).length > 0 || Object.keys(d.edges ?? {}).length > 0;
};

/** reported once per session: repeating it on every edit would be a nag */
let warnedTooBig = false;

/**
 * What the last snapshot was taken of. The store notifies on every pan, zoom
 * and selection change; once the document is dirty each of those used to
 * re-serialise the whole document (3.6 M characters for a 91-page deck) a
 * beat later. Documents are immutable, so "same references" is "same content".
 */
let lastSnap: { pages: unknown; doc: unknown } | null = null;

/** Too big for `localStorage` last time: go straight to IndexedDB. */
let largeFileId: string | null = null;

const warnUnprotected = (): void => {
  if (warnedTooBig) return;
  warnedTooBig = true;
  useUI.getState().notify(
    'This diagram could not be stored for crash recovery in this browser — save it to a folder '
    + 'or export it, because a crash would lose it.',
  );
};

/** Snapshot now. Used by the watcher and by the exit guard. */
export function snapshotNow(): void {
  if (!hasContent()) return;
  const st = useEditor.getState();
  if (!st.dirty) return;
  if (lastSnap && lastSnap.pages === st.pages && lastSnap.doc === st.doc) return;
  lastSnap = { pages: st.pages, doc: st.doc };
  const file = st.diagramFile();
  const at = Date.now();
  const outcome = largeFileId === file.id ? 'too-big' : writeRecovery(file, storage(), at);
  if (outcome === 'written') {
    // the small slot is current; a stale large snapshot must not outlive it
    void clearRecoveryLarge(docStore());
    return;
  }
  if (outcome === 'too-big') largeFileId = file.id;
  // too big for `localStorage`, or refused by it: IndexedDB has the room
  void writeRecoveryLarge(file, docStore(), at).then((large) => {
    if (large === 'written') { clearRecovery(storage()); return; }
    lastSnap = null; // try again on the next change
    warnUnprotected();
  });
}

let timer: ReturnType<typeof setTimeout> | null = null;

/**
 * Write a snapshot a beat after editing stops.
 *
 * Debounced rather than per-edit because a drag is hundreds of store updates
 * and each snapshot serialises the whole document; and trailing rather than
 * leading, so the snapshot is of where the user ended up.
 */
export function startRecoveryWatcher(): () => void {
  const off = useEditor.subscribe(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; snapshotNow(); }, RECOVERY_DELAY_MS);
  });
  return () => { if (timer) { clearTimeout(timer); timer = null; } off(); };
}

/**
 * Ask before closing with unsaved changes, and take a final snapshot on the
 * way out.
 *
 * The snapshot has to happen here too: the debounce may not have fired, and
 * `beforeunload` is the last synchronous moment the page gets. Browsers show
 * their own wording and ignore ours, so nothing is passed but the signal.
 */
export function installExitGuard(): () => void {
  const onBeforeUnload = (e: BeforeUnloadEvent): void => {
    const st = useEditor.getState();
    if (!shouldBlockExit(st.dirty, hasContent())) return;
    snapshotNow();
    e.preventDefault();
    // still required by Chrome and Safari for the prompt to appear at all
    e.returnValue = '';
  };
  // a tab moved to the background may never get `beforeunload` on mobile;
  // `pagehide` is the one that is actually delivered there
  const onPageHide = (): void => { snapshotNow(); };
  globalThis.addEventListener?.('beforeunload', onBeforeUnload);
  globalThis.addEventListener?.('pagehide', onPageHide);
  return () => {
    globalThis.removeEventListener?.('beforeunload', onBeforeUnload);
    globalThis.removeEventListener?.('pagehide', onPageHide);
  };
}

/**
 * Offer the last snapshot back, once, at start.
 *
 * Declining clears the slot: a prompt that returns every time the app opens is
 * a nag, and the user has answered it.
 */
export async function offerRecovery(): Promise<boolean> {
  if (typeof window !== 'undefined' && window.location.hash.startsWith('#d=')) {
    return false;
  }
  const store = storage();
  const large = docStore();
  const snap = newestRecovery(readRecovery(store), await readRecoveryLarge(large));
  if (!recoveryWorthOffering(snap, useEditor.getState().fileId.replace(/^file_/, ''), Date.now())) {
    return false;
  }
  const ui = useUI.getState();
  const restore = await ui.confirm(
    'Recover unsaved work',
    `“${snap!.title}” was not saved before the last session ended (${describeRecovery(snap!, Date.now())}). `
    + 'Open it? Choosing no discards it.',
    'Recover it',
  );
  if (!restore) { clearRecovery(store); void clearRecoveryLarge(large); return false; }
  useEditor.getState().loadFile(snap!.file);
  useEditor.setState({ dirty: true });
  clearRecovery(store);
  void clearRecoveryLarge(large);
  ui.notify(`Recovered “${snap!.title}” — save it to keep it.`);
  return true;
}

/** Start everything. Returns a teardown for tests. */
export function initRecovery(): () => void {
  const stopWatcher = startRecoveryWatcher();
  const stopGuard = installExitGuard();
  void offerRecovery();
  return () => { stopWatcher(); stopGuard(); };
}
