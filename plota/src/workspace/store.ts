/**
 * The folder workspace, wired to the editor.
 *
 * Everything hard is somewhere else — filenames in `names.ts`, the capability
 * decision in `capability.ts`, the file operations in `folder.ts`, persistence
 * in `handleStore.ts` — so this module is only the state machine that joins
 * them to the document and says what happened.
 *
 * Two modes, decided once at startup and never guessed at again:
 *
 *   folder    a real directory handle. Save writes a .json file into it.
 *   fallback  Firefox, Safari, or any page that is not a secure context.
 *             The browser library (`src/io/savedDiagrams.ts`) plus explicit
 *             download / open-file. The panel says so in as many words.
 */
import { create } from 'zustand';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { diagramFileToJson, download, jsonToDiagramFile, pickFile } from '../io/serialize';
import { formatSize, refreshLibrary, saveToLibraryStore } from '../io/savedLibrary';
import {
  browserWorkspaceCapability, hasFilePicker, withRuntimeBlock, type WorkspaceCapability,
} from './capability.ts';
import {
  idbFileHandleStore, idbHandleStore, type FileHandleStore, type HandleStore,
} from './handleStore.ts';
import {
  deleteWorkspaceFile, ensurePermission, existingNames, listWorkspace, readWorkspaceFile,
  renameWorkspaceFile, saveToFolder, writeWorkspaceFile,
} from './folder.ts';
import {
  ensureFilePermission, isPickerAbort, pickDirectory, pickOpenFile, pickSaveFile,
  pickerErrorText, readFileHandle, writeFileHandle,
} from './filePicker.ts';
import { pageFiles } from './pages.ts';
import { diagramFileName, titleFromFileName } from './names.ts';
import type {
  PermissionOutcome, WorkspaceEntry, WsDirectoryHandle, WsFileHandle, WsPickerScope,
} from './types.ts';

const notify = (m: string): void => { useUI.getState().notify(m); };
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface WorkspaceState {
  capability: WorkspaceCapability;
  /** the picked folder, when there is one */
  dir: WsDirectoryHandle | null;
  folderName: string | null;
  permission: PermissionOutcome;
  entries: WorkspaceEntry[];
  /** filename of the document currently open from the folder */
  activeName: string | null;
  /** the single file "Save to file…" writes back to, when one has been chosen */
  fileHandle: WsFileHandle | null;
  fileHandleName: string | null;
  /** true once a picker refused for a reason that was not the user cancelling */
  pickerBlocked: boolean;
  busy: boolean;
  error: string | null;
  /** restore-from-IndexedDB has finished (successfully or not) */
  ready: boolean;
  autosave: boolean;
  lastSavedAt: number | null;

  restore(): Promise<void>;
  chooseFolder(): Promise<void>;
  grant(): Promise<boolean>;
  refresh(): Promise<void>;
  save(): Promise<boolean>;
  saveAs(title?: string): Promise<boolean>;
  open(name: string): Promise<boolean>;
  rename(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  disconnect(): Promise<void>;
  /** write to the chosen file, choosing one first if there is none */
  saveToFile(): Promise<boolean>;
  /** always ask for a path, then keep writing there */
  saveToFileAs(): Promise<boolean>;
  /** stop writing to the chosen file; the file on disk is untouched */
  detachFile(): Promise<void>;
  /** open a diagram through the file picker, keeping the handle so Save writes back */
  openFileHandle(): Promise<boolean>;
  /** one .json per page, into the workspace folder or one picked for the purpose */
  savePagesToFolder(): Promise<boolean>;
  setAutosave(on: boolean): void;
  /** fallback mode: write the document out as a downloaded .json */
  downloadDocument(): void;
  /** fallback mode: read a .json back in from the file chooser */
  openFromDisk(): Promise<boolean>;
  saveToBrowser(): Promise<boolean>;
}

let handles: HandleStore | null = null;
const store = (): HandleStore => (handles ??= idbHandleStore());
/** Swappable for tests and for a browser with IndexedDB switched off. */
export function setHandleStore(s: HandleStore | null): void { handles = s; }

let fileHandles: FileHandleStore | null = null;
const fileStore = (): FileHandleStore => (fileHandles ??= idbFileHandleStore());
export function setFileHandleStore(s: FileHandleStore | null): void { fileHandles = s; }

/** The picker functions, swappable so tests never need a real browser. */
let pickers: WsPickerScope = globalThis as WsPickerScope;
export function setPickerScope(s: WsPickerScope): void { pickers = s; }

/**
 * A picker threw. A cancelled dialog is not news; anything else means the
 * browser refused, and the panel has to change what it claims it can do.
 */
/** What the environment said before any picker was actually tried. */
const baseCapability: WorkspaceCapability = browserWorkspaceCapability();

function recordPickerFailure(err: unknown, set: (p: Partial<WorkspaceState>) => void): boolean {
  if (isPickerAbort(err)) return false;
  set({ pickerBlocked: true, capability: withRuntimeBlock(baseCapability, true), error: pickerErrorText(err) });
  return true;
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  capability: baseCapability,
  dir: null,
  folderName: null,
  permission: 'prompt',
  entries: [],
  activeName: null,
  fileHandle: null,
  fileHandleName: null,
  pickerBlocked: false,
  busy: false,
  error: null,
  ready: false,
  autosave: false,
  lastSavedAt: null,

  async restore() {
    // The file handle is worth restoring even where a whole folder is not:
    // "Save to file…" is the fallback path's entire point.
    try {
      const fh = await fileStore().load();
      // Never requests: re-granting needs a click, and a permission prompt on
      // page load is hostile. The panel shows a Reconnect button instead.
      if (fh) set({ fileHandle: fh, fileHandleName: fh.name });
    } catch { /* a lost handle is not a broken app */ }
    if (get().capability.mode !== 'folder') { set({ ready: true }); return; }
    try {
      const dir = await store().load();
      if (!dir) { set({ ready: true }); return; }
      // Deliberately does not request: re-granting needs a user gesture, and
      // a permission prompt nobody asked for on page load is hostile.
      const permission = await ensurePermission(dir, 'readwrite', { request: false });
      set({ dir, folderName: dir.name, permission, ready: true });
      if (permission === 'granted') {
        await get().refresh();
        const known = recallName(useEditor.getState().fileId, get().entries);
        if (known && !get().activeName) set({ activeName: known });
      }
    } catch (err) {
      set({ ready: true, error: message(err) });
    }
  },

  async chooseFolder() {
    if (!pickers.showDirectoryPicker) { notify(get().capability.message); return; }
    try {
      set({ busy: true, error: null });
      const dir = await pickDirectory(pickers);
      const permission = await ensurePermission(dir, 'readwrite');
      await store().save(dir);
      // Reaching a real handle disproves any earlier refusal — clear it rather
      // than leaving the panel apologising for something that just worked.
      set({ dir, folderName: dir.name, permission, activeName: null, pickerBlocked: false, capability: baseCapability });
      if (permission === 'granted') await get().refresh();
      notify(`Workspace folder: ${dir.name}`);
    } catch (err) {
      // the user closing the picker is not an error worth shouting about
      if (recordPickerFailure(err, set)) notify(`The browser refused the folder picker — ${pickerErrorText(err)}`);
    } finally {
      set({ busy: false });
    }
  },

  async grant() {
    const { dir } = get();
    if (!dir) return false;
    const permission = await ensurePermission(dir, 'readwrite');
    set({ permission });
    if (permission === 'granted') { await get().refresh(); return true; }
    notify(`“${dir.name}” is not accessible until you allow it.`);
    return false;
  },

  async refresh() {
    const { dir } = get();
    if (!dir) return;
    try {
      set({ busy: true });
      set({ entries: await listWorkspace(dir), error: null });
    } catch (err) {
      set({ error: message(err) });
    } finally {
      set({ busy: false });
    }
  },

  async save() {
    const { dir, activeName, permission } = get();
    if (!dir) return get().fileHandle ? get().saveToFile() : get().saveToBrowser();
    if (permission !== 'granted' && !(await get().grant())) return false;
    const file = useEditor.getState().diagramFile();
    // after a reload: the file this diagram was saved as, rather than a new one
    const target = activeName ?? recallName(useEditor.getState().fileId, get().entries);
    try {
      set({ busy: true });
      const res = await saveToFolder(dir, diagramFileToJson(file), {
        name: target ?? undefined, title: file.title, overwrite: Boolean(target),
      });
      useEditor.setState({ dirty: false });
      rememberName(useEditor.getState().fileId, res.name);
      set({ activeName: res.name, lastSavedAt: Date.now(), error: null });
      await get().refresh();
      notify(`Saved ${res.name} in ${dir.name}`);
      return true;
    } catch (err) {
      set({ error: message(err), autosave: false });
      notify(`Save failed: ${message(err)}`);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async saveAs(title) {
    const { dir } = get();
    const current = useEditor.getState().diagramFile().title;
    const answer = title ?? await useUI.getState().prompt(
      'Save diagram as', dir ? `File name in “${dir.name}”` : 'Diagram name', current,
    );
    if (answer === null) return false;
    const name = String(answer).trim() || current;
    if (name !== current) useEditor.getState().setTitle(name);
    if (!dir) return hasFilePicker() ? get().saveToFileAs() : get().saveToBrowser();
    set({ activeName: null });
    return get().save();
  },

  async open(name) {
    const { dir } = get();
    if (!dir) return false;
    const editor = useEditor.getState();
    if (editor.dirty && !(await useUI.getState().confirm(
      'Open diagram',
      `Discard unsaved changes in “${editor.doc.title}” and open “${titleFromFileName(name)}”?`,
      'Open',
    ))) return false;
    try {
      set({ busy: true });
      const parsed = jsonToDiagramFile(await readWorkspaceFile(dir, name));
      if (!parsed.ok) throw new Error(parsed.error);
      useEditor.getState().loadFile(parsed.file);
      rememberName(useEditor.getState().fileId, name);
      set({ activeName: name, error: null });
      notify(`Opened ${name} from ${dir.name}`);
      return true;
    } catch (err) {
      set({ error: message(err) });
      notify(`Could not open ${name}: ${message(err)}`);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async rename(name) {
    const { dir } = get();
    if (!dir) return;
    const answer = await useUI.getState().prompt('Rename diagram', 'New name', titleFromFileName(name));
    if (answer === null) return;
    const wanted = String(answer).trim();
    if (!wanted) return;
    try {
      set({ busy: true });
      const res = await renameWorkspaceFile(dir, name, wanted);
      if (get().activeName === name) set({ activeName: res.name });
      await get().refresh();
      notify(res.renamed
        ? `Renamed to ${res.name} — “${diagramFileName(wanted)}” was taken`
        : `Renamed to ${res.name}`);
    } catch (err) {
      set({ error: message(err) });
      notify(`Rename failed: ${message(err)}`);
    } finally {
      set({ busy: false });
    }
  },

  async remove(name) {
    const { dir } = get();
    if (!dir) return;
    if (!(await useUI.getState().confirm(
      'Delete diagram',
      `Delete “${name}” from the folder “${dir.name}”? This deletes the file on disk.`,
      'Delete',
    ))) return;
    try {
      set({ busy: true });
      await deleteWorkspaceFile(dir, name);
      if (get().activeName === name) set({ activeName: null });
      await get().refresh();
      notify(`Deleted ${name}`);
    } catch (err) {
      set({ error: message(err) });
      notify(`Delete failed: ${message(err)}`);
    } finally {
      set({ busy: false });
    }
  },

  async disconnect() {
    await store().clear();
    set({ dir: null, folderName: null, entries: [], activeName: null, autosave: false, permission: 'prompt' });
    notify('Workspace folder disconnected. The files on disk are untouched.');
  },

  async saveToFile() {
    const existing = get().fileHandle;
    if (!existing) return get().saveToFileAs();
    if ((await ensureFilePermission(existing)) !== 'granted') {
      notify(`“${existing.name}” is not writable until you allow it. Save to file… picks it again.`);
      return false;
    }
    const file = useEditor.getState().diagramFile();
    try {
      set({ busy: true });
      await writeFileHandle(existing, diagramFileToJson(file));
      useEditor.setState({ dirty: false });
      set({ lastSavedAt: Date.now(), error: null });
      notify(`Saved ${existing.name}`);
      return true;
    } catch (err) {
      set({ error: message(err) });
      notify(`Save failed: ${message(err)}`);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async saveToFileAs() {
    if (!pickers.showSaveFilePicker) {
      notify('This browser has no file picker — use Download .json instead.');
      get().downloadDocument();
      return false;
    }
    const file = useEditor.getState().diagramFile();
    try {
      set({ busy: true, error: null });
      const handle = await pickSaveFile(pickers, file.title);
      await writeFileHandle(handle, diagramFileToJson(file));
      await fileStore().save(handle);
      useEditor.setState({ dirty: false });
      // A working picker disproves any recorded refusal.
      set({
        fileHandle: handle, fileHandleName: handle.name, lastSavedAt: Date.now(),
        pickerBlocked: false, capability: baseCapability,
      });
      notify(`Saved ${handle.name} — Save now writes straight back to it.`);
      return true;
    } catch (err) {
      if (recordPickerFailure(err, set)) {
        notify(`The browser refused the file picker — ${pickerErrorText(err)}. Use Download .json instead.`);
      }
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async detachFile() {
    await fileStore().clear();
    set({ fileHandle: null, fileHandleName: null });
    notify('Stopped saving to that file. The file on disk is untouched.');
  },

  async openFileHandle() {
    if (!pickers.showOpenFilePicker) return get().openFromDisk();
    const editor = useEditor.getState();
    if (editor.dirty && !(await useUI.getState().confirm(
      'Open diagram', `Discard unsaved changes in “${editor.doc.title}” and open another file?`, 'Open',
    ))) return false;
    try {
      set({ busy: true, error: null });
      const handle = await pickOpenFile(pickers);
      const parsed = jsonToDiagramFile(await readFileHandle(handle));
      if (!parsed.ok) throw new Error(parsed.error);
      useEditor.getState().loadFile(parsed.file);
      await fileStore().save(handle);
      set({ fileHandle: handle, fileHandleName: handle.name, activeName: null });
      notify(`Opened ${handle.name} — Save writes back to it.`);
      return true;
    } catch (err) {
      // A picker the browser refuses is worth falling back from, not failing on.
      if (recordPickerFailure(err, set)) return get().openFromDisk();
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async savePagesToFolder() {
    const file = useEditor.getState().diagramFile();
    let dir = get().dir;
    if (!dir) {
      if (!pickers.showDirectoryPicker) {
        notify('This browser cannot pick a folder — Download .json saves the whole document as one file.');
        return false;
      }
      try {
        dir = await pickDirectory(pickers);
      } catch (err) {
        if (recordPickerFailure(err, set)) notify(`The browser refused the folder picker — ${pickerErrorText(err)}`);
        return false;
      }
    }
    if ((await ensurePermission(dir, 'readwrite')) !== 'granted') {
      notify(`“${dir.name}” is not writable until you allow it.`);
      return false;
    }
    try {
      set({ busy: true, error: null });
      // Names are reserved against what is already in the folder, so an export
      // never quietly lands on top of somebody else's file.
      const files = pageFiles(file, await existingNames(dir));
      for (const p of files) await writeWorkspaceFile(dir, p.name, diagramFileToJson(p.file));
      if (get().dir === dir) await get().refresh();
      set({ lastSavedAt: Date.now() });
      notify(`Wrote ${files.length} file${files.length === 1 ? '' : 's'} into ${dir.name}`);
      return true;
    } catch (err) {
      set({ error: message(err) });
      notify(`Saving pages failed: ${message(err)}`);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  setAutosave(on) {
    if (on && !get().dir && !get().fileHandle) {
      notify('Autosave needs a workspace folder or a file chosen with Save to file….');
      return;
    }
    set({ autosave: on });
    notify(on
      ? 'Autosave on — the open file is written a few seconds after you stop editing.'
      : 'Autosave off.');
  },

  downloadDocument() {
    const file = useEditor.getState().diagramFile();
    download(diagramFileName(file.title), diagramFileToJson(file), 'application/json;charset=utf-8');
    useEditor.setState({ dirty: false });
    notify(`Downloaded ${diagramFileName(file.title)}`);
  },

  async openFromDisk() {
    try {
      const text = await pickFile('.json,application/json');
      const parsed = jsonToDiagramFile(text);
      if (!parsed.ok) throw new Error(parsed.error);
      useEditor.getState().loadFile(parsed.file);
      notify(`Opened “${parsed.file.title}”`);
      return true;
    } catch (err) {
      const m = message(err);
      if (m !== 'cancelled' && m !== 'no file chosen') notify(`Could not open the file: ${m}`);
      return false;
    }
  },

  async saveToBrowser() {
    const before = useEditor.getState();
    const file = before.diagramFile();
    try {
      const r = await saveToLibraryStore(file);
      const after = useEditor.getState();
      // an edit made while the write was in flight is not in what was saved
      if (after.pages === before.pages && after.doc === before.doc) useEditor.setState({ dirty: false });
      set({ lastSavedAt: Date.now() });
      void refreshLibrary();
      notify(`Saved “${file.title}” to this browser’s library`
        + (r.where === 'localstorage' ? ' (local storage fallback)' : '')
        + (file.pages.length > 20 ? ` · ${file.pages.length} pages, ${formatSize(r.size)}` : ''));
      return true;
    } catch (err) {
      useUI.getState().notifyAction(`Save failed: ${message(err)}`, 'Download JSON', () => get().downloadDocument(), 20000);
      return false;
    }
  },
}));

// ───────────────────────────────────────────── which file a diagram lives in
/**
 * The folder file each diagram was last saved to or opened from, by the
 * editor's file id, kept across reloads. `activeName` lives only in memory, so
 * after a refresh every Save wrote a new "Diagram 1", "Diagram 2", … beside the
 * one already there. Per browser; a missing or blocked store simply forgets.
 */
const NAMES_KEY = 'plota.workspace.fileNames';
function readNames(): Record<string, string> {
  try { return JSON.parse(globalThis.localStorage?.getItem(NAMES_KEY) ?? '{}') ?? {}; } catch { return {}; }
}
function rememberName(fileId: string | undefined, name: string): void {
  if (!fileId) return;
  try {
    const all = readNames();
    all[fileId] = name;
    globalThis.localStorage?.setItem(NAMES_KEY, JSON.stringify(all));
  } catch { /* storage refused: the next save asks again */ }
}
/** The file this diagram was saved as, if it is still in the folder. */
export function recallName(fileId: string | undefined, entries: readonly { name: string }[]): string | null {
  if (!fileId) return null;
  const name = readNames()[fileId];
  return name && entries.some((e) => e.name === name) ? name : null;
}

// ───────────────────────────────────────────── autosave
/**
 * Explicit and interruptible, by design: off unless switched on, only ever
 * writes the file that is already open, waits until editing stops, and turns
 * itself off the moment a write fails rather than retrying into a loop.
 */
export const AUTOSAVE_DELAY_MS = 2500;

let timer: ReturnType<typeof setTimeout> | null = null;

export function cancelAutosave(): void {
  if (timer) { clearTimeout(timer); timer = null; }
}

/** Should a change trigger an autosave right now? Pure, so it can be tested. */
export function autosaveArmed(
  s: Pick<WorkspaceState, 'autosave' | 'dir' | 'activeName' | 'busy' | 'permission' | 'fileHandle'>,
  dirty: boolean,
): boolean {
  if (!s.autosave || !dirty || s.busy) return false;
  // Two destinations qualify, and each needs its own target to already exist:
  // a folder needs the file that is open in it, a handle needs no more than itself.
  if (s.dir && s.activeName) return s.permission === 'granted';
  return Boolean(s.fileHandle);
}

export function startAutosaveWatcher(): () => void {
  const check = (): void => {
    const s = useWorkspace.getState();
    if (!autosaveArmed(s, useEditor.getState().dirty)) { cancelAutosave(); return; }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const now = useWorkspace.getState();
      if (autosaveArmed(now, useEditor.getState().dirty)) void now.save();
    }, AUTOSAVE_DELAY_MS);
  };
  const offEditor = useEditor.subscribe(check);
  const offWorkspace = useWorkspace.subscribe(check);
  return () => { cancelAutosave(); offEditor(); offWorkspace(); };
}

/** Filename shown in the status line, or the untitled placeholder. */
export const activeLabel = (s: WorkspaceState): string =>
  s.activeName ?? s.fileHandleName ?? `${useEditor.getState().doc.title} (not saved yet)`;
