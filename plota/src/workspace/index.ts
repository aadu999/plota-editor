/**
 * Registration for the folder workspace.
 *
 * Everything reaches the app through `src/ui/commandRegistry.ts` — one panel
 * and a handful of commands — so no shared chrome file has to be edited for
 * this feature to appear in both rails and in the command palette.
 */
import { createElement } from 'react';
import { registerCommands, registerPanel } from '../ui/commandRegistry';
import { setFolderSaver } from '../ui/exporters';
import WorkspacePanel from './WorkspacePanel.tsx';
import {
  setFileHandleStore, setHandleStore, setPickerScope, startAutosaveWatcher, useWorkspace,
} from './store.ts';
import {
  idbFileHandleStore, idbHandleStore, memoryFileHandleStore, memoryHandleStore,
} from './handleStore.ts';
import { initRecovery } from '../io/recoveryRuntime';

export { useWorkspace } from './store.ts';
export { detectWorkspaceCapability, browserWorkspaceCapability, hasFilePicker } from './capability.ts';
export type { WorkspaceCapability, WorkspaceMode, WorkspaceReason } from './capability.ts';

let initialised = false;

export function initWorkspaceFeature(): void {
  if (initialised) return;
  initialised = true;

  const panel = {
    id: 'workspace',
    title: 'Workspace',
    side: 'left' as const,
    order: 35,
    icon: 'save' as const,
    render: () => createElement(WorkspacePanel),
  };
  registerPanel(panel);
  // The Shell subscribes to the registry inside its own mount effect, which can
  // run after this module's side effect. Re-register on the next tick so the
  // tab shows up whichever order the two happen in.
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);

  const ws = () => useWorkspace.getState();
  registerCommands([
    { id: 'workspace.save', title: 'Save diagram', group: 'Workspace', icon: 'save',
      keywords: 'save workspace folder disk file write',
      run: () => { void ws().save(); } },
    { id: 'workspace.saveAs', title: 'Save diagram as…', group: 'Workspace', icon: 'save',
      keywords: 'save as rename copy new file',
      run: () => { void ws().saveAs(); } },
    { id: 'workspace.saveToFile', title: 'Save diagram to a file…', group: 'Workspace', icon: 'save',
      keywords: 'save file path disk write back overwrite location',
      enabled: () => typeof (globalThis as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function',
      run: () => { void ws().saveToFileAs(); } },
    { id: 'workspace.savePages', title: 'Save all pages to a folder…', group: 'Workspace', icon: 'download',
      keywords: 'pages export folder split multi file each',
      run: () => { void ws().savePagesToFolder(); } },
    { id: 'workspace.choose', title: 'Choose workspace folder…', group: 'Workspace', icon: 'upload',
      keywords: 'folder directory workspace pick open location',
      enabled: () => ws().capability.mode === 'folder',
      run: () => { void ws().chooseFolder(); } },
    { id: 'workspace.refresh', title: 'Refresh workspace folder', group: 'Workspace', icon: 'history',
      keywords: 'refresh reload folder list',
      enabled: () => Boolean(ws().dir),
      run: () => { void ws().refresh(); } },
    { id: 'workspace.download', title: 'Download diagram as JSON', group: 'Workspace', icon: 'download',
      keywords: 'download export json file save copy',
      run: () => { ws().downloadDocument(); } },
    { id: 'workspace.openFile', title: 'Open diagram from a file…', group: 'Workspace', icon: 'upload',
      keywords: 'open import json file disk',
      run: () => { void ws().openFromDisk(); } },
    { id: 'workspace.autosave', title: 'Toggle workspace autosave', group: 'Workspace',
      keywords: 'autosave automatic save folder',
      enabled: () => Boolean(ws().dir && ws().activeName),
      run: () => { ws().setAutosave(!ws().autosave); } },
  ]);

  // The toolbar's Save writes to the folder once one is connected; without a
  // folder it falls through to the browser library exactly as before.
  setFolderSaver(() => {
    const s = useWorkspace.getState();
    if (!s.dir && !s.fileHandle) return false;
    void s.save();
    return true;
  });

  // End-to-end hook. Neither the folder picker nor a real directory handle can
  // be created by Playwright, so `scripts/verify-builds.mjs` drives these —
  // the same objects the app uses — with a fake handle of its own.
  (globalThis as unknown as Record<string, unknown>).__diagrammerWorkspace = {
    useWorkspace, setHandleStore, idbHandleStore, memoryHandleStore,
    setFileHandleStore, idbFileHandleStore, memoryFileHandleStore, setPickerScope,
  };

  startAutosaveWatcher();
  // The folder autosave above only fires once a file has been picked and the
  // user has switched it on. Recovery is the safety net for everyone else —
  // always on, no permission, browser storage — plus the "you have unsaved
  // changes" prompt on close. See `io/recovery.ts`.
  initRecovery();
  void ws().restore();
}
