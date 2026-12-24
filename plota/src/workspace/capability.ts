/**
 * Can this page actually open a folder?
 *
 * This used to answer "no" for every `file://` page on the theory that a
 * double-clicked document is not a secure context. **Measured in Chromium
 * 1194, that is false.** On `file:///…/diagrammer.html`:
 *
 *   location.origin        "file://"   (a real origin, not opaque)
 *   isSecureContext        true
 *   showDirectoryPicker    function    → headed, the native folder dialog opens
 *   showSaveFilePicker     function    → headed, the native save dialog opens
 *
 * The control for that experiment is a sandboxed iframe, where the same call
 * rejects instantly with `SecurityError: Sandboxed documents aren't allowed to
 * show a file picker`. A `file://` page does not; it sits there with the dialog
 * up. So the picker is reachable from disk and the old refusal cost this user
 * the entire feature.
 *
 * What is still true, and is what this module now decides on:
 *
 *   1. The browser has to implement `showDirectoryPicker`. Chromium does;
 *      **Firefox and Safari do not**, and there is no polyfill — the API hands
 *      out real OS handles.
 *   2. The page has to be a secure context. `https://`, `http://localhost` and
 *      (in Chromium) `file://` are; plain `http://` on a LAN address is not.
 *
 * `file://` only comes back as its own reason when one of those two fails —
 * i.e. on a browser where serving the page really would fix it — because that
 * is the one repair the user can carry out.
 *
 * A browser can still refuse at the moment of the call. That is not knowable in
 * advance, so it is not decided here: the store records what the picker threw
 * and `withRuntimeBlock` folds it into the answer after the fact.
 */

export type WorkspaceMode = 'folder' | 'fallback';
export type WorkspaceReason = 'ok' | 'file-url' | 'insecure-context' | 'no-api' | 'blocked';

export interface WorkspaceEnv {
  hasDirectoryPicker: boolean;
  isSecureContext: boolean;
  /** `location.protocol`, e.g. `https:` or `file:` */
  protocol: string;
}

export interface WorkspaceCapability {
  mode: WorkspaceMode;
  reason: WorkspaceReason;
  /** one line, shown in the panel under the mode badge */
  message: string;
  /** true when the panel should print the "serve it over http" recipe */
  showServeRecipe: boolean;
}

/** The one-liner the panel offers to copy when only an http origin will do. */
export const SERVE_COMMAND = 'python3 -m http.server 8080';
export const SERVE_URL = 'http://localhost:8080/diagrammer.html';

const MESSAGES: Record<WorkspaceReason, string> = {
  'ok':
    'Folder workspace available — pick a folder and diagrams are saved into it as .json files. '
    + 'Save to file… writes one diagram to any path you choose and keeps writing there.',
  'file-url':
    'This browser does not allow folder access from a file:// page. '
    + 'Run the command below and open the http://localhost URL instead — same file, full folder workspace. '
    + 'Until then diagrams save to this browser’s library, and to files you download.',
  'insecure-context':
    'Folder access needs a secure context — https://, or http://localhost. This page is neither. '
    + 'Serve it with the command below, or use the download button.',
  'no-api':
    'This browser has no folder picker (Firefox and Safari do not implement one, and there is no polyfill: '
    + 'the API hands out real OS file handles). Diagrams save to this browser’s library, and to files you download.',
  'blocked':
    'This browser refused the folder picker when it was used. '
    + 'Serve the page with the command below and try again; until then diagrams save to this browser’s '
    + 'library, and to files you download.',
};

/** A serving recipe only helps when a different origin would actually fix it. */
const RECIPE: Record<WorkspaceReason, boolean> = {
  'ok': false, 'file-url': true, 'insecure-context': true, 'no-api': false, 'blocked': true,
};

const capabilityFor = (reason: WorkspaceReason): WorkspaceCapability => ({
  mode: reason === 'ok' ? 'folder' : 'fallback',
  reason,
  message: MESSAGES[reason],
  showServeRecipe: RECIPE[reason],
});

/** Decide, from an already-sampled environment, which mode the workspace runs in. */
export function detectWorkspaceCapability(env: WorkspaceEnv): WorkspaceCapability {
  if (env.hasDirectoryPicker && env.isSecureContext) return capabilityFor('ok');
  // Only now is "you opened this from a file" the useful answer: on this
  // browser the page really does need a different origin.
  if (env.protocol === 'file:') return capabilityFor('file-url');
  return capabilityFor(env.hasDirectoryPicker ? 'insecure-context' : 'no-api');
}

/**
 * Fold in a refusal the picker only revealed when it was called.
 *
 * A cancelled dialog is not a refusal, so callers must filter aborts out first
 * (see `isPickerAbort` in ./filePicker.ts); this takes the ones that are left.
 */
export function withRuntimeBlock(cap: WorkspaceCapability, blocked: boolean): WorkspaceCapability {
  return blocked ? capabilityFor('blocked') : cap;
}

/** Sample the real browser. */
export function readWorkspaceEnv(scope: typeof globalThis = globalThis): WorkspaceEnv {
  const loc = (scope as { location?: { protocol?: string } }).location;
  return {
    hasDirectoryPicker: typeof (scope as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function',
    isSecureContext: Boolean((scope as { isSecureContext?: boolean }).isSecureContext),
    protocol: loc?.protocol ?? '',
  };
}

export function browserWorkspaceCapability(scope: typeof globalThis = globalThis): WorkspaceCapability {
  return detectWorkspaceCapability(readWorkspaceEnv(scope));
}

/** Is a single named file reachable, even where a whole folder is not? */
export function hasFilePicker(scope: typeof globalThis = globalThis): boolean {
  const s = scope as { showSaveFilePicker?: unknown; isSecureContext?: boolean };
  return typeof s.showSaveFilePicker === 'function' && Boolean(s.isSecureContext);
}

export const MODE_LABEL: Record<WorkspaceMode, string> = {
  folder: 'Folder',
  fallback: 'Browser storage',
};
