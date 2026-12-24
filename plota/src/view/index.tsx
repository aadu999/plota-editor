/**
 * View & navigation feature bundle: minimap, rulers + guides, presentation
 * mode, find-in-diagram, zoom ergonomics and the dark-canvas override.
 *
 * Everything is contributed through the command registry, plus one <ViewLayer/>
 * mounted by the toolbar (it renders through portals, so it adds nothing to
 * the toolbar's own layout).
 */
import { createPortal } from 'react-dom';
import type { JSX } from 'react';
import { registerCommands, registerOverlay } from '../ui/commandRegistry';
import { useUI } from '../ui/uiState';
import { useEditor } from '../engine/store';
import type { Doc } from '../engine/types';
import Minimap from './Minimap';
import Rulers from './Rulers';
import Presentation, { togglePresentation } from './Presentation';
import InteractiveStage, { openInteractiveStage } from './InteractiveStage';
import { DECK_TEMPLATES, openDeckTemplate } from '../present/openDeck';
import { pickPptxTemplate } from '../present/pptxImport';
import FindBar, { FindPulse } from './FindBar';
import { useCanvasWrap } from './useCanvasRect';
import { startDarkCanvasSync, applyDarkToDocument } from './darkCanvas';
import { startGuideSnapDriver } from './guideSnap';
import { BACKGROUND_LABEL, CANVAS_BACKGROUNDS } from './canvasBackground';
import { cycleCanvasBackground, setCanvasBackground } from './canvasBackgroundActions';
import { toggleConnectorsInFront } from './edgeLayerActions';
import { ZOOM_PRESETS } from './zoom';
import { THEME_LABEL, THEME_MODES } from '../ui/themeMode';
import { zoomFitDocument, zoomFitSelection, zoomFitWidth, zoomStep, zoomToPreset } from './zoomActions';

export { default as ViewToolbar } from './ViewToolbar';
export { ViewAppearance, ViewToggles, ViewZoom } from './ViewToolbar';

const editableTarget = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return !!el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

/** Change this page's slide settings (`Doc.present`) as one undo step. */
function setPresent(label: string, f: (p: NonNullable<Doc['present']>) => NonNullable<Doc['present']>): void {
  useEditor.getState().mutate(label, (d) => { d.present = f({ ...(d.present ?? {}) }); });
  useUI.getState().notify(`${label}: set on this page`);
}

function onKey(e: KeyboardEvent): void {
  const meta = e.metaKey || e.ctrlKey;
  const ui = useUI.getState();

  // never take a keystroke away from a text field or the inline node editor
  if (editableTarget(e.target) || (e.target as HTMLElement | null)?.closest?.('.dg-text-edit')) return;

  if (meta && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    e.stopImmediatePropagation();
    ui.setFindOpen(true);
    return;
  }

  if (e.key === 'F5' && !meta) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.shiftKey) void openInteractiveStage();
    else togglePresentation();
    return;
  }
  if (e.key === 'Escape' && ui.findOpen && !ui.presenting) {
    e.preventDefault();
    ui.setFindOpen(false);
    return;
  }
  if (meta && !e.shiftKey) {
    if (e.key === '1') { e.preventDefault(); e.stopImmediatePropagation(); zoomFitDocument(); return; }
    if (e.key === '2') { e.preventDefault(); e.stopImmediatePropagation(); zoomFitSelection(); return; }
  }
  if (!meta && e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'r') { e.preventDefault(); ui.toggleRulers(); return; }
    if (k === 'm') { e.preventDefault(); ui.toggleMinimap(); return; }
    if (k === 'd') { e.preventDefault(); ui.toggleDarkCanvas(); return; }
  }
}

/** Portalled chrome: rulers, guides, minimap, find bar, presentation controls. */
export function ViewLayer(): JSX.Element | null {
  const wrap = useCanvasWrap();
  if (!wrap) return null;
  return (
    <>
      {createPortal(
        <>
          <Rulers />
          <FindBar />
          <Minimap />
        </>, wrap)}
      {createPortal(<Presentation />, document.body)}
      {createPortal(<InteractiveStage />, document.body)}
    </>
  );
}

let started = false;

/** Idempotent: registers commands, overlays and global listeners once. */
export function initViewFeatures(): void {
  if (started) return;
  started = true;

  startDarkCanvasSync();
  startGuideSnapDriver();
  window.addEventListener('keydown', onKey, true);

  registerOverlay({
    id: 'view.findPulse',
    layer: 'canvas',
    order: 300,
    render: () => <FindPulse />,
  });

  registerCommands([
    ...ZOOM_PRESETS.map((p) => ({
      id: `view.zoom.${Math.round(p * 100)}`,
      title: `Zoom to ${Math.round(p * 100)}%`,
      group: 'View',
      keywords: 'zoom scale magnification',
      icon: 'zoomIn' as const,
      run: () => zoomToPreset(p),
    })),
    { id: 'view.zoom.in', title: 'Zoom in (next preset)', group: 'View', icon: 'zoomIn', run: () => zoomStep(1) },
    { id: 'view.zoom.out', title: 'Zoom out (previous preset)', group: 'View', icon: 'zoomOut', run: () => zoomStep(-1) },
    { id: 'view.fit', title: 'Zoom to fit', group: 'View', hint: 'Ctrl 1', icon: 'fit', run: zoomFitDocument },
    { id: 'view.fitWidth', title: 'Fit width', group: 'View', icon: 'fit', run: zoomFitWidth },
    {
      id: 'view.fitSelection', title: 'Zoom to selection', group: 'View', hint: 'Ctrl 2', icon: 'fit',
      enabled: () => useEditor.getState().sel.nodes.length > 0,
      run: zoomFitSelection,
    },
    { id: 'view.minimap', title: 'Toggle minimap', group: 'View', hint: 'Alt M', icon: 'grid', run: () => useUI.getState().toggleMinimap() },
    { id: 'view.rulers', title: 'Toggle rulers and guides', group: 'View', hint: 'Alt R', icon: 'grid', run: () => useUI.getState().toggleRulers() },
    { id: 'view.snapGuides', title: 'Toggle snap to guides', group: 'View', icon: 'magnet', run: () => useUI.getState().toggleSnapGuides() },
    ...CANVAS_BACKGROUNDS.map((b) => ({
      id: `view.background.${b}`,
      title: `Canvas background: ${BACKGROUND_LABEL[b].toLowerCase()}`,
      group: 'View' as const,
      icon: 'grid' as const,
      keywords: 'grid dots dot n8n background canvas ground plain lines',
      run: () => setCanvasBackground(b),
    })),
    { id: 'view.background.cycle', title: 'Cycle canvas background', group: 'View', hint: 'Shift B', icon: 'grid',
      keywords: 'grid dots background toggle', run: cycleCanvasBackground },
    // "there is no option to bring all connectors to front over the shape" —
    // the palette is how everything in this app is reachable, so the
    // document-level switch is here as well as on the toolbar and in the
    // Inspector's Canvas section.
    { id: 'view.edgesOnTop', title: 'Connectors in front of shapes', group: 'View', icon: 'front',
      keywords: 'connector edge line front top above bring to front z order hidden behind group lane container overlap',
      run: toggleConnectorsInFront },
    { id: 'view.clearGuides', title: 'Clear all guides', group: 'View', icon: 'trash', run: () => { useUI.getState().clearGuides(); useUI.getState().notify('Guides cleared'); } },
    { id: 'view.present', title: 'Presentation mode', group: 'View', hint: 'F5', icon: 'play', run: togglePresentation },
    ...DECK_TEMPLATES.map((t) => ({
      id: `present.new.${t.id}`,
      title: `New presentation: ${t.title.split('—').pop()?.trim() ?? t.id} theme`,
      group: 'File' as const,
      icon: 'play' as const,
      keywords: 'presentation deck slides keynote powerpoint pptx template theme',
      run: () => { void openDeckTemplate(t.id); },
    })),
    { id: 'present.importPptx', title: 'Use your own PowerPoint template (import .pptx)…', group: 'File', icon: 'play',
      keywords: 'presentation deck slides powerpoint pptx potx template theme brand import corporate skill agent',
      run: () => { void pickPptxTemplate(); } },
    // the page as a slide: its transition, its flow, its tour (Doc.present)
    ...(['none', 'fade', 'push', 'morph'] as const).map((t) => ({
      id: `present.transition.${t}`,
      title: `Slide transition: ${t === 'morph' ? 'Morph (shapes shared with the slide before move)' : t[0].toUpperCase() + t.slice(1)}`,
      group: 'View' as const, icon: 'play' as const,
      keywords: 'presentation slide transition morph fade push animation powerpoint keynote magic move',
      run: () => setPresent('Slide transition', (p) => ({ ...p, transition: t })),
    })),
    { id: 'present.flowClick', title: 'Slide flow: play step by step on click', group: 'View', icon: 'flow',
      keywords: 'presentation flow steps click build animation connectors order',
      run: () => { const ed = useEditor.getState(); if (!ed.doc.flow) ed.setDocFlow('comet', 'sequential'); setPresent('Flow on click', (p) => ({ ...p, flow: 'click' })); } },
    { id: 'present.flowAuto', title: 'Slide flow: play on its own', group: 'View', icon: 'flow',
      keywords: 'presentation flow loop auto animation connectors',
      run: () => setPresent('Flow on its own', (p) => ({ ...p, flow: 'auto' })) },
    { id: 'present.tour', title: 'Guided tour of this page (regions, then the key path)', group: 'View', icon: 'flow',
      keywords: 'present tour guided camera zoom regions walkthrough autoplay story',
      run: () => { void openInteractiveStage({ tour: true }); } },
    { id: 'view.walkthrough', title: 'Interactive walkthrough (animated flow, tour, focus)', group: 'View', hint: 'Shift F5', icon: 'flow',
      keywords: 'present animate animation flow tour story walkthrough focus zoom interactive play demo',
      run: () => { void openInteractiveStage(); } },
    { id: 'view.find', title: 'Find in diagram', group: 'View', hint: 'Ctrl F', icon: 'search', keywords: 'search text label', run: () => useUI.getState().setFindOpen(true) },
    { id: 'view.dark', title: 'Dark canvas preview (on screen only)', group: 'View', hint: 'Alt D', icon: 'info', keywords: 'dark theme night background preview drawing', run: () => useUI.getState().toggleDarkCanvas() },
    // the app's own light/dark, findable by the words people actually type
    ...THEME_MODES.map((m) => ({
      id: `view.appearance.${m}`,
      title: `Appearance: ${THEME_LABEL[m]}`,
      group: 'View' as const,
      icon: 'info' as const,
      keywords: 'appearance theme light dark mode system chrome ui',
      run: () => useUI.getState().setThemeMode(m),
    })),
    {
      id: 'view.darkToDocument', title: 'Apply dark to the document theme (changes exports)',
      group: 'View', icon: 'check', keywords: 'dark theme export opt in',
      run: applyDarkToDocument,
    },
  ]);
}
