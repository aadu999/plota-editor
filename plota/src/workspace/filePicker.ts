/**
 * Saving one diagram to one path the user chose — the half of "save to a
 * directory" that needs no directory.
 *
 * `showSaveFilePicker` gives back a `FileSystemFileHandle` for a path the user
 * named in the OS dialog. Keep that handle and every later save writes straight
 * back to that file: no download bar, no `diagram (3).json` piling up in
 * ~/Downloads, and the file is wherever they said. Measured to open in Chromium
 * from a `file://` page as well as over http, which is why this exists — it is
 * the shortest route from "double-clicked an HTML file" to "my diagram is in my
 * project folder".
 *
 * Everything here takes its pickers as an argument, so `tests/workspaceSave.test.mjs`
 * drives the whole flow with plain objects.
 */
import type {
  PermissionOutcome, WsDirectoryHandle, WsFileHandle, WsPickerScope, WsSavePickerOptions,
} from './types.ts';
import { diagramFileName } from './names.ts';

export const DIAGRAM_PICKER_TYPES = [{
  description: 'Diagram (.json)',
  accept: { 'application/json': ['.json'] },
}];

/**
 * Did the user just close the dialog?
 *
 * This is the single most important distinction in the module: an `AbortError`
 * means "changed my mind" and must stay silent, while anything else —
 * `SecurityError`, `NotAllowedError` — means the browser refused and the panel
 * has to say so and offer the repair. Chromium words a cancel as `AbortError`;
 * a genuine refusal from a sandboxed document is `SecurityError`.
 */
export function isPickerAbort(err: unknown): boolean {
  const name = (err as { name?: unknown })?.name;
  if (name === 'AbortError') return true;
  // `NotAllowedError: User activation is required` is a refusal, not a cancel,
  // so only an explicit abort in the message counts here.
  return /\babort(ed)?\b/i.test(err instanceof Error ? err.message : String(err ?? ''));
}

export const pickerErrorText = (err: unknown): string =>
  err instanceof Error ? `${err.name}: ${err.message}` : String(err);

/** Permission for a *file* handle, asking only when we must. Same dance as folders. */
export async function ensureFilePermission(
  handle: WsFileHandle, { request = true }: { request?: boolean } = {},
): Promise<PermissionOutcome> {
  try {
    const current = (await handle.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
    if (current === 'granted' || !request) return current;
    return (await handle.requestPermission?.({ mode: 'readwrite' })) ?? 'granted';
  } catch {
    // a handle whose file was deleted or whose disk was unmounted throws here
    return 'denied';
  }
}

/** Ask for a path. Rejects with the raw error so the caller can tell cancel from refusal. */
export function pickSaveFile(
  scope: WsPickerScope, title: string, options: WsSavePickerOptions = {},
): Promise<WsFileHandle> {
  const pick = scope.showSaveFilePicker;
  if (!pick) return Promise.reject(new Error('This browser has no file picker.'));
  return pick({
    suggestedName: diagramFileName(title),
    types: DIAGRAM_PICKER_TYPES,
    // `id` makes Chromium reopen in the folder used last time, which is what
    // turns "save to a directory" into a one-time decision.
    id: 'diagrammer-file',
    startIn: 'documents',
    ...options,
  });
}

export async function pickOpenFile(scope: WsPickerScope): Promise<WsFileHandle> {
  const pick = scope.showOpenFilePicker;
  if (!pick) return Promise.reject(new Error('This browser has no file picker.'));
  const [handle] = await pick({ types: DIAGRAM_PICKER_TYPES, id: 'diagrammer-file', startIn: 'documents' });
  if (!handle) throw new Error('no file chosen');
  return handle;
}

export function pickDirectory(scope: WsPickerScope): Promise<WsDirectoryHandle> {
  const pick = scope.showDirectoryPicker;
  if (!pick) return Promise.reject(new Error('This browser has no folder picker.'));
  return pick({ id: 'diagrammer-workspace', mode: 'readwrite', startIn: 'documents' });
}

/** Overwrite the whole file. `createWritable` truncates, so a shorter document leaves no tail. */
export async function writeFileHandle(handle: WsFileHandle, text: string): Promise<void> {
  const w = await handle.createWritable();
  try {
    await w.write(text);
  } finally {
    // closing is what commits the swap file; skipping it on error would leave
    // the original intact, which is the outcome we want anyway
    await w.close();
  }
}

export const readFileHandle = async (handle: WsFileHandle): Promise<string> =>
  (await handle.getFile()).text();
