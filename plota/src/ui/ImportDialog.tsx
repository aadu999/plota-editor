/**
 * Import — the toolbar button, the file chooser it owns, and the small dialog
 * that asks *where* the content should land.
 *
 * The button keeps a real `<input type="file">` in the DOM (rather than
 * creating a detached one per click) for two reasons: the click that opens the
 * chooser is then unambiguously the user's own gesture, and an e2e test can
 * drive it with `setInputFiles`.
 *
 * Parsing is not done here — `importFilesUI` in `./exporters` reuses the paste
 * readers, so a file and a paste of the same bytes always agree. All this adds
 * is the merge-vs-replace choice and a plain-language summary of what arrived.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { create } from 'zustand';
import { Button, Field } from './bits';
import { backdropDismiss, useModalChrome } from './modalChrome';
import { PRODUCT } from '../product';
import { Icon } from './icons';
import {
  IMPORT_ACCEPT, applyImportAsDocument, applyImportMerge, importFilesUI, pickAndImport, pickAndImportVision,
  setImportAsker, setImportInput, setImportProgressReporter,
} from './exporters';
import type { ImportProgressDetail, ImportProgressPhase, PendingImport } from './exporters';
import { mb, visionDownloadEstimate, type VisionModelPrecision } from '../io/visionAssets';
import type { IconName } from './icons';

// ───────────────────────────────────────────────── dialog state
export interface ImportDialogState {
  pending: PendingImport | null;
  /** set while files are read and parsed; the overlay shows it */
  progress: ImportProgressPhase | null;
  /** finer progress for long steps (image import) */
  detail: ImportProgressDetail | null;
  ask(p: PendingImport | null): void;
  setProgress(progress: ImportProgressPhase | null, detail?: ImportProgressDetail | null): void;
}

export const useImportDialog = create<ImportDialogState>((set) => ({
  pending: null,
  progress: null,
  detail: null,
  ask(p) { set({ pending: p }); },
  setProgress(progress, detail = null) { set({ progress, detail: progress ? detail : null }); },
}));

setImportAsker((p) => useImportDialog.getState().ask(p));
setImportProgressReporter((phase, detail) => useImportDialog.getState().setProgress(phase === 'ready' ? null : phase, detail));

const mod = (): string => (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+');

// ───────────────────────────────────────────────── the dialog
function Dialog({ pending, onClose }: { pending: PendingImport; onClose: () => void }): JSX.Element {
  const panel = useRef<HTMLDivElement>(null);
  useModalChrome(onClose, panel);

  const { diagram, label, warnings, file } = pending.result;
  const [title, setTitle] = useState(() => diagram.title || '');
  useEffect(() => { setTitle(diagram.title || ''); }, [pending, diagram.title]);
  const shapes = Object.keys(diagram.nodes).length;
  const links = Object.keys(diagram.edges).length;
  const pages = file?.pages.length ?? 1;

  const withTitle = (): PendingImport => {
    const clean = title.trim() || diagram.title;
    return {
      ...pending,
      result: {
        ...pending.result,
        diagram: { ...diagram, title: clean },
        ...(pending.result.doc ? { doc: { ...pending.result.doc, title: clean } } : {}),
        ...(pending.result.file ? { file: { ...pending.result.file, title: clean } } : {}),
      },
    };
  };

  return (
    <div className="dlg-layer" onPointerDown={backdropDismiss(onClose)}>
      <div
        ref={panel}
        className="dlg imp-dlg"
        role="dialog"
        aria-modal="true"
        aria-label="Import diagram"
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <header className="dlg-h">
          <span className="dlg-t">Import</span>
          <span className="dlg-m">{label} · {pending.name}</span>
          <button type="button" className="mini" title="Close (Esc)" onClick={onClose}>
            <Icon name="close" size={12} />
          </button>
        </header>
        <div className="dlg-body one">
          <div className="dlg-col">
            <p className="hint imp-sum">
              Read as <strong>{label}</strong> — {shapes} shape{shapes === 1 ? '' : 's'} ·{' '}
              {links} connector{links === 1 ? '' : 's'}
              {file ? ` · ${pages} page${pages === 1 ? '' : 's'}` : ''}
            </p>
            <Field label="Diagram name" wide>
              <input
                className="inp"
                type="text"
                aria-label="Diagram name"
                value={title}
                placeholder="Diagram name"
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </Field>
            {warnings.length ? (
              <div className="warn-note">
                {warnings.slice(0, 3).map((w) => <div key={w}>{w}</div>)}
                {warnings.length > 3 ? <div>…and {warnings.length - 3} more</div> : null}
              </div>
            ) : null}
            <div className="row-btns">
              <Button
                kind="primary"
                title="Add the content to the page you are on, as one undo step"
                onClick={() => { applyImportMerge(withTitle()); onClose(); }}
              >
                Import into this page
              </Button>
              <Button
                title={file
                  ? 'Replace the open document with every page of this file'
                  : 'Replace the open document with this content'}
                onClick={() => { void applyImportAsDocument(withTitle()).then((ok) => { if (ok) onClose(); }).catch(() => undefined); }}
              >
                Import as new document
              </Button>
              <Button onClick={onClose}>Cancel</Button>
            </div>
            <p className="hint">
              Merging keeps everything already on the page and leaves the new content selected.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A blocking overlay while an import is read and parsed. It has no close
 * button on purpose: there is nothing to cancel, and it clears itself.
 */
function ProgressOverlay({ phase, detail }: { phase: ImportProgressPhase; detail: ImportProgressDetail | null }): JSX.Element {
  const panel = useRef<HTMLDivElement>(null);
  const label = detail ? `${detail.label}…`
    : phase === 'reading' ? 'Reading diagram file…'
    : phase === 'creating' ? 'Creating the diagram…' : 'Structuring and laying out the diagram…';
  const bar = detail?.total ? Math.min(1, (detail.loaded ?? 0) / detail.total) : null;
  useModalChrome(() => undefined, panel);
  return (
    <div className="dlg-layer import-progress-layer">
      <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{label}</span>
      <div
        ref={panel}
        className="dlg import-progress"
        role="dialog"
        aria-modal="true"
        aria-label="Preparing diagram"
        tabIndex={-1}
        onKeyDown={(event) => {
          // nothing inside to tab to; keep focus on the overlay
          if (event.key === 'Tab') {
            event.preventDefault();
            panel.current?.focus();
          }
        }}
      >
        <div className="import-progress-spinner" aria-hidden="true" />
        <strong>{label}</strong>
        {bar !== null ? <progress className="import-progress-bar" max={1} value={bar} aria-label="Download progress" /> : null}
        <span className="hint">
          {detail
            ? 'Your image stays on this device. Models are downloaded once and kept for offline use.'
            : 'Large diagrams may take longer while groups and connectors are arranged.'}
        </span>
      </div>
    </div>
  );
}

export default function ImportDialog(): JSX.Element | null {
  const pending = useImportDialog((s) => s.pending);
  const progress = useImportDialog((s) => s.progress);
  const detail = useImportDialog((s) => s.detail);
  const ask = useImportDialog((s) => s.ask);
  if (progress) return <ProgressOverlay phase={progress} detail={detail} />;
  return pending ? <Dialog pending={pending} onClose={() => ask(null)} /> : null;
}

// ───────────────────────────────────────────────── toolbar button
/**
 * The image-import choices, default first. Labels say what the user gets, not
 * which model runs (DECISIONS.md (c) has the mapping).
 */
const IMAGE_IMPORTS: ReadonlyArray<{ precision: VisionModelPrecision; label: string; hint: string; icon: IconName }> = [
  { precision: 'dfine-int8', label: 'Image to diagram (preview)', hint: 'Runs on this device', icon: 'eye' },
  { precision: 'dfine-fp32', label: 'Image to diagram (preview, high precision)', hint: 'Slower, larger model', icon: 'star' },
  { precision: 'int8', label: 'Image to diagram (preview, engine B)', hint: 'Alternative engine', icon: 'eye' },
  { precision: 'fp32', label: 'Image to diagram (preview, engine B, high precision)', hint: 'Alternative engine, larger model', icon: 'star' },
];
export function ImportButton(): JSX.Element {
  const [open, setOpen] = useState(false);
  /** bytes still to download per precision; null until the cache has been checked */
  const [need, setNeed] = useState<Partial<Record<VisionModelPrecision, number>> | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void Promise.all(IMAGE_IMPORTS.map((o) => visionDownloadEstimate(o.precision)))
      .then((sizes) => { if (live) setNeed(Object.fromEntries(IMAGE_IMPORTS.map((o, i) => [o.precision, sizes[i]]))); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [open]);
  const cost = (bytes: number | undefined): string => bytes === undefined ? ''
    : bytes === 0 ? 'ready offline' : `${mb(bytes)} one-time download`;

  useEffect(() => {
    setImportInput(ref.current);
    return () => setImportInput(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="drop" ref={wrap}>
      <button
        type="button"
        className={"ibtn has-label" + (open ? " active" : "")}
        title={`Import a diagram (${PRODUCT.jsonLabel}, SVG, draw.io, Mermaid, PlantUML, Lucidchart HTML) or turn a picture of one into shapes (${mod()}O)`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="download" />
        <span className="ibtn-l">Import</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {open ? (
        <div className="drop-menu export-menu" role="menu" aria-label="Import options" style={{ minWidth: 260 }}>
          <div className="exp-row">
            <button
              type="button"
              className="drop-item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                void pickAndImport();
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
                <Icon name="download" />
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', flex: 1 }}>
                  <span className="drop-l">Import Diagram</span>
                  <span className="drop-h">Plota JSON, SVG, Mermaid, Draw.io</span>
                </div>
              </div>
            </button>
          </div>
          {IMAGE_IMPORTS.map((o) => (
            <div className="exp-row" key={o.precision}>
              <button
                type="button"
                className="drop-item"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void pickAndImportVision(o.precision);
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
                  <Icon name={o.icon} />
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', flex: 1 }}>
                    <span className="drop-l">{o.label}</span>
                    <span className="drop-h">{o.hint}{need ? ` · ${cost(need[o.precision])}` : ''}</span>
                  </div>
                </div>
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <input
        ref={ref}
        id="import-file"
        data-testid="import-file"
        type="file"
        accept={IMPORT_ACCEPT}
        multiple
        className="hidden-file"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) void importFilesUI(files);
        }}
      />
      <ImportDialog />
    </div>
  );
}
