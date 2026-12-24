/**
 * Every read and write the workspace performs against a picked folder.
 *
 * Nothing in here touches `window`, the editor store or React: it takes a
 * `WsDirectoryHandle` (see ./types.ts) and does file things with it. The real
 * `FileSystemDirectoryHandle` satisfies that interface, and so does the fake in
 * `tests/workspaceFolder.test.mjs`, which is how collision handling, renaming
 * and the permission dance are tested without a browser.
 */
import type {
  PermissionMode, PermissionOutcome, WorkspaceEntry, WsDirectoryHandle, WsFileHandle,
} from './types.ts';
import { diagramFileName, isDiagramFileName, titleFromFileName, uniqueFileName } from './names.ts';

const isFile = (h: { kind: string }): h is WsFileHandle => h.kind === 'file';

/**
 * The permission state for a folder, asking the user only if we have to.
 *
 * A handle restored from IndexedDB after a browser restart comes back valid but
 * *unauthorised*: `queryPermission` says `prompt`, and only a user gesture can
 * turn that into `granted`. Call this from a click handler, never on load.
 */
export async function ensurePermission(
  dir: WsDirectoryHandle,
  mode: PermissionMode = 'readwrite',
  { request = true }: { request?: boolean } = {},
): Promise<PermissionOutcome> {
  try {
    const current = (await dir.queryPermission?.({ mode })) ?? 'granted';
    if (current === 'granted' || !request) return current;
    return (await dir.requestPermission?.({ mode })) ?? 'granted';
  } catch {
    // A handle whose folder was deleted or unmounted throws here rather than
    // answering; that is a denial as far as the caller is concerned.
    return 'denied';
  }
}

/** Every diagram file in the folder, newest first. Subfolders are ignored. */
export async function listWorkspace(dir: WsDirectoryHandle): Promise<WorkspaceEntry[]> {
  const out: WorkspaceEntry[] = [];
  for await (const handle of dir.values()) {
    if (!isFile(handle) || !isDiagramFileName(handle.name)) continue;
    let size = 0;
    let modified = 0;
    try {
      const f = await handle.getFile();
      size = f.size;
      modified = f.lastModified;
    } catch { /* listed but unreadable — still show it, with no metadata */ }
    out.push({ name: handle.name, title: titleFromFileName(handle.name), size, modified });
  }
  return out.sort((a, b) => (b.modified - a.modified) || a.name.localeCompare(b.name));
}

export async function readWorkspaceFile(dir: WsDirectoryHandle, name: string): Promise<string> {
  const handle = await dir.getFileHandle(name);
  return (await handle.getFile()).text();
}

export async function writeWorkspaceFile(
  dir: WsDirectoryHandle, name: string, text: string,
): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  try {
    await w.write(text);
  } finally {
    await w.close();
  }
}

export async function deleteWorkspaceFile(dir: WsDirectoryHandle, name: string): Promise<void> {
  await dir.removeEntry(name);
}

/** The names already in the folder — the input to every collision decision. */
export async function existingNames(dir: WsDirectoryHandle): Promise<string[]> {
  return (await listWorkspace(dir)).map((e) => e.name);
}

export interface SaveResult {
  name: string;
  /** true when a collision pushed the write to a different name than asked for */
  renamed: boolean;
}

/**
 * Write a document into the folder.
 *
 * `name` is "save over this file" — the file currently open, which must keep
 * its name however many times it is saved. Without it this is a Save As from a
 * title, and a clash with something already in the folder becomes `… 2.json`
 * rather than silently overwriting a stranger's work.
 */
export async function saveToFolder(
  dir: WsDirectoryHandle,
  text: string,
  { name, title, overwrite = false }: { name?: string; title?: string; overwrite?: boolean },
): Promise<SaveResult> {
  const wanted = name ?? diagramFileName(title ?? '');
  if (name && overwrite) {
    await writeWorkspaceFile(dir, wanted, text);
    return { name: wanted, renamed: false };
  }
  const free = uniqueFileName(wanted, await existingNames(dir), overwrite ? wanted : undefined);
  await writeWorkspaceFile(dir, free, text);
  return { name: free, renamed: free !== wanted };
}

/**
 * Rename a file in place. The File System Access API has no move, so this is a
 * read-write-delete; the delete only happens once the copy is safely written.
 */
export async function renameWorkspaceFile(
  dir: WsDirectoryHandle, from: string, toTitle: string,
): Promise<SaveResult> {
  const wanted = diagramFileName(toTitle);
  if (wanted.toLowerCase() === from.toLowerCase()) return { name: from, renamed: false };
  const free = uniqueFileName(wanted, await existingNames(dir), from);
  const text = await readWorkspaceFile(dir, from);
  await writeWorkspaceFile(dir, free, text);
  await deleteWorkspaceFile(dir, from);
  return { name: free, renamed: free !== wanted };
}
