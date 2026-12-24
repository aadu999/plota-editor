/**
 * Export dialog — document metadata, the persisted export toggles and a live
 * SVG preview, in one place.
 *
 * It is opened from the toolbar's Export menu (the `dialog` pseudo-format in
 * `EXPORT_FORMATS` calls `openExportDialog()`), from the command palette, or
 * from anywhere via `useExportDialog.getState().setOpen(true)`.
 *
 * Everything the dialog changes goes through a store action, so every edit is
 * one undo step: `setDocMeta` for the metadata, `setExportOptions` for the
 * toggles, both with a local fallback for builds where the store has not
 * grown them yet.
 */
import { useChartsReady } from '../chart/useCharts';
import { ensureNoteRoom } from '../io/pageFit';
import { routedExtent } from '../layout/routedMetrics';
import { useMemo, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { create } from 'zustand';
import type { Doc, ExportOptions } from '../engine/types';
import { DEFAULT_EXPORT } from '../engine/types';
import { useEditor } from '../engine/store';
import type { EditorState } from '../engine/store';
import { autoSizeNode } from '../engine/autosize';
import { clearImportedTitle } from '../workspace/names';
import {
  cleanExportOptions, docToSvg, pageBox, resolveExportOptions, setExportDialogOpener, svgToDataUrl,
} from '../io';
import { WATERMARK_ENABLED, getWatermarkPref, setWatermarkPref } from '../branding/watermark';
import { Button, Check, Field, SelectInput, TextArea, TextInput } from './bits';
import { backdropDismiss, useModalChrome } from './modalChrome';
import { Icon } from './icons';
import { diagnosePage, pageNotice } from '../io/pageFit';
import { effectiveSmartRoute, exportDoc, scopeChoices } from './exporters';
import type { ExportFormat, ExportScope } from './exporters';
import { useUI } from './uiState';

// ───────────────────────────────────────────────── dialog state
export interface ExportDialogState {
  open: boolean;
  setOpen(v: boolean): void;
}

export const useExportDialog = create<ExportDialogState>((set) => ({
  open: false,
  setOpen(v) { set({ open: v }); },
}));

/** Open the dialog and swallow the empty toast the generic export path emits. */
export function openExportDialogUI(): void {
  useExportDialog.getState().setOpen(true);
  setTimeout(() => {
    const t = useUI.getState().toast;
    if (!t || t.startsWith('Exported ')) useUI.getState().notify('');
  }, 0);
}

setExportDialogOpener(openExportDialogUI);

// ───────────────────────────────────────────────── store adapters
export interface DocMetaPatch {
  title?: string;
  kicker?: string;
  badge?: string;
  note?: string;
}

/**
 * The store grows `setExportOptions` / `setDocMeta` / `autoSizeSelection`
 * alongside this panel. Each helper uses the real action when it is present
 * and otherwise performs the identical single-entry mutation itself, so the
 * UI works either way.
 */
type StoreExt = EditorState & {
  setExportOptions?(patch: Partial<ExportOptions>): void;
  setDocMeta?(patch: DocMetaPatch): void;
  autoSizeSelection?(): void;
};

export const docActions = {
  setExportOptions(patch: Partial<ExportOptions>): void {
    const st = useEditor.getState() as StoreExt;
    if (typeof st.setExportOptions === 'function') { st.setExportOptions(patch); return; }
    st.mutate('Export options', (d) => {
      // cleanExportOptions drops a non-numeric padding, which is how the UI
      // expresses "full page"
      d.exportOptions = cleanExportOptions({ ...(d.exportOptions ?? {}), ...patch });
    });
  },

  setDocMeta(patch: DocMetaPatch): void {
    const st = useEditor.getState() as StoreExt;
    if (typeof st.setDocMeta === 'function') { st.setDocMeta(patch); return; }
    st.mutate('Document metadata', (d) => {
      if (patch.title !== undefined) { d.title = patch.title || 'Untitled diagram'; clearImportedTitle(d); }
      if (patch.kicker !== undefined) d.kicker = patch.kicker || undefined;
      if (patch.badge !== undefined) d.badge = patch.badge || undefined;
      if (patch.note !== undefined) { d.note = patch.note || undefined; ensureNoteRoom(d, routedExtent); }
    });
  },

  /** Content-aware resize of the selected nodes, in one history entry. */
  autoSizeSelection(): void {
    const st = useEditor.getState() as StoreExt;
    if (typeof st.autoSizeSelection === 'function') { st.autoSizeSelection(); return; }
    const ids = st.sel.nodes;
    if (!ids.length) return;
    st.mutate('Auto size', (d) => {
      for (const id of ids) {
        const n = d.nodes[id];
        if (!n || n.locked) continue;
        const sized = autoSizeNode(n, d.theme);
        n.w = sized.w;
        n.h = sized.h;
      }
    });
  },
};

// ───────────────────────────────────────────────── small pieces
function Toggles({
  label, hint, checked, onChange, children,
}: {
  label: string; hint?: string; checked: boolean;
  onChange(v: boolean): void; children?: ReactNode;
}): JSX.Element {
  return (
    <div className={'dlg-opt' + (checked ? ' on' : '')}>
      <Check label={label} checked={checked} onChange={onChange} />
      {hint ? <p className="hint">{hint}</p> : null}
      {children ? <div className="dlg-sub">{children}</div> : null}
    </div>
  );
}

const FORMATS: { id: ExportFormat; label: string; hint: string }[] = [
  { id: 'svg', label: 'SVG', hint: 'Vector, every option honoured' },
  { id: 'png', label: 'PNG', hint: 'Raster at the scale set above' },
  { id: 'html', label: 'Interactive', hint: 'One offline page: animated flow, tour, focus' },
  { id: 'pdf', label: 'PDF', hint: 'One file, one page per document page' },
  { id: 'pptx', label: 'PowerPoint', hint: 'Editable slides: native text, shapes, tables and charts' },
  { id: 'json', label: 'JSON', hint: 'The whole multi-page document' },
  { id: 'drawio', label: 'draw.io', hint: 'Editable mxGraph cells' },
  { id: 'mermaid', label: 'Mermaid', hint: 'Flowchart source' },
];

/**
 * Live thumbnail of exactly what `docToSvg` will write — same function, same
 * options, so every toggle above is visible here before anything downloads.
 */
/**
 * What the file will and will not contain, before the user asks for it.
 *
 * The exported box is the declared page, so a shape beyond it is dropped and
 * an oversized page brings its empty remainder along. Both were invisible
 * until the file was open; this says so here, where the export is being
 * chosen, and fixes it in one undoable step.
 */
function PageNotice({ doc }: { doc: Doc }): JSX.Element | null {
  const mutate = useEditor((s) => s.mutate);
  const d = diagnosePage(doc);
  const notice = pageNotice(d);
  if (!notice) return null;
  return (
    <div className={'dlg-notice' + (d.clipped ? ' warn' : '')} data-export-notice>
      <Icon name={d.clipped ? 'warn' : 'info'} size={13} />
      <span>{notice}</span>
      {d.suggestion && d.fits ? (
        <Button small onClick={() => mutate('Fit page to content', (x) => {
          x.width = d.suggestion!.w;
          x.height = d.suggestion!.h;
        })}>
          Fit page ({d.suggestion.w}×{d.suggestion.h})
        </Button>
      ) : null}
    </div>
  );
}

function Preview({ doc, pages, watermark }: { doc: Doc; pages: number; watermark: boolean }): JSX.Element {
  // Same resolution `currentExportOptions` uses: the document's own choice,
  // or the canvas's live Smart Route toggle when it has not made one — so the
  // preview (and the file it promises) never disagree with the screen. The
  // watermark toggle is browser-local (not a document option), so it is
  // threaded in here explicitly rather than coming from `o` below.
  const smartRoute = effectiveSmartRoute(doc);
  const charts = useChartsReady(doc);
  const { url, box } = useMemo(() => {
    try {
      return {
        url: svgToDataUrl(docToSvg(doc, { smartRoute, watermark, embedFonts: true })),
        box: pageBox(doc, { smartRoute, watermark }),
      };
    } catch {
      return { url: '', box: { x: 0, y: 0, w: doc.width, h: doc.height } };
    }
  }, [doc, smartRoute, watermark, charts]);
  const o = resolveExportOptions(doc, { smartRoute });
  const scale = o.scale ?? 3;
  const bits = [
    `${Math.round(box.w)}×${Math.round(box.h)}`,
    o.padding !== undefined ? `cropped +${o.padding}px` : 'full page',
    `PNG ${Math.round(box.w * scale)}×${Math.round(box.h * scale)}`,
    o.transparent ? 'transparent' : 'opaque',
    o.smartRoute === false ? 'direct routes' : 'smart routes',
  ];
  return (
    <figure className={'dlg-preview' + (o.transparent ? ' checker' : '')}>
      {url ? <img src={url} alt="Export preview" /> : <div className="ph" />}
      <figcaption>
        Preview · {bits.join(' · ')}
        {pages > 1 ? ` · ${pages} pages in this document` : ''}
      </figcaption>
    </figure>
  );
}

// ───────────────────────────────────────────────── the dialog
function Dialog({ onClose }: { onClose: () => void }): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const pageCount = useEditor((s) => s.pages.length);
  const o = resolveExportOptions(doc, { smartRoute: effectiveSmartRoute(doc) });
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const [scope, setScope] = useState<ExportScope>('page');
  // Browser-local, not a document option — see `branding/watermark.ts`.
  const [watermark, setWatermark] = useState<boolean>(() => getWatermarkPref());
  // the dialog has no format chosen until a button is pressed, so the labels
  // say "All 3 pages" without promising one file or several
  const choices = scopeChoices(null, pageCount);

  // Escape, focus hand-back and backdrop dismissal, exactly as every other
  // overlay does them. The local Escape listener this used to have ran in the
  // bubble phase without stopping propagation, so one Escape closed this
  // dialog *and* the AI panel or command palette sitting behind it.
  const panel = useRef<HTMLDivElement>(null);
  useModalChrome(onClose, panel);

  const run = (f: ExportFormat) => {
    setBusy(f);
    void exportDoc(f, { scope }).finally(() => setBusy(null));
  };

  return (
    <div className="dlg-layer" onPointerDown={backdropDismiss(onClose)}>
      <div
        ref={panel}
        className="dlg"
        role="dialog"
        aria-modal="true"
        aria-label="Export options"
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <header className="dlg-h">
          <span className="dlg-t">Export</span>
          <span className="dlg-m">Metadata and toggles are saved with the document</span>
          <button type="button" className="mini" title="Close (Esc)" onClick={onClose}>
            <Icon name="close" size={12} />
          </button>
        </header>

        <PageNotice doc={doc} />

        <div className="dlg-body">
          <div className="dlg-col">
            <h4 className="dlg-sh">Metadata</h4>
            <Field label="Title" wide>
              <TextInput
                value={doc.title ?? ''}
                onCommit={(v) => docActions.setDocMeta({ title: v })}
              />
            </Field>
            <Field label="Kicker" wide>
              <TextInput
                value={doc.kicker ?? ''}
                placeholder="Small caps line above the title"
                onCommit={(v) => docActions.setDocMeta({ kicker: v })}
              />
            </Field>
            <Field label="Badge" wide>
              <TextInput
                value={doc.badge ?? ''}
                placeholder="INTERNAL"
                onCommit={(v) => docActions.setDocMeta({ badge: v })}
              />
            </Field>
            <Field label="Footer note" wide>
              <TextArea
                value={doc.note ?? ''}
                rows={3}
                placeholder="Footnote printed under the diagram"
                onCommit={(v) => docActions.setDocMeta({ note: v })}
              />
            </Field>

            <h4 className="dlg-sh">Page</h4>
            <Toggles
              label="Include header"
              hint={doc.banner ? undefined : 'This document has no title banner.'}
              checked={o.includeHeader}
              onChange={(v) => docActions.setExportOptions({ includeHeader: v })}
            />
            <Toggles
              label="Include footer"
              hint={doc.note ? undefined : 'No footer note set.'}
              checked={o.includeFooter}
              onChange={(v) => docActions.setExportOptions({ includeFooter: v })}
            />
            <Toggles
              label="Include faded reference overlay"
              checked={o.includeReference}
              onChange={(v) => docActions.setExportOptions({ includeReference: v })}
            >
              <Field label="Text" wide>
                <TextInput
                  value={o.referenceText ?? ''}
                  placeholder={doc.title ?? 'Reference'}
                  title={o.includeReference ? undefined : 'Turn the overlay on first'}
                  onCommit={(v) => docActions.setExportOptions({ referenceText: v })}
                />
              </Field>
              <label className="slider-row">
                <span>Opacity</span>
                <input
                  type="range"
                  min={0.02}
                  max={0.4}
                  step={0.01}
                  disabled={!o.includeReference}
                  value={o.referenceOpacity ?? DEFAULT_EXPORT.referenceOpacity ?? 0.06}
                  onChange={(e) => docActions.setExportOptions({
                    referenceOpacity: Number(e.target.value),
                  })}
                />
                <output>{Math.round((o.referenceOpacity ?? 0.06) * 100)}%</output>
              </label>
            </Toggles>
            <Toggles
              label="Transparent background"
              hint="SVG and PNG only — PDF pages are always opaque."
              checked={!!o.transparent}
              onChange={(v) => docActions.setExportOptions({ transparent: v })}
            />
            <Toggles
              label="Route connectors around shapes"
              hint="Off draws every connector the short way, ignoring obstacles."
              checked={o.smartRoute !== false}
              onChange={(v) => docActions.setExportOptions({ smartRoute: v })}
            />
            {WATERMARK_ENABLED ? (
              <Toggles
                label="Plota watermark"
                hint="Small “Made with Plota” mark in the corner of SVG, PNG and PDF exports. Remembered on this browser, not saved with the document."
                checked={watermark}
                onChange={(v) => { setWatermark(v); setWatermarkPref(v); }}
              />
            ) : null}
          </div>

          <div className="dlg-col">
            <h4 className="dlg-sh">Output</h4>
            <div className="dlg-two">
              <Field label="Padding">
                <input
                  className="inp num"
                  type="number"
                  min={0}
                  step={4}
                  placeholder="full page"
                  value={o.padding ?? ''}
                  title="Crop to the content bounding box plus this many px. Blank = full page."
                  onKeyDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    docActions.setExportOptions({
                      padding: raw === '' ? undefined : Math.max(0, Number(raw) || 0),
                    });
                  }}
                />
              </Field>
              <Field label="PNG scale">
                <input
                  className="inp num"
                  type="number"
                  min={0.5}
                  max={8}
                  step={0.5}
                  value={o.scale ?? 3}
                  title="Device-pixel multiplier used by the PNG exporter"
                  onKeyDown={(e) => e.stopPropagation()}
                  onChange={(e) => docActions.setExportOptions({
                    scale: Math.max(0.5, Math.min(8, Number(e.target.value) || 3)),
                  })}
                />
              </Field>
            </div>

            {/* No choice to offer on a single-page document — the quick menu
                hides it there too, and both ask `scopeChoices`. */}
            {choices.length ? (
              <Field label="Pages">
                <SelectInput
                  value={scope}
                  title="Export only the page you are on, or every page of the document"
                  options={choices.map((c) => ({ value: c.value, label: c.label }))}
                  onChange={(v) => setScope(v === 'all' ? 'all' : 'page')}
                />
              </Field>
            ) : null}

            <Preview doc={doc} pages={pageCount} watermark={watermark} />

            <h4 className="dlg-sh">Format</h4>
            <div className="dlg-formats">
              {FORMATS.map((f) => (
                <Button
                  key={f.id}
                  small
                  kind={f.id === 'svg' ? 'primary' : 'ghost'}
                  disabled={busy !== null}
                  title={`${f.hint} — export as ${f.label}`}
                  onClick={() => run(f.id)}
                >
                  {busy === f.id ? '…' : f.label}
                </Button>
              ))}
            </div>
            <p className="hint">
              {scope === 'all' && pageCount > 1
                ? 'PDF and PowerPoint write one file with every page; the other formats write one file per page. JSON is always the whole document.'
                : 'The faded reference overlay is off unless you switch it on here — nothing else turns it on.'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ExportDialog(): JSX.Element | null {
  const open = useExportDialog((s) => s.open);
  const setOpen = useExportDialog((s) => s.setOpen);
  return open ? <Dialog onClose={() => setOpen(false)} /> : null;
}
