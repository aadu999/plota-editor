/**
 * The Workspace panel.
 *
 * It always says four things without being asked: which mode it is in, where a
 * save will actually land, whether the open document has unsaved changes, and —
 * when something is impossible here — the exact command that makes it possible.
 * A tool that writes to somebody's disk has no business being coy about any of
 * them, and no button here is ever disabled without a sentence beside it saying
 * why and what to do instead.
 *
 * Structure lives in `src/ui/styles.css`'s library-panel classes so this looks
 * like the Figures tab beside it; everything local is in ./workspace.css, which
 * this feature owns.
 */
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { Icon } from '../ui/icons';
import { MODE_LABEL, SERVE_COMMAND, SERVE_URL, hasFilePicker } from './capability.ts';
import { useWorkspace } from './store.ts';
import { pageFileNames } from './pages.ts';
import type { WorkspaceEntry } from './types.ts';
import './workspace.css';

const when = (ms: number): string => (ms ? new Date(ms).toLocaleString() : '—');
const kb = (bytes: number): string => (bytes ? `${Math.max(1, Math.round(bytes / 1024))} KB` : '—');

function Row({ entry }: { entry: WorkspaceEntry }): JSX.Element {
  const active = useWorkspace((s) => s.activeName === entry.name);
  const open = useWorkspace((s) => s.open);
  const rename = useWorkspace((s) => s.rename);
  const remove = useWorkspace((s) => s.remove);
  return (
    <div className="fig-saved-row" data-workspace-file={entry.name}>
      <button
        type="button"
        className={'fig-row' + (active ? ' current' : '')}
        aria-current={active ? 'page' : undefined}
        title={`${entry.name}\nLast written ${when(entry.modified)}`}
        onClick={() => { void open(entry.name); }}
      >
        <span className="fig-num"><Icon name="save" size={13} /></span>
        <span className="fig-body">
          <span className="fig-t">{entry.title}</span>
          <span className="fig-m">{kb(entry.size)} · {when(entry.modified)}</span>
        </span>
      </button>
      <button type="button" className="btn sm" title={`Rename ${entry.name}`} aria-label={`Rename ${entry.title}`} onClick={() => { void rename(entry.name); }}>
        Rename
      </button>
      <button type="button" className="fig-delete" title={`Delete ${entry.name}`} aria-label={`Delete ${entry.title}`} onClick={() => { void remove(entry.name); }}>
        <Icon name="trash" size={12} />
      </button>
    </div>
  );
}

/**
 * The recipe for getting a folder workspace when this origin cannot have one.
 *
 * The old panel said "serve it over https:// or http://localhost", which is not
 * an instruction anybody can follow without already knowing the answer. This is
 * the answer: the directory to run it in, the command, and the URL.
 */
function ServeRecipe(): JSX.Element {
  const [copied, setCopied] = useState('');
  const copy = (text: string, what: string): void => {
    void navigator.clipboard?.writeText(text).then(
      () => { setCopied(what); setTimeout(() => setCopied(''), 2000); },
      () => setCopied('press ⌘/Ctrl-C'),
    );
  };
  return (
    <div className="ws-recipe" data-workspace-recipe>
      <b>To get a real folder workspace here</b>
      <ol>
        <li>
          Open a terminal in the folder that holds <code>diagrammer.html</code> and run:
          <span className="ws-cmd">
            <code data-workspace-serve-command>{SERVE_COMMAND}</code>
            <button type="button" className="btn sm" onClick={() => copy(SERVE_COMMAND, 'command')}>Copy</button>
          </span>
        </li>
        <li>
          Open this instead of double-clicking the file:
          <span className="ws-cmd">
            <code data-workspace-serve-url>{SERVE_URL}</code>
            <button type="button" className="btn sm" onClick={() => copy(SERVE_URL, 'URL')}>Copy</button>
          </span>
        </li>
        <li>The Workspace panel there shows <b>Choose folder…</b>, and saves land in the folder you pick.</li>
      </ol>
      {copied ? <div style={{ marginTop: 4, opacity: 0.75 }}>Copied the {copied}.</div> : null}
      <div style={{ marginTop: 6, opacity: 0.75 }}>
        See <code>docs/serve-the-diagrammer.md</code> for the Windows and Node equivalents.
      </div>
    </div>
  );
}

export default function WorkspacePanel(): JSX.Element {
  const s = useWorkspace();
  const dirty = useEditor((e) => e.dirty);
  const title = useEditor((e) => e.doc.title);
  const pageCount = useEditor((e) => e.pages.length);

  useEffect(() => { if (!s.ready) void s.restore(); }, [s]);

  const folderMode = s.capability.mode === 'folder';
  const connected = Boolean(s.dir);
  const needsPermission = connected && s.permission !== 'granted';
  // Measured: Chromium exposes showSaveFilePicker on file:// as well as http,
  // so a single named file is reachable even when the folder half is not.
  const filePicker = hasFilePicker();
  const fileTarget = s.fileHandleName;

  return (
    <div className="panel-scroll" data-workspace-mode={s.capability.mode} data-workspace-reason={s.capability.reason}>
      <div className="sect" style={{ padding: '8px 10px' }}>
        <div className="fig-section-head" style={{ padding: '0 0 6px' }}>
          <span>Workspace</span>
          <span className="ws-badge" data-workspace-badge>{MODE_LABEL[s.capability.mode]}</span>
        </div>
        <div className="ws-note" style={{ padding: 0 }} data-workspace-message>{s.capability.message}</div>
        {s.capability.showServeRecipe ? <ServeRecipe /> : null}
      </div>

      {folderMode || filePicker ? (
      <div className="sect" style={{ padding: '8px 10px' }}>
        <div className="ws-bar" style={{ padding: 0 }}>
        <span className="ws-bar-label">Where saves go</span>
        {folderMode ? (
          <button type="button" className="btn sm primary" data-workspace-pick onClick={() => { void s.chooseFolder(); }}>
            {connected ? 'Change folder…' : 'Choose folder…'}
          </button>
        ) : null}
        {filePicker ? (
          <button
            type="button"
            className={'btn sm' + (folderMode ? '' : ' primary')}
            data-workspace-savefileas
            title="Pick a path once; Save then writes back to that exact file"
            onClick={() => { void s.saveToFileAs(); }}
          >
            Save to file…
          </button>
        ) : null}
        {folderMode || filePicker ? (
          <button
            type="button"
            className="btn sm"
            data-workspace-savepages
            title={`Write one .json per page: ${pageFileNames(useEditor.getState().diagramFile()).join(', ')}`}
            onClick={() => { void s.savePagesToFolder(); }}
          >
            Save all {pageCount} page{pageCount === 1 ? '' : 's'} to a folder…
          </button>
        ) : null}
        </div>
      </div>
      ) : null}

      <div className="sect" style={{ padding: '8px 10px' }}>
        <div className="ws-bar" style={{ padding: 0 }}>
        <span className="ws-bar-label">This diagram</span>
        <button type="button" className="btn sm" data-workspace-save onClick={() => { void s.save(); }}>
          {connected ? 'Save to folder' : fileTarget ? `Save to ${fileTarget}` : 'Save to browser'}
        </button>
        <button type="button" className="btn sm" data-workspace-saveas onClick={() => { void s.saveAs(); }}>Save as…</button>
        <button type="button" className="btn sm" data-workspace-download onClick={() => { s.downloadDocument(); }}>Download .json</button>
        <button
          type="button"
          className="btn sm"
          data-workspace-openfile
          onClick={() => { void (filePicker ? s.openFileHandle() : s.openFromDisk()); }}
        >
          Open file…
        </button>
        {connected ? (
          <button type="button" className="btn sm" data-workspace-disconnect onClick={() => { void s.disconnect(); }}>Disconnect folder</button>
        ) : null}
        </div>
      </div>

      {!filePicker && !folderMode ? (
        <div className="ws-note" data-workspace-nofilepicker>
          This browser has no file picker either, so <b>Download .json</b> is the only way out to disk here:
          each save goes to your downloads folder and you move it yourself.
        </div>
      ) : null}

      <div className="fig-section-head" data-workspace-status>
        <span>
          {connected ? `Folder: ${s.folderName}` : fileTarget ? `File: ${fileTarget}` : folderMode ? 'No folder chosen' : 'Browser library'}
        </span>
        <span title={dirty ? 'This document has changes that are not written yet' : 'Everything is written'}>
          {dirty ? '● unsaved' : '✓ saved'}
        </span>
      </div>

      <div className="ws-note" data-workspace-file-status>
        {s.activeName
          ? <>Open file: <b>{s.activeName}</b>{s.lastSavedAt ? ` · written ${when(s.lastSavedAt)}` : ''}</>
          : fileTarget
            ? <>Save writes to <b>{fileTarget}</b>{s.lastSavedAt ? ` · written ${when(s.lastSavedAt)}` : ''} — no download prompt.</>
            : <>“{title}” has no file yet — Save {connected ? 'writes it into the folder' : filePicker ? 'puts it in this browser until you use Save to file…' : 'puts it in this browser'}.</>}
      </div>

      {fileTarget && !connected ? (
        <div className="ws-target" data-workspace-file-target>
          <button type="button" className="btn sm" data-workspace-detach onClick={() => { void s.detachFile(); }}>
            Stop saving to this file
          </button>
          <span style={{ opacity: 0.7 }}>The file on disk stays where it is.</span>
        </div>
      ) : null}

      {needsPermission ? (
        <div className="ws-bar">
          <span style={{ fontSize: 11, opacity: 0.8 }}>
            The browser dropped access to “{s.folderName}” when the page reloaded.
          </span>
          <button type="button" className="btn sm primary" data-workspace-grant onClick={() => { void s.grant(); }}>
            Reconnect folder
          </button>
        </div>
      ) : null}

      {(connected && !needsPermission) || fileTarget ? (
        <div className="ws-bar">
          <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              data-workspace-autosave
              checked={s.autosave}
              disabled={!s.activeName && !fileTarget}
              onChange={(e) => s.setAutosave(e.target.checked)}
            />
            Autosave {s.activeName ?? fileTarget ?? 'the open file'} a few seconds after editing stops
          </label>
          {!s.activeName && !fileTarget ? (
            <span className="ws-note" style={{ padding: 0 }}>Save once first — autosave needs a file to write to.</span>
          ) : null}
          {s.autosave ? (
            <button type="button" className="btn sm" data-workspace-autosave-stop onClick={() => s.setAutosave(false)}>Stop</button>
          ) : null}
        </div>
      ) : null}

      {s.error ? <p className="empty err" data-workspace-error>{s.error}</p> : null}

      <div className="panel-scroll">
        {connected ? (
          <>
            <div className="fig-section-head bundled">
              <span>Diagrams in this folder</span>
              <span>{s.entries.length}</span>
              <button type="button" className="btn sm" onClick={() => { void s.refresh(); }} title="Re-read the folder">Refresh</button>
            </div>
            {needsPermission
              ? <p className="empty">Reconnect the folder to list what is in it.</p>
              : s.entries.length
                ? s.entries.map((e) => <Row key={e.name} entry={e} />)
                : <p className="empty">This folder has no diagrams yet. Save one and it appears here as a plain .json file.</p>}
          </>
        ) : (
          <p className="empty">
            {folderMode
              ? 'Choose a folder and every save writes a .json file into it, listed here and visible in your file manager.'
              : filePicker
                ? 'Save to file… puts this diagram at any path you choose, and every later Save writes back to it. A folder workspace, with the list below, needs the served URL above.'
                : 'Saved diagrams live in this browser and in the .json files you download. They are listed under Figures › My diagrams.'}
          </p>
        )}
      </div>

      <footer className="panel-foot">
        Diagrams are saved in the editor’s own .json format, so a file written here opens again unchanged.
      </footer>
    </div>
  );
}
