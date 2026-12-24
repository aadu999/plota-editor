import { useEffect, useState } from 'react';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { clipboardDiagramPayload } from '../io/sniffDiagram';
import { pickAndImport } from '../ui/exporters';
import { openCommandBar } from '../ai/init';
import { DECK_TEMPLATES, FEATURED_DECKS, openDeckTemplate } from '../present/openDeck';
import { pickPptxTemplate, usePptxImport } from '../present/pptxImport';
import { TEMPLATE_LIBRARY_EVENT, listTemplates, type TemplateEntry } from '../present/templateLibrary';
import { deleteFlow, newDeckFrom, showTemplatesPanel } from '../present/templateActions';

/** the swatch each deck theme shows on the start card */
const DECK_SWATCH: Record<string, string> = {
  aero: 'linear-gradient(135deg,#0B2A5B,#1F6FEB)',
  studio: 'linear-gradient(135deg,#F5F1EA,#E4572E)',
  midnight: 'linear-gradient(135deg,#0B1020,#3B82F6)',
  paper: 'linear-gradient(135deg,#FBF8F3,#A23B1E)',
  ember: 'linear-gradient(135deg,#17110E,#FB923C)',
  ocean: 'linear-gradient(135deg,#0B2545,#0369A1)',
  mono: 'linear-gradient(135deg,#FFFFFF 50%,#000000 50%)',
};

const deckName = (title: string, id: string): string => title.split('—').pop()?.trim() ?? id;

interface EmptyCanvasStateProps {
  hasQuickInsert: boolean;
  onStartDrawing: () => void;
}

/**
 * Inviting, non-blocking studio launchpad shown only while the canvas is empty.
 * Automatically disappears as soon as the first node or connector is added.
 */
export default function EmptyCanvasState({ hasQuickInsert, onStartDrawing }: EmptyCanvasStateProps) {
  const nodeCount = useEditor((s) => Object.keys(s.doc.nodes).length);
  const edgeCount = useEditor((s) => Object.keys(s.doc.edges).length);
  const editingText = useEditor((s) => s.editingText);
  const docId = useEditor((s) => s.doc.id);
  const presenting = useUI((s) => s.presenting);

  const [dismissed, setDismissed] = useState(false);
  const [text, setText] = useState('');
  const [userThemes, setUserThemes] = useState<TemplateEntry[]>([]);
  const importing = usePptxImport((s) => s.busy);

  // templates imported from PowerPoint, kept in the browser
  useEffect(() => {
    let live = true;
    const load = (): void => { void listTemplates().then((l) => { if (live) setUserThemes(l.slice(0, 4)); }, () => undefined); };
    load();
    window.addEventListener(TEMPLATE_LIBRARY_EVENT, load);
    return () => { live = false; window.removeEventListener(TEMPLATE_LIBRARY_EVENT, load); };
  }, []);
  const [moreDecks, setMoreDecks] = useState(false);

  // Reset dismissal when a brand-new blank document is created
  useEffect(() => {
    setDismissed(false);
    setText('');
  }, [docId]);

  if (nodeCount > 0 || edgeCount > 0 || editingText || hasQuickInsert || presenting || dismissed) {
    return null;
  }

  const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘' : 'Ctrl+';

  const handleGenerate = (): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (clipboardDiagramPayload(trimmed, '')) {
      const dt = new DataTransfer();
      dt.setData('text/plain', trimmed);
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return;
    }
    // Plain-language flow or outline: route via AI command bar / outline builder
    void import('../ai/copilotStore').then(({ useCopilot }) => {
      const cp = useCopilot.getState();
      if (typeof cp.fromOutline === 'function') {
        cp.fromOutline(trimmed);
      } else {
        openCommandBar();
      }
    }).catch(() => {
      openCommandBar();
    });
  };

  return (
    <div className="empty-stage" aria-label="Empty canvas quick start">
      <div className="empty-card">
        <div className="empty-head">
          <div>
            <h2 className="empty-title">Start a diagram</h2>
            <p className="empty-sub">Paste Mermaid, Terraform, Docker Compose, SQL, or start from a template.</p>
          </div>
          <button
            type="button"
            className="empty-close"
            title="Hide quick start"
            aria-label="Hide quick start"
            onClick={() => setDismissed(true)}
          >
            ×
          </button>
        </div>

        <div className="empty-prompt">
          <textarea
            className="empty-textarea"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                handleGenerate();
              }
            }}
            placeholder="Paste Mermaid / Terraform / SQL, or describe a flow (e.g. Client -> API -> Postgres)…"
          />
          <div className="empty-prompt-bar">
            <span className="empty-hint">
              <kbd>{mod}V</kbd> paste anywhere · Double-click or <kbd>/</kbd> to insert
            </span>
            <button
              type="button"
              className="empty-go"
              disabled={!text.trim()}
              onClick={handleGenerate}
            >
              Generate
            </button>
          </div>
        </div>

        <div className="empty-grid">
          <button
            type="button"
            className="empty-action"
            onClick={() => useUI.getState().setLeftTab('figures')}
          >
            <span className="empty-action-t">Figures &amp; Templates</span>
            <span className="empty-action-d">AWS, Microservices, ERD &amp; Flows</span>
          </button>
          <button
            type="button"
            className="empty-action"
            onClick={() => openCommandBar()}
          >
            <span className="empty-action-t">Describe with AI</span>
            <span className="empty-action-d">Generate from text ({mod}I)</span>
          </button>
          <button
            type="button"
            className="empty-action"
            onClick={() => void pickAndImport()}
          >
            <span className="empty-action-t">Import File or Image</span>
            <span className="empty-action-d">Mermaid, draw.io, .tf, PNG/SVG</span>
          </button>
          <button
            type="button"
            className="empty-action"
            onClick={() => {
              setDismissed(true);
              onStartDrawing();
            }}
          >
            <span className="empty-action-t">Draw Manually</span>
            <span className="empty-action-d">Pick a shape on the blank sheet</span>
          </button>
        </div>

        <div className="empty-decks" aria-label="Start a presentation">
          <span className="empty-decks-t">Start a presentation</span>
          {DECK_TEMPLATES.filter((t) => FEATURED_DECKS.includes(t.id)).map((t) => (
            <button key={t.id} type="button" className="empty-deck" title={`${t.description}: ${t.slides} ready-made slides`}
                    onClick={() => { setDismissed(true); void openDeckTemplate(t.id); }}>
              <span className="empty-deck-sw" style={{ background: DECK_SWATCH[t.id] ?? 'var(--c-accent)' }} aria-hidden="true" />
              <span>{deckName(t.title, t.id)}</span>
            </button>
          ))}
          {userThemes.map((u) => (
            <button key={u.id} type="button" className="empty-deck"
                    title={`${u.name}: your presentation template (${u.facts.fonts.head} / ${u.facts.fonts.body}) · right-click to delete`}
                    onClick={() => { setDismissed(true); void newDeckFrom(u.id); }}
                    onContextMenu={(e) => { e.preventDefault(); void deleteFlow(u); }}>
              <span className="empty-deck-sw" style={{ background: `linear-gradient(135deg,${u.facts.colors.primary},${u.facts.colors.accent})` }} aria-hidden="true" />
              <span>{u.name}</span>
            </button>
          ))}
          <button type="button" className="empty-deck import" disabled={importing}
                  title="Use your own PowerPoint template: its colours, fonts, logo and layouts become a Plota deck theme and, if you like, an agent skill"
                  onClick={() => { void pickPptxTemplate(); }}>
            <span>{importing ? 'Reading template…' : 'Import .pptx template…'}</span>
          </button>
          <button type="button" className="empty-deck" title="Every presentation template: yours and the built-in themes"
                  onClick={() => { setDismissed(true); showTemplatesPanel(); }}>
            <span>All templates…</span>
          </button>
          {DECK_TEMPLATES.length > FEATURED_DECKS.length && (
            <button type="button" className="empty-deck empty-deck-more" aria-expanded={moreDecks}
                    aria-controls="empty-deck-picker" onClick={() => setMoreDecks((v) => !v)}>
              More…
            </button>
          )}
          {moreDecks && (
            <div id="empty-deck-picker" className="empty-deck-picker" role="group" aria-label="All presentation themes">
              {DECK_TEMPLATES.map((t) => (
                <button key={t.id} type="button" className="empty-deck-pick" title={`${t.description}: ${t.slides} ready-made slides`}
                        onClick={() => { setDismissed(true); void openDeckTemplate(t.id); }}>
                  <span className="empty-deck-sw" style={{ background: DECK_SWATCH[t.id] ?? 'var(--c-accent)' }} aria-hidden="true" />
                  <span className="empty-deck-pick-t">{deckName(t.title, t.id)}</span>
                  <span className="empty-deck-pick-d">{t.description.split('—').pop()?.trim()}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
