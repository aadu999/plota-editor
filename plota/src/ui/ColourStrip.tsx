/**
 * The paint strip, outside the context menu.
 *
 * There are three ways to recolour a selection and all three show the *same*
 * strip, built by the same pure function (`paintStrip` in `menuModel.ts`):
 *
 *   • right-click → the strip is pinned at the top of the menu;
 *   • the Inspector → `<ColourStrip />` sits above the Style fields;
 *   • Alt+C → `<ColourPopover />` floats it over the canvas.
 *
 * Only the roles differ. Inside a menu a swatch is a `menuitemradio`; here it
 * is a `radio` in a `radiogroup`, because this is a panel, not a menu. Either
 * way every control carries a spoken name — a bare colour chip with no
 * `aria-label` is a button that reads as nothing at all.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { useUI } from './uiState';
import { styleClip } from '../style/formatPainter';
import { mod } from './util';
import { paintStrip } from './menuModel';
import type { MenuActionId, MenuCtx, MenuEntry } from './menuModel';
import { runMenuAction } from './menuActions';
import { recentColours, subscribeRecentColours } from './recentColours';
import { listCommands } from './commandRegistry';
import { applyFillOpacityToSelection } from '../colour/actions';
import { fillAlpha } from '../colour/transparency';
import '../colour/transparency.css';

/** A cut-down `MenuCtx` — `paintStrip` only reads the theme and the recents. */
function stripContext(nodes: string[], edges: string[]): MenuCtx {
  const st = useEditor.getState();
  const ui = useUI.getState();
  const clip = styleClip();
  return {
    source: nodes.length ? 'node' : 'edge',
    doc: st.doc,
    sel: { nodes, edges },
    mod: mod(),
    hasClipboard: false,
    hasStyleClip: !!clip,
    canUndo: st.past.length > 0,
    canRedo: st.future.length > 0,
    showGrid: st.showGrid,
    snap: st.snap,
    darkCanvas: ui.darkCanvas,
    commands: listCommands().map((c) => ({ id: c.id, title: c.title, group: c.group, enabled: true })),
    recentColours: recentColours(),
  };
}

interface StripProps {
  /** override the selection the strip paints; defaults to the live selection */
  nodes?: string[];
  edges?: string[];
  /** called after an action runs — the popover closes itself on it */
  onApplied?: () => void;
  compact?: boolean;
}

export function ColourStrip({ nodes, edges, onApplied, compact }: StripProps): JSX.Element | null {
  const sel = useEditor((s) => s.sel);
  const doc = useEditor((s) => s.doc);
  const [, bump] = useState(0);
  useEffect(() => subscribeRecentColours(() => bump((n) => n + 1)), []);

  const nodeIds = nodes ?? sel.nodes;
  const edgeIds = edges ?? sel.edges;

  const entries = useMemo<MenuEntry[]>(() => {
    if (!nodeIds.length && !edgeIds.length) return [];
    const ctx = stripContext(nodeIds, edgeIds);
    const ns = nodeIds.map((i) => doc.nodes[i]).filter(Boolean);
    const es = edgeIds.map((i) => doc.edges[i]).filter(Boolean);
    return paintStrip(ctx, ns, es).entries;
    // `doc` is in the deps so a recolour immediately re-marks the active chip
  }, [nodeIds, edgeIds, doc]);

  const run = useCallback((action: MenuActionId, arg?: string) => {
    runMenuAction(action, { nodes: nodeIds, edges: edgeIds, arg });
    onApplied?.();
  }, [nodeIds, edgeIds, onApplied]);

  // The alpha the whole selection agrees on; a mixed selection shows the
  // first shape's, which is what every other control in this strip does.
  const alpha = useMemo(() => {
    const first = nodeIds.map((i) => doc.nodes[i]).find(Boolean);
    if (!first) return null;
    const base = doc.theme.node[first.styleKey ?? first.kind] ?? doc.theme.node.process ?? {};
    return fillAlpha({ ...base, ...(first.style ?? {}) });
  }, [nodeIds, doc]);

  if (!entries.length) return null;

  return (
    <div className={'paint-strip' + (compact ? ' compact' : '')}>
      {entries.map((e) => {
        if (e.kind === 'swatches') {
          return (
            <div key={e.id}>
            <div className="ctx-swatch-row" role="radiogroup" aria-label={e.label}>
              <div className="ctx-swatch-lbl">{e.label}</div>
              <div
                className="ctx-swatch-grid"
                style={{ gridTemplateColumns: `repeat(${e.columns ?? e.swatches.length}, 1fr)` }}
              >
                {e.swatches.map((sw) => (sw.custom ? (
                  <span key={sw.id} className="ctx-swatch ctx-swatch-custom" title={sw.name}>
                    <input
                      type="color"
                      aria-label={sw.name}
                      data-strip-id={sw.id}
                      defaultValue={sw.value}
                      className="ctx-colour-input"
                      onChange={(ev) => run(sw.action, ev.target.value)}
                    />
                    <span className="ctx-swatch-name">{sw.name}</span>
                  </span>
                ) : (
                  <button
                    key={sw.id}
                    type="button"
                    role="radio"
                    aria-checked={!!sw.active}
                    aria-label={sw.name}
                    title={sw.name}
                    data-strip-id={sw.id}
                    className={'ctx-swatch' + (sw.active ? ' on' : '') + (sw.none ? ' none' : '')}
                    style={sw.none ? undefined : { background: sw.value }}
                    onClick={() => run(sw.action, sw.value)}
                  >
                    <span className="ctx-swatch-name">{sw.name}</span>
                  </button>
                )))}
              </div>
            </div>
            {/* Partial transparency belongs with the fill swatches: the grid
                offers 0% and 100%, and this is every value in between. */}
            {e.id === 'fill-swatches' && alpha !== null && (
              <div className="tf-row">
                <span className="tf-lbl" id="tf-fill-op">Opacity</span>
                <input
                  type="range" className="tf-range" min={0} max={100} step={5}
                  value={Math.round(alpha * 100)}
                  aria-labelledby="tf-fill-op"
                  data-strip-id="fill-opacity"
                  onChange={(ev) => {
                    applyFillOpacityToSelection(Number(ev.target.value) / 100, nodeIds);
                    onApplied?.();
                  }}
                />
                <span className="tf-val">{Math.round(alpha * 100)}%</span>
              </div>
            )}
            </div>
          );
        }
        if (e.kind === 'chips') {
          return (
            <div key={e.id} className="ctx-chip-row wrap" role="radiogroup" aria-label={e.label}>
              {e.chips.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={!!c.active}
                  aria-label={c.name ?? c.label}
                  title={c.name ?? c.label}
                  data-strip-id={c.id}
                  className={'ctx-chip' + (c.active ? ' on' : '')}
                  onClick={() => run(c.action, c.arg)}
                >
                  {c.sample ? <span className={`ctx-line-sample ${c.sample}`} aria-hidden="true" /> : null}
                  <span>{c.label}</span>
                </button>
              ))}
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}

/** The combo that floats the strip over the canvas. */
export const COLOUR_STRIP_COMBO = 'Alt+C';

/**
 * Alt+C — the third route to a colour. Floats the strip near the middle of the
 * canvas so it needs no pointer at all; Escape dismisses it.
 */
export function ColourPopover(): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const sel = useEditor((s) => s.sel);
  const has = sel.nodes.length > 0 || sel.edges.length > 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (typing) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => { if (!has) setOpen(false); }, [has]);

  if (!open || !has) return null;
  return (
    <div className="colour-pop-layer" onPointerDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="colour-pop" role="dialog" aria-label="Colour and line style">
        <header className="colour-pop-head">
          <span>Colour</span>
          <button type="button" className="colour-pop-x" aria-label="Close the colour strip" onClick={() => setOpen(false)}>×</button>
        </header>
        <ColourStrip compact />
      </div>
    </div>
  );
}
