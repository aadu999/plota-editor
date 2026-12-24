/** Toolbar controls owned by the view feature: zoom presets and view toggles. */
import { useEffect, useRef, useState } from 'react';
import { useSettledView } from './useCanvasRect';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { Icon } from '../ui/icons';
import { VIcon, VIconButton } from './viewIcons';
import type { VIconName } from './viewIcons';
import { THEME_LABEL, THEME_MODES, resolveTheme } from '../ui/themeMode';
import { mod } from '../ui/util';
import { useMenuBodyClass } from '../ui/modalChrome';
import { matchPreset, ZOOM_PRESETS } from './zoom';
import { zoomFitDocument, zoomFitSelection, zoomFitWidth, zoomToPreset } from './zoomActions';
import { togglePresentation } from './Presentation';
import { openInteractiveStage } from './InteractiveStage';
import { BACKGROUND_LABEL, backgroundOf, nextBackground, type CanvasBackground } from './canvasBackground';
import { cycleCanvasBackground } from './canvasBackgroundActions';
import { applyDarkToDocument } from './darkCanvas';

function ZoomMenu(): JSX.Element {
  // follows the view once it settles — see `useSettledView`
  const zoom = useSettledView().zoom;
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useMenuBodyClass(open);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    // Capture phase, not bubble: the canvas stops propagation on its own
    // pointerdown, so a bubble-phase listener on `window` never saw a click on
    // the drawing — the menu stayed open behind whatever the user did next.
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const pick = (fn: () => void) => { setOpen(false); fn(); };

  return (
    <div className="drop" ref={wrap}>
      <button
        type="button"
        className={'ibtn has-label zoom-menu-btn' + (open ? ' active' : '')}
        title="Zoom presets"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="ibtn-l mono">{Math.round(zoom * 100)}%</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {open ? (
        <div className="drop-menu zoom-menu" role="menu">
          {ZOOM_PRESETS.map((p) => (
            <button key={p} type="button" role="menuitem"
                    className={'drop-item' + (matchPreset(zoom) === p ? ' on' : '')}
                    aria-checked={matchPreset(zoom) === p}
                    onClick={() => pick(() => zoomToPreset(p))}>
              <span className="drop-l mono">{Math.round(p * 100)}%</span>
              {p === 1 ? <span className="drop-h">{mod()}0</span> : null}
            </button>
          ))}
          <div className="drop-sep" />
          <button type="button" role="menuitem" className="drop-item" onClick={() => pick(zoomFitDocument)}>
            <span className="drop-l">Fit</span><span className="drop-h">{mod()}1</span>
          </button>
          <button type="button" role="menuitem" className="drop-item" onClick={() => pick(zoomFitWidth)}>
            <span className="drop-l">Fit width</span><span className="drop-h">Whole width in view</span>
          </button>
          <button type="button" role="menuitem" className="drop-item" onClick={() => pick(zoomFitSelection)}>
            <span className="drop-l">Fit selection</span><span className="drop-h">{mod()}2</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * One button cycles the canvas ground — dot grid (the default), line grid,
 * plain — because three states do not earn three buttons, and the title always
 * names both where you are and where the next click takes you.
 */
function BackgroundButton(): JSX.Element {
  // both halves are subscribed, so the label re-renders when either changes
  const showGrid = useEditor((s) => s.showGrid);
  const stored = useEditor((s) => s.doc.canvasBackground);
  const cur: CanvasBackground = showGrid ? backgroundOf(stored) : 'plain';
  const next = nextBackground(cur);
  return (
    <VIconButton
      icon={cur === 'dots' ? 'dots' : cur === 'lines' ? 'lineGrid' : 'plain'}
      active={cur !== 'plain'}
      title={`Canvas background: ${BACKGROUND_LABEL[cur].toLowerCase()} — click for ${BACKGROUND_LABEL[next].toLowerCase()} (Shift B)`}
      onClick={cycleCanvasBackground}
    />
  );
}


/**
 * Everything about how things look, behind one control.
 *
 * Reported as "the dark light mode switch appears multiple places", and it did
 * — three *different* ideas all presented as "dark":
 *
 *   1. the application's own light/dark, which repaints the chrome;
 *   2. the dark-canvas preview, which dims the drawing on screen only;
 *   3. `Apply dark canvas to the document theme`, which actually rewrites the
 *      document and therefore changes exports.
 *
 * Two of them sat side by side in the toolbar drawing near-identical crescents.
 * They are all still available — and the menus and the command palette still
 * carry them, because that is what menus are for — but the toolbar now has one
 * button, and opening it is what tells you the three apart.
 */
function AppearanceMenu(): JSX.Element {
  const themeMode = useUI((s) => s.themeMode);
  const dark = useUI((s) => s.darkCanvas);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useMenuBodyClass(open);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    // Capture phase, not bubble: the canvas stops propagation on its own
    // pointerdown, so a bubble-phase listener on `window` never saw a click on
    // the drawing — the menu stayed open behind whatever the user did next.
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const icon: VIconName = themeMode === 'light' ? 'sun' : themeMode === 'dark' ? 'moon' : 'systemTheme';
  const resolved = resolveTheme(themeMode);

  return (
    <div className="drop" ref={wrap}>
      <button
        type="button"
        className={'ibtn has-label' + (open ? ' active' : '')}
        title={`Appearance — ${THEME_LABEL[themeMode]}${themeMode === 'system' ? ` (currently ${resolved})` : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-view-btn={`appearance:${themeMode}`}
        onClick={() => setOpen((o) => !o)}
      >
        <VIcon name={icon} />
        <span className="ibtn-l">{THEME_LABEL[themeMode]}</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {open ? (
        <div className="drop-menu appearance-menu" role="menu" aria-label="Appearance">
          <div className="drop-gt">This app</div>
          {THEME_MODES.map((m) => (
            <button key={m} type="button" role="menuitemradio" aria-checked={themeMode === m}
                    className={'drop-item' + (themeMode === m ? ' on' : '')}
                    data-appearance={m}
                    onClick={() => { setOpen(false); useUI.getState().setThemeMode(m); }}>
              <span className="drop-l">{THEME_LABEL[m]}</span>
              {m === 'system' ? <span className="drop-h">follows your machine — {resolveTheme('system')}</span> : null}
            </button>
          ))}
          <div className="drop-sep" />
          <div className="drop-gt">This drawing</div>
          <button type="button" role="menuitemcheckbox" aria-checked={dark}
                  className={'drop-item' + (dark ? ' on' : '')}
                  data-appearance="canvas"
                  onClick={() => { setOpen(false); useUI.getState().toggleDarkCanvas(); }}>
            <span className="drop-l">Dark canvas preview{dark ? ' ✓' : ''}</span>
            <span className="drop-h">On screen only — exports keep the document&apos;s colours (Alt D)</span>
          </button>
          <button type="button" role="menuitem" className="drop-item"
                  data-appearance="document"
                  onClick={() => { setOpen(false); applyDarkToDocument(); }}>
            <span className="drop-l">Apply dark to the document…</span>
            <span className="drop-h">Rewrites the document theme, so exports change too</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Rulers, canvas ground and presentation (deduplicated: snap, zoom, minimap and search live in their primary spots). */
export function ViewToggles(): JSX.Element {
  const rulers = useUI((s) => s.rulersOn);
  const ui = useUI;
  return (
    <div className="tb-group view-group">
      <BackgroundButton />
      <VIconButton icon="rulers" title="Rulers and guides — drag off a ruler to add a guide (Alt R)"
                   active={rulers} onClick={() => ui.getState().toggleRulers()} />
      <VIconButton icon="present" title="Presentation mode (F5)" testId="present"
                   onClick={togglePresentation} />
      <VIconButton icon="flow" title="Interactive walkthrough: animated flow, tour, click to focus (Shift F5)" testId="walkthrough"
                   onClick={() => { void openInteractiveStage(); }} />
    </div>
  );
}

/** The zoom readout with its presets. */
export function ViewZoom(): JSX.Element {
  return <ZoomMenu />;
}

/** The one appearance control. */
export function ViewAppearance(): JSX.Element {
  return <div className="tb-group"><AppearanceMenu /></div>;
}

/**
 * The whole view group in one piece. The main toolbar places the three parts
 * separately, so each can move into its overflow menu on a narrow window.
 */
export default function ViewToolbar(): JSX.Element {
  return (
    <div className="tb-group view-group">
      <ViewZoom />
      <ViewToggles />
      <span className="tb-sep" />
      <ViewAppearance />
    </div>
  );
}
