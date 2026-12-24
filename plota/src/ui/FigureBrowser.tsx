/**
 * Left panel — the bundled figure library, plus the diagrams you saved here.
 *
 * The bundled halves are build-time content: `npm run build:single` ships the
 * 31 Plota figures and the document's own pictures, and
 * `npm run build:single:clean` ships neither. Both sections below are therefore
 * written to disappear when they are empty rather than leave a heading with a
 * zero beside it — in the clean build this panel is honestly just "your
 * diagrams", and it says so.
 */
import { useEffect, useMemo, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { jsonToDiagramFile, normalizeDoc } from '../io';
import { Icon } from './icons';
import { useUI } from './uiState';
import { fuzzyScore } from './util';
import { SAVED_DIAGRAMS_EVENT } from '../io/savedDiagrams';
import {
  deleteFromLibrary,
  librarySnapshot,
  loadFromLibrary,
  refreshLibrary,
  type SavedDiagramSummary,
} from '../io/savedLibrary';

export interface FigureEntry {
  num: number;
  slug: string;
  title: string;
  kicker?: string;
  nodeCount: number;
  edgeCount: number;
}

import { FIGURE_INDEX, getFigure } from '../figures';
import { DOC_FIGURES, docFigureForVector, prefetchDocFigures } from '../docFigures';
import type { DocFigure } from '../docFigures';
import { openVectorForDocFigure, placeDocFigureNode, placeDocFigureUnderlay } from '../docFigures/place';
import { initWorkspaceFeature } from '../workspace';

// The Shell imports this module, so this is the one import the folder
// workspace needs to register its panel and commands in every build.
initWorkspaceFeature();

let indexCache: FigureEntry[] | null = null;

/** Fetch and load a figure, guarding unsaved work. */
export async function loadFigure(entry: FigureEntry, confirmDirty = true): Promise<boolean> {
  const st = useEditor.getState();
  const notify = useUI.getState().notify;
  if (confirmDirty && st.dirty) {
    const ok = await useUI.getState().confirm('Open figure', `Discard unsaved changes in “${st.doc.title}” and load “${entry.title}”?`, 'Open figure');
    if (!ok) return false;
  }
  try {
    // figures are bundled at build time; fall back to fetch for hot-added files
    const bundled = getFigure(entry.slug);
    if (bundled) {
      useEditor.getState().loadDoc(bundled);
      notify(`Loaded Figure ${entry.num} — ${bundled.title}`);
      return true;
    }
    const res = await fetch(`figures/${entry.slug}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = normalizeDoc(await res.json());
    if (!parsed.ok) throw new Error(parsed.error);
    useEditor.getState().loadDoc(parsed.doc);
    notify(`Loaded Figure ${entry.num} — ${parsed.doc.title}`);
    return true;
  } catch (err) {
    notify(`Could not load ${entry.slug}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

export function useFigureIndex(): { figures: FigureEntry[]; error: string | null; loading: boolean } {
  const [figures] = useState<FigureEntry[]>(() => {
    indexCache = indexCache ?? (FIGURE_INDEX as FigureEntry[]);
    return indexCache;
  });
  return { figures, error: null, loading: false };
}

const savedIndex = (): SavedDiagramSummary[] => {
  try { return librarySnapshot(); } catch { return []; }
};

async function loadLocalDiagram(entry: SavedDiagramSummary): Promise<boolean> {
  const st = useEditor.getState();
  if (st.dirty && !(await useUI.getState().confirm('Open saved diagram', `Discard unsaved changes in “${st.doc.title}” and open “${entry.title}”?`, 'Open diagram'))) return false;
  try {
    const file = await loadFromLibrary(entry.id);
    if (!file) throw new Error('The saved entry no longer exists');
    const parsed = jsonToDiagramFile(JSON.stringify(file));
    if (!parsed.ok) throw new Error(parsed.error);
    st.loadFile(parsed.file);
    useUI.getState().notify(`Opened “${entry.title}” from Figures › My diagrams`);
    return true;
  } catch (err) {
    useUI.getState().notify(`Could not open saved diagram: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * The document's own rendered figures, next to the editable rebuilds.
 *
 * This is the half of the library that was missing: every picture the A9
 * specification actually prints, in caption order, each one knowing which
 * editable figure it belongs with. Clicking a row drops the picture on the
 * page; "Trace" drops it locked and dimmed underneath so the redraw lands at
 * the right scale; "Edit" opens the vector twin.
 */
function DocImageRow({ f }: { f: DocFigure }): JSX.Element {
  return (
    <div className="docfig-row" data-doc-figure={f.num}>
      <button
        type="button"
        className="docfig-main"
        title={`${f.caption}\nClick to place the document's own picture (${f.width}×${f.height})`}
        onClick={() => { void placeDocFigureNode(f.num); }}
      >
        <img className="docfig-thumb" src={f.thumb} alt="" aria-hidden="true" loading="lazy" />
        <span className="fig-body">
          <span className="fig-t">Figure {f.num}. {f.title}</span>
          <span className="fig-m">{f.rid} · {f.width}×{f.height} · {(f.bytes / 1024).toFixed(0)} KB</span>
        </span>
      </button>
      <span className="docfig-acts">
        <button
          type="button"
          className="mini"
          title="Place it locked, dimmed and behind everything at the document's own size, to redraw over"
          onClick={() => { void placeDocFigureUnderlay(f.num); }}
        >Trace</button>
        {f.vectorSlug ? (
          <button
            type="button"
            className="mini primary"
            data-vector={f.vectorSlug}
            title={`Open the editable version — ${f.vectorTitle ?? f.vectorSlug}`}
            onClick={() => { void openVectorForDocFigure(f.num); }}
          >Edit</button>
        ) : null}
      </span>
    </div>
  );
}

export default function FigureBrowser(): JSX.Element {
  const { figures, error, loading } = useFigureIndex();
  const [q, setQ] = useState('');
  const [saved, setSaved] = useState(savedIndex);
  const currentTitle = useEditor((s) => s.doc.title);
  const [showDocs, setShowDocs] = useState(true);

  const hasVectors = figures.length > 0;
  const hasDocImages = DOC_FIGURES.length > 0;
  const hasLibrary = hasVectors || hasDocImages;

  useEffect(() => { if (hasDocImages) prefetchDocFigures(); }, [hasDocImages]);

  useEffect(() => {
    const refresh = () => setSaved(savedIndex());
    globalThis.addEventListener(SAVED_DIAGRAMS_EVENT, refresh);
    globalThis.addEventListener('storage', refresh);
    return () => {
      globalThis.removeEventListener(SAVED_DIAGRAMS_EVENT, refresh);
      globalThis.removeEventListener('storage', refresh);
    };
  }, []);

  const list = useMemo(() => {
    if (!q.trim()) return figures;
    return figures
      .map((f) => ({ f, s: Math.max(fuzzyScore(q, f.title), fuzzyScore(q, `figure ${f.num}`), fuzzyScore(q, f.slug)) }))
      .filter((r) => r.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((r) => r.f);
  }, [figures, q]);

  const docList = useMemo(() => {
    const query = q.trim();
    if (!query) return DOC_FIGURES;
    // "17", "figure 17" and "fig17" all mean Figure 17 and nothing else — a
    // bare number must not also fuzzy-match every caption containing a 1 and
    // a 7. Anything else is matched against the caption and the cross-link.
    const bare = query.replace(/^(figure|fig)\s*/i, '').trim();
    if (/^\d+$/.test(bare)) return DOC_FIGURES.filter((f) => f.num === Number(bare));
    return DOC_FIGURES.filter((f) => fuzzyScore(query, f.caption) >= 0
      || (f.vectorSlug ? fuzzyScore(query, f.vectorSlug) >= 0 : false));
  }, [q]);

  const savedList = useMemo(() => {
    if (!q.trim()) return saved;
    return saved.filter((entry) => fuzzyScore(q, entry.title) >= 0);
  }, [saved, q]);

  const removeSaved = async (entry: SavedDiagramSummary): Promise<void> => {
    const ok = await useUI.getState().confirm('Delete saved diagram', `Delete “${entry.title}” from My diagrams? This does not delete exported files.`, 'Delete');
    if (!ok) return;
    try {
      await deleteFromLibrary(entry.id);
      await refreshLibrary();
      useUI.getState().notify(`Deleted “${entry.title}” from My diagrams`);
    } catch (err) {
      useUI.getState().notify(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="figures">
      <div className="panel-search">
        <Icon name="search" size={13} />
        <input
          className="inp"
          placeholder={hasLibrary ? 'Search figures and saved diagrams' : 'Search saved diagrams'}
          aria-label={hasLibrary ? 'Search figures and saved diagrams' : 'Search saved diagrams'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        {q ? (
          <button type="button" className="mini" onClick={() => setQ('')} title="Clear"><Icon name="close" size={11} /></button>
        ) : null}
      </div>

      <div className="panel-scroll">
        <div className="sect" style={{ padding: '8px 10px' }}>
          <div className="fig-section-head" style={{ padding: '0 0 6px' }}>
            <span>My diagrams</span>
            <span>{saved.length}</span>
          </div>
        {savedList.map((entry) => (
          <div className="fig-saved-row" key={entry.id}>
            <button
              type="button"
              className={'fig-row' + (entry.title === currentTitle ? ' current' : '')}
              aria-current={entry.title === currentTitle ? 'page' : undefined}
              title={`Saved ${new Date(entry.updatedAt).toLocaleString()}`}
              onClick={() => { void loadLocalDiagram(entry); }}
            >
              <span className="fig-num"><Icon name="save" size={13} /></span>
              <span className="fig-body">
                <span className="fig-t">{entry.title}</span>
                <span className="fig-m">{entry.pageCount} page{entry.pageCount === 1 ? '' : 's'} · {new Date(entry.updatedAt).toLocaleDateString()}</span>
              </span>
            </button>
            <button type="button" className="fig-delete" title={`Delete ${entry.title}`} aria-label={`Delete ${entry.title}`} onClick={() => { void removeSaved(entry); }}>
              <Icon name="trash" size={12} />
            </button>
          </div>
        ))}
        {!savedList.length ? <p className="empty">{saved.length ? `No saved diagram matches “${q}”.` : 'No saved diagrams yet. Save one from the Workspace tab — into a folder on disk, or into this browser.'}</p> : null}
        </div>

        {hasDocImages ? (
        <div className="sect" style={{ padding: '8px 10px' }}>
          <div className="fig-section-head" style={{ padding: '0 0 6px' }}>
            <span>Document images</span>
            <span>{docList.length}</span>
            <button
              type="button"
              className="mini"
              aria-expanded={showDocs}
              onClick={() => setShowDocs((v) => !v)}
              title={showDocs ? 'Hide the document images' : 'Show the document images'}
            >{showDocs ? 'Hide' : 'Show'}</button>
          </div>
          {showDocs ? docList.map((f) => <DocImageRow key={`doc-${f.num}`} f={f} />) : null}
          {showDocs && !docList.length ? <p className="empty">No document image matches “{q}”.</p> : null}
        </div>
        ) : null}

        <div className="sect" style={{ padding: '8px 10px' }}>
        {hasVectors ? (
          <div className="fig-section-head" style={{ padding: '0 0 6px' }}>
            <span>Bundled figures</span>
            <span>{figures.length}</span>
          </div>
        ) : null}
        {hasVectors && loading ? <p className="empty">Loading figure index…</p> : null}
        {hasVectors && error ? <p className="empty err">Figure index unavailable ({error}).</p> : null}
        {list.map((f) => {
          const orig = docFigureForVector(f.slug);
          return (
            <div className="fig-vec-row" key={f.slug}>
              <button
                type="button"
                className={'fig-row' + (f.title === currentTitle ? ' current' : '')}
                aria-current={f.title === currentTitle ? 'page' : undefined}
                title={f.kicker ?? f.title}
                onClick={() => { void loadFigure(f); }}
              >
                <span className="fig-num">{String(f.num).padStart(2, '0')}</span>
                <span className="fig-body">
                  <span className="fig-t">{f.title}</span>
                  <span className="fig-m">{f.nodeCount} nodes · {f.edgeCount} edges</span>
                </span>
              </button>
              {orig ? (
                <button
                  type="button"
                  className="fig-orig"
                  data-original-for={f.slug}
                  title={`Original in the document — ${orig.caption}\nClick to place it as a locked tracing underlay`}
                  aria-label={`Place the original document image for Figure ${f.num} as a tracing underlay`}
                  onClick={() => { void placeDocFigureUnderlay(orig.num); }}
                >
                  <img src={orig.thumb} alt="" aria-hidden="true" loading="lazy" />
                </button>
              ) : null}
            </div>
          );
        })}
        {hasVectors && !loading && !error && !list.length ? <p className="empty">No figure matches “{q}”.</p> : null}
        </div>
      </div>

      <footer className="panel-foot">
        {hasLibrary
          ? "Every bundled figure shows the document's own picture beside it — click that thumbnail to trace over the original."
          : (
            <>
              This build ships no diagram library. Your own diagrams live in the{' '}
              {/* it used to name the panel and leave the reader to find it, which
                  is how "saving to a folder is not an option" gets reported about
                  a panel that has three of them */}
              <button type="button" className="linkish"
                      onClick={() => useUI.getState().setLeftTab('workspace' as never)}>
                Workspace panel
              </button>
              {' '}— choose a folder there and every save writes a .json into it.
              Import brings in draw.io, Mermaid, PlantUML, Lucid or SVG.
            </>
          )}
      </footer>
    </div>
  );
}
