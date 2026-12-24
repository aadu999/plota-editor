/**
 * The slide layout picker: every layout as a thumbnail drawn in the open
 * deck's own look (theme, brand kit, template), its name and what it is for.
 * "Add slide" puts the chosen layout after the slide in view; "Change layout"
 * re-lays out the slide in view, carrying its words over.
 */
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Button } from '../ui/bits';
import { useModalBodyClass } from '../ui/modalChrome';
import { useEditor } from '../engine/store';
import type { LayoutName } from './types.ts';
import { LAYOUT_ORDER, buildSlidePage, layoutLabel, layoutUse, sampleSlide } from './slideLayout.ts';
import { addSlide, changeLayout, currentLayout, deckLook, useSlideLayout } from './slideLayoutActions.ts';

type Thumbs = Partial<Record<LayoutName, string>>;

/** Each layout's sample, drawn in the deck's look, a few at a time so the dialog opens at once. */
function useThumbs(open: boolean): Thumbs {
  const [thumbs, setThumbs] = useState<Thumbs>({});
  useEffect(() => {
    if (!open) return;
    let live = true;
    setThumbs({});
    void (async () => {
      const deck = useEditor.getState().diagramFile();
      const look = await deckLook(deck);
      const { docToSvg } = await import('../io/exportSvg');
      for (const l of LAYOUT_ORDER) {
        if (!live) return;
        try {
          const { doc } = buildSlidePage(deck, sampleSlide(l), 1, look);
          const svg = docToSvg(doc, { embedFonts: false, watermark: false });
          const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          setThumbs((t) => ({ ...t, [l]: url }));
        } catch { /* that layout shows its name only */ }
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
    return () => { live = false; };
  }, [open]);
  return thumbs;
}

export default function SlideLayoutDialog(): JSX.Element | null {
  const mode = useSlideLayout((s) => s.mode);
  const set = useSlideLayout((s) => s.set);
  const activePageId = useEditor((s) => s.activePageId);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const thumbs = useThumbs(!!mode);
  const current = useMemo(() => (mode === 'change' ? currentLayout() : undefined), [mode, activePageId]);
  const first = useRef<HTMLButtonElement | null>(null);
  useModalBodyClass(!!mode);

  useEffect(() => { if (mode) { setQuery(''); setBusy(false); } }, [mode]);
  useEffect(() => {
    if (!mode) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); set(null); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [mode, set]);

  if (!mode) return null;
  const close = (): void => set(null);
  const q = query.trim().toLowerCase();
  const list = LAYOUT_ORDER.filter((l) => !q || l.includes(q) || layoutLabel(l).toLowerCase().includes(q) || layoutUse(l).toLowerCase().includes(q));
  const pick = async (l: LayoutName): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const ok = mode === 'add' ? await addSlide(l) : await changeLayout(l);
    setBusy(false);
    if (ok) close();
  };

  return (
    <div className="app-dialog-backdrop" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <section className="app-dialog slide-layouts" role="dialog" aria-modal="true" aria-labelledby="slide-layouts-title" data-testid="slide-layout-dialog">
        <h2 id="slide-layouts-title">{mode === 'add' ? 'Add a slide' : 'Change this slide’s layout'}</h2>
        <p>
          {mode === 'add'
            ? 'The new slide goes after the one in view, with sample content to replace.'
            : `Its title, notes and list are carried over to the new layout${current ? ` (now: ${layoutLabel(current)})` : ''}. Ctrl+Z undoes.`}
        </p>
        <input
          className="inp sl-search"
          placeholder="Search layouts: chart, timeline, compare…"
          aria-label="Search layouts"
          value={query}
          autoFocus
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' && list[0]) void pick(list[0]);
            if (e.key === 'ArrowDown') { e.preventDefault(); first.current?.focus(); }
          }}
        />
        <div className="sl-grid" role="listbox" aria-label="Slide layouts">
          {list.map((l, i) => (
            <button
              key={l}
              ref={i === 0 ? first : undefined}
              type="button"
              role="option"
              aria-selected={l === current}
              className={`sl-card${l === current ? ' on' : ''}`}
              data-layout={l}
              disabled={busy}
              title={layoutUse(l)}
              onClick={() => { void pick(l); }}
            >
              <span className="sl-thumb">{thumbs[l] ? <img src={thumbs[l]} alt="" draggable={false} /> : <span className="sl-wait" />}</span>
              <span className="sl-name">{layoutLabel(l)}{l === current ? <em> · current</em> : null}</span>
              <span className="sl-use">{layoutUse(l)}</span>
            </button>
          ))}
          {!list.length ? <p className="sl-none">No layout matches “{query}”.</p> : null}
        </div>
        <div className="app-dialog-actions">
          {mode === 'add' ? (
            <Button small title="A blank page, drawn by hand" onClick={() => { useEditor.getState().addPage(); close(); }}>Blank page</Button>
          ) : null}
          <Button small onClick={close}>Cancel</Button>
        </div>
      </section>
    </div>
  );
}
