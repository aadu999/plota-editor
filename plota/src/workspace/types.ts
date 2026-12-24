/**
 * The slice of the File System Access API this feature actually uses.
 *
 * The real `FileSystemDirectoryHandle` satisfies these interfaces structurally,
 * so nothing has to be adapted at runtime — but declaring them here means every
 * operation in `folder.ts` can be driven by a plain object in a unit test. The
 * browser API itself is unreachable from `node --test`; the *logic* built on it
 * does not have to be.
 */

export type PermissionMode = 'read' | 'readwrite';
export type PermissionOutcome = 'granted' | 'denied' | 'prompt';

export interface WsWritable {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

export interface WsFile {
  text(): Promise<string>;
  readonly lastModified: number;
  readonly size: number;
}

export interface WsFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<WsFile>;
  createWritable(): Promise<WsWritable>;
  /** A handle restored from IndexedDB needs re-granting, exactly like a folder. */
  queryPermission?(descriptor: { mode: PermissionMode }): Promise<PermissionOutcome>;
  requestPermission?(descriptor: { mode: PermissionMode }): Promise<PermissionOutcome>;
}

/** One entry of `showSaveFilePicker`'s `types` option. */
export interface WsFilePickerType {
  description: string;
  accept: Record<string, string[]>;
}

export interface WsSavePickerOptions {
  suggestedName?: string;
  types?: WsFilePickerType[];
  id?: string;
  startIn?: string;
}

/**
 * The two window functions this feature calls. Injected rather than read off
 * `globalThis` so a test can supply them; the real ones satisfy it structurally.
 */
export interface WsPickerScope {
  showSaveFilePicker?(options?: WsSavePickerOptions): Promise<WsFileHandle>;
  showOpenFilePicker?(options?: WsSavePickerOptions & { multiple?: boolean }): Promise<WsFileHandle[]>;
  showDirectoryPicker?(options?: { id?: string; mode?: PermissionMode; startIn?: string }): Promise<WsDirectoryHandle>;
}

export interface WsDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  values(): AsyncIterable<WsFileHandle | WsDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<WsFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  queryPermission?(descriptor: { mode: PermissionMode }): Promise<PermissionOutcome>;
  requestPermission?(descriptor: { mode: PermissionMode }): Promise<PermissionOutcome>;
}

/** One diagram file as the workspace list shows it. */
export interface WorkspaceEntry {
  /** the filename on disk, including the extension */
  name: string;
  /** the filename without its extension — what the list shows */
  title: string;
  size: number;
  modified: number;
}
