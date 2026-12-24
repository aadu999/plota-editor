/**
 * Application shell. The canvas developer drops their component in as children:
 *
 *   <Shell><DiagramCanvas /></Shell>
 *
 * Everything else (toolbar, panels, status bar, command palette, context-menu
 * provider) is supplied here. The canvas gets the `.dg-canvas` box, which is
 * also what the exporters and viewport helpers measure.
 */
import { useEffect, useReducer } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useEditor } from '../engine/store';
import type { Vec } from '../engine/types';
import Toolbar from './Toolbar';
import ShapePalette from './ShapePalette';
import IconBrowser from './IconBrowser';
import ImageTools, { ImageIntake } from './ImageTools';
import FigureBrowser from './FigureBrowser';
import Inspector from './Inspector';
import StatusBar from './StatusBar';
import { LiveRoot } from '../live/LiveUI';
import CommandPalette from './CommandPalette';
import { ContextMenuProvider } from './ContextMenu';
import { Icon } from './icons';
import type { IconName } from './icons';
import { DEFAULT_LEFT_WIDTH, DEFAULT_RIGHT_WIDTH, useUI } from './uiState';
import { reportFailure } from './failures';
import { listPanels, subscribeRegistry } from './commandRegistry';
import { canvasSize, fitOpenedViewport, zoomFitViewport } from './util';
import { fitsOnOpen } from './responsive';
import AppDialog from './AppDialog';
import PptxTemplateDialog from '../present/PptxTemplateDialog';
import SaveTemplateDialog from '../present/SaveTemplateDialog';
import SlideLayoutDialog from '../present/SlideLayoutDialog';
import { initTemplateFeatures } from '../present/templatesFeature';
import { initHelpFeatures } from './helpFeature';
import { HelpDialog } from './HelpPanel';
import PageStrip from './PageStrip';
import { pickAndImport, reportImportProgress, saveToLibrary } from './exporters';
import { setSystemPaste } from './menuActions';
import { useExportDialog } from './ExportDialog';
import { matchShortcut } from './shortcuts';
import { copySelection, cutSelection, hasClipboard, inAppClipboardIsNewer, pasteClipboard, runMenuAction } from './menuActions';
import { viewportZoomBlocked, viewportZoomKey, viewportZoomWheel } from './viewportZoomInput';
import { wheelViewport } from '../view/zoomActions';
import { cachedClientRect } from '../view/useCanvasRect';
import { clipboardDiagramPayload, isEditablePasteTarget } from './clipboardDiagram';
import type { ClipboardDiagramPayload } from './clipboardDiagram';
import { importClipboardDiagram } from '../io/importClipboard';
import { offerSplit } from '../layout/splitViews';
import { importedToDoc } from '../io/importedDiagram';
import { mergeDiagramContent } from '../io/mergeDiagramContent';
import { adoptDeclaredAxis } from '../layout/axis';
import { adoptDeclaredTitle } from '../workspace/names';
import { adoptEdgesInFront } from '../view/edgeLayers';
import { growPageForNodes, placeArrival } from '../io/pageFit';
import { routedExtent } from '../layout/routedMetrics';
import { BANNER_H } from '../branding/model';
import { viewCentre } from '../assets/images';
import './styles.css';
import './responsive.css';
import { inspectorFollowsSelection, startResponsive, useDevice } from './responsive';
import { MobileDock, SheetGrip, showSheet } from './MobileDock';
import { createAutoHideController, isEditableElement } from './autoHidePanes';
import type { AutoHideController, PaneSide } from './autoHidePanes';
import { useCopilot } from '../ai/copilotStore';

// the Presentations panel and the template commands (src/present/templatesFeature.ts)
initTemplateFeatures();

// `data-ff` on <html> before the first paint, so a phone never flashes the
// desktop arrangement
startResponsive();

/**
 * Chrome-level shortcuts only. Anything that edits the document (undo, delete,
 * clipboard, nudges) belongs to the canvas so the two never fight.
 */
function useChromeShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const ui = useUI.getState();
      const zoomAction = viewportZoomKey(e.key, meta);
      if (viewportZoomBlocked(!!ui.dialog, ui.cmdOpen, useExportDialog.getState().open)) {
        if (zoomAction) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (meta && e.key.toLowerCase() === 's') { e.preventDefault(); saveToLibrary(); return; }
      if (zoomAction) {
        e.preventDefault();
        const ed = useEditor.getState();
        const { w, h } = canvasSize();
        if (zoomAction === 'reset') ed.zoomTo(1, { x: w / 2, y: h / 2 });
        else ed.zoomTo(ed.view.zoom * (zoomAction === 'in' ? 1.2 : 1 / 1.2), { x: w / 2, y: h / 2 });
        return;
      }
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const ed = useEditor.getState();

      /**
       * Everything the menus advertise but nothing used to bind: the
       * clipboard trio, paste-in-place, the z-order pairs, the export dialog
       * and the import picker. `matchShortcut` (src/ui/shortcuts.ts) owns the
       * table so the hints and the bindings cannot drift apart.
       *
       * Ctrl/⌘+V only calls preventDefault when the in-app clipboard has
       * something: with an empty clipboard the native `paste` event is allowed
       * through so `useDiagramPaste` can still take a foreign diagram off the
       * system clipboard.
       */
      const chrome = matchShortcut(e);
      if (chrome) {
        const scope = { nodes: [...ed.sel.nodes], edges: [...ed.sel.edges] };
        switch (chrome) {
          case 'cut':
            if (!scope.nodes.length && !scope.edges.length) break;
            e.preventDefault(); cutSelection(); return;
          case 'copy':
            if (!scope.nodes.length && !scope.edges.length) break;
            e.preventDefault(); copySelection(scope); return;
          case 'paste':
            // the paste event decides which clipboard is newer (`useDiagramPaste`);
            // if the browser sends none, ours is pasted
            if (!hasClipboard()) break;
            pendingInAppPaste = setTimeout(() => { pendingInAppPaste = null; pasteClipboard(); }, 200);
            return;
          case 'pasteInPlace':
            if (!hasClipboard()) break;
            e.preventDefault(); pasteClipboard(undefined, true); return;
          case 'bringToFront':
          case 'sendToBack':
          case 'bringForward':
          case 'sendBackward':
            if (!scope.nodes.length && !scope.edges.length) break;
            e.preventDefault();
            runMenuAction(chrome, scope);
            return;
          case 'exportDialog':
            e.preventDefault(); useExportDialog.getState().setOpen(true); return;
          case 'importDiagram':
            e.preventDefault(); void pickAndImport(); return;
          default: break;
        }
      }

      if (e.key === 'Escape') {
        if (ui.cmdOpen) { e.preventDefault(); ui.setCmd(false); }
        else if (ui.aiOpen) { e.preventDefault(); ui.setAI(false); }
        return;
      }
      if (meta && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); zoomFitViewport(); return; }
      if (meta && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void (async () => {
          if (ed.dirty && !(await ui.confirm('New diagram', 'Discard the current unsaved diagram and create a new one?', 'Discard and create'))) return;
          ed.newDocument('Untitled diagram');
          ui.notify('New diagram created');
        })();
        return;
      }
      if (!meta && e.shiftKey && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        const ids = ed.sel.nodes;
        if (!ids.length) return;
        ed.mutate('Increase font size', (d) => {
          ids.forEach((id) => {
            const n = d.nodes[id];
            if (!n) return;
            const base = d.theme.node[n.styleKey ?? n.kind] ?? d.theme.node.process ?? {};
            const cur = n.style?.fontSize ?? base.fontSize ?? 15.5;
            n.style = { ...(n.style ?? {}), fontSize: Math.max(4, Math.round((Number(cur) + 1) * 2) / 2) };
          });
        });
        return;
      }
      if (!meta && (e.key === '-' || (e.shiftKey && e.key === '_'))) {
        e.preventDefault();
        const ids = ed.sel.nodes;
        if (!ids.length) return;
        ed.mutate('Decrease font size', (d) => {
          ids.forEach((id) => {
            const n = d.nodes[id];
            if (!n) return;
            const base = d.theme.node[n.styleKey ?? n.kind] ?? d.theme.node.process ?? {};
            const cur = n.style?.fontSize ?? base.fontSize ?? 15.5;
            n.style = { ...(n.style ?? {}), fontSize: Math.max(4, Math.round((Number(cur) - 1) * 2) / 2) };
          });
        });
        return;
      }
      if (meta) return;

      switch (e.key) {
        case 'v': case 'V': ed.setTool('select'); break;
        // H stays, as a STICKY pan: hold-Space (Canvas/spacePan.ts) is the
        // momentary gesture, so the key that is not held has to be the one
        // that latches. Pressing it again returns to Select, so H alone can
        // both enter and leave pan mode.
        case 'h': case 'H': ed.setTool(ed.tool === 'pan' ? 'select' : 'pan'); break;
        case 'c': ed.setTool('connect'); break;
        case 't': case 'T': ed.setTool('text'); break;
        case 's': ed.setPendingShape(ed.pendingShape); break;
        case 'g': ed.toggle('showGrid'); break;
        case 'G': ed.toggle('snap'); break;
        case 'r': case 'R': ed.toggle('avoidObstacles'); break;
        case 'j': case 'J': ed.toggle('edgeJumps'); break;
        case 'f': case 'F':
          if (!ed.doc.flow) { ui.setFlowPaused(false); ed.setDocFlow('comet', 'sequential'); }
          else ui.toggleFlowPaused();
          break;
        case '[': ui.toggleLeft(); break;
        case ']': ui.toggleInspector(); break;
        default: break;
      }
    };
    window.addEventListener('keydown', onKey, true);
    const onWheel = (e: WheelEvent) => {
      if (!viewportZoomWheel(e.ctrlKey, e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      const ui = useUI.getState();
      if (viewportZoomBlocked(!!ui.dialog, ui.cmdOpen, useExportDialog.getState().open)) return;
      // towards the pointer when it is over the canvas, as every canvas app does
      // (a remembered rect: measuring here would force the layout a zoom avoids)
      const svg = document.querySelector('.dg-svg');
      const r = svg ? cachedClientRect(svg) : undefined;
      const over = r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      // coalesced per frame, pinch-proportional, notches eased — `wheelZoom.ts`
      wheelViewport({
        deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, zoom: true,
        at: over ? { x: e.clientX - r!.left, y: e.clientY - r!.top }
          : (() => { const { w, h } = canvasSize(); return { x: w / 2, y: h / 2 }; })(),
      });
    };
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('wheel', onWheel, true);
    };
  }, []);
}

/**
 * Global paste of a *foreign* diagram (draw.io, Lucidchart, SVG, Mermaid,
 * PlantUML, our own JSON).
 *
 * A paste merges: the payload is parsed into a partial document, dropped near
 * the viewport centre with `mergeDiagramContent` (which also nudges it clear of
 * existing shapes) and left selected, all inside one undo entry. Replacing the
 * whole document is reserved for a complete `.diagram.json` pasted onto an
 * empty canvas. In-app copy/paste (`ContextMenu.pasteClipboard`) is untouched:
 * it uses its own in-memory clipboard and never reaches this handler.
 */
/** Ctrl+V's in-app paste, held until the paste event says which clipboard is newer. */
let pendingInAppPaste: ReturnType<typeof setTimeout> | null = null;

function useDiagramPaste(): void {
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const pending = pendingInAppPaste;
      if (pending) { clearTimeout(pending); pendingInAppPaste = null; }
      if (isEditablePasteTarget(event.target as HTMLElement | null)) return;
      const data = event.clipboardData;
      if (!data) { if (pending) pasteClipboard(); return; }
      const text = data.getData('text/plain');
      const payload = clipboardDiagramPayload(text, data.getData('text/html'));
      // shapes copied here are newer than what the system holds, or it holds no diagram
      if (hasClipboard() && (inAppClipboardIsNewer(text) || !payload)) {
        event.preventDefault();
        pasteClipboard();
        return;
      }
      if (!payload) return;
      event.preventDefault();
      // stop `ImageIntake` from also pasting the bitmap flavour these tools ship
      event.stopPropagation();
      void pasteDiagramPayload(payload);
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  }, []);
}

/**
 * Paste from the system clipboard without a paste event — the context menu's
 * "Paste here". Reads the HTML flavour too where the browser allows it, so a
 * draw.io or Lucid copy arrives as it does on ⌘V.
 */
async function pasteSystemClipboard(at?: Vec): Promise<boolean> {
  const notify = useUI.getState().notify;
  let text = '', html = '';
  try {
    if (navigator.clipboard?.read) {
      for (const item of await navigator.clipboard.read()) {
        if (item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
        if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
      }
    } else text = await navigator.clipboard.readText();
  } catch {
    try { text = await navigator.clipboard.readText(); } catch {
      if (hasClipboard()) { pasteClipboard(at); return true; }
      notify('The browser did not allow reading the clipboard — press ⌘V / Ctrl+V instead');
      return false;
    }
  }
  const payload = clipboardDiagramPayload(text, html);
  // whichever was copied last: shapes copied here, or a diagram copied elsewhere
  if (hasClipboard() && (inAppClipboardIsNewer(text) || !payload)) { pasteClipboard(at); return true; }
  if (!payload) { notify('Nothing on the clipboard that reads as a diagram'); return false; }
  return pasteDiagramPayload(payload);
}

/** Parse the payload, merge it into the current page and select what arrived. */
async function pasteDiagramPayload(payload: ClipboardDiagramPayload): Promise<boolean> {
  // "Creating the diagram…" while it is read, laid out and merged: a large
  // chart takes seconds, and the user should see that something is happening
  reportImportProgress('creating');
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return await pasteUnguarded(payload);
  } catch (err) {
    reportFailure('Paste', err);
    return false;
  } finally {
    reportImportProgress('ready');
  }
}

async function pasteUnguarded(payload: ClipboardDiagramPayload): Promise<boolean> {
  const notify = useUI.getState().notify;
  const result = await importClipboardDiagram(payload.text, payload.html ?? '');
  if (!result.ok) {
    notify(`Paste failed: ${result.error}`);
    return false;
  }

  const editor = useEditor.getState();
  const empty = !Object.keys(editor.doc.nodes ?? {}).length && !Object.keys(editor.doc.edges ?? {}).length;

  // whole-document replace only for a full document pasted onto a blank canvas
  if (result.doc && (result.source === 'json' || result.source === 'svg') && empty) {
    editor.loadDoc(result.doc);
    if (typeof setTimeout === 'function') setTimeout(zoomFitViewport, 30);
    notify(`Opened “${result.doc.title}” from ${result.label}`);
    return true;
  }

  if (!result.diagram.order.length && !Object.keys(result.diagram.edges).length) {
    notify(`Nothing to paste from ${result.label}`);
    return false;
  }

  let added: { nodes: string[]; edges: string[] } = { nodes: [], edges: [] };
  let grew: { w: number; h: number } | null = null;
  let seated: ReturnType<typeof placeArrival> = null;
  editor.mutate(`Paste from ${result.label}`, (doc) => {
    // the sheet makes room for what just arrived, whether or not auto-sizing
    // is on: otherwise a paste that lands past the page edge - which is every
    // paste made while scrolled out - is clipped out of the export in silence.
    // A paste is also kept off the page's top-left, which growing cannot reach.
    added = mergeDiagramContent(doc, importedToDoc(result.diagram), viewCentre());
    // after the banner on an empty page, below the drawing otherwise; the
    // page fits it (`placeArrival`)
    seated = placeArrival(doc, added, BANNER_H, { extent: routedExtent });
    grew = growPageForNodes(doc, added.nodes) ?? (seated === 'fitted' ? { w: doc.width, h: doc.height } : null);
    // three first-to-speak rules; see each function for the reasoning
    adoptDeclaredAxis(doc, result.diagram);
    adoptDeclaredTitle(doc, result.diagram);
    adoptEdgesInFront(doc, result.diagram);
  });
  useEditor.getState().select(added);
  // the view follows a seated arrival — a fitted page, or content placed
  // below the drawing, which is usually off screen — after the canvas re-renders
  if ((seated === 'fitted' || seated === 'below') && typeof setTimeout === 'function') setTimeout(zoomFitViewport, 30);
  const warn = result.warnings.length ? ` — ${result.warnings[0]}` : '';
  const page = grew ? ` · page ${(grew as { w: number; h: number }).w}×${(grew as { w: number; h: number }).h}` : '';
  notify(`Pasted from ${result.label}: ${added.nodes.length} shape${added.nodes.length === 1 ? '' : 's'} · ${added.edges.length} connector${added.edges.length === 1 ? '' : 's'}${page}${warn}`);
  if (result.viewsOffer) offerSplit(result.viewsOffer.why);
  return true;
}

/** The built-in library panels, in rail order. */
const BUILT_IN_LEFT: { id: 'shapes' | 'icons' | 'images' | 'figures'; title: string; icon: IconName; order: number }[] = [
  { id: 'shapes', title: 'Shapes', icon: 'shape', order: 0 },
  { id: 'icons', title: 'Icons', icon: 'star', order: 1 },
  { id: 'images', title: 'Images', icon: 'image', order: 2 },
  { id: 'figures', title: 'Figures', icon: 'figure', order: 3 },
];

/**
 * The rail's own glyph for each panel it ships with.
 *
 * This wins over the panel's declared `icon`, because a panel chooses its icon
 * without knowing what else is on the rail: three of them had picked `info`
 * and two more `shape`, which in a text-tab strip cost nothing and on a rail
 * made five panels look like two. A panel the rail does not know keeps its own
 * icon.
 */
const PANEL_ICON: Record<string, IconName> = {
  assets: 'folder', charts: 'chart', ai: 'ai', stencils: 'stencil', branding: 'brand', legend: 'legend',
  workspace: 'save', templates: 'template', decks: 'play', layers: 'layers', data: 'table', help: 'book',
};


/**
 * The library rail.
 *
 * This was a single row of text tabs that scrolled sideways. With four panels
 * that was fine; the deploy work took it to thirteen, and at the panel's
 * 237px only three and a half were ever on screen — every other panel had to
 * be found by dragging a strip with no scrollbar. A vertical rail shows all
 * thirteen at once and costs 46px of a panel that is otherwise a grid of
 * thumbnails. The title still travels with each button so the rail reads as
 * labels rather than a rebus, and so does anything driving the UI by name.
 */
function LibraryRail({
  items, active, onPick, onToggle, collapsed,
}: {
  items: { id: string; title: string; icon: IconName }[];
  active: string;
  onPick: (id: string) => void;
  onToggle: () => void;
  collapsed: boolean;
}): JSX.Element {
  return (
    <div className="lib-rail" role="tablist" aria-label="Library panels">
      <div className="lib-rail-scroll">
        {items.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={active === p.id}
            className={'tab rail-tab' + (active === p.id && !collapsed ? ' on' : '')}
            title={p.title}
            onClick={() => onPick(p.id)}
          >
            <Icon name={p.icon} size={15} />
            <span className="rail-t">{p.title}</span>
          </button>
        ))}
      </div>
      <button type="button" className="mini rail-collapse" title={collapsed ? 'Show panel ([)' : 'Collapse panel ([)'}
              onClick={onToggle}>
        <Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={13} />
      </button>
    </div>
  );
}

function startPanelResize(
  e: ReactPointerEvent<HTMLDivElement>,
  startWidth: number,
  direction: 1 | -1,
  apply: (nextWidth: number) => void,
): void {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const handle = e.currentTarget;
  handle.classList.add('active');
  document.body.classList.add('resizing-panels');

  const onMove = (ev: PointerEvent) => {
    apply(startWidth + (ev.clientX - startX) * direction);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    handle.classList.remove('active');
    document.body.classList.remove('resizing-panels');
    window.dispatchEvent(new Event('resize'));
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function LeftPanel(): JSX.Element {
  const open = useUI((s) => s.leftOpen);
  const leftWidth = useUI((s) => s.leftWidth);
  const setLeftWidth = useUI((s) => s.setLeftWidth);
  const tab = useUI((s) => s.leftTab);
  const [, forcePanels] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeRegistry(() => forcePanels()), []);
  const setTab = useUI((s) => s.setLeftTab);
  const toggle = useUI((s) => s.toggleLeft);

  const registered = listPanels('left');
  const items = [
    ...BUILT_IN_LEFT,
    ...registered.map((p) => ({
      id: p.id,
      title: p.title,
      icon: PANEL_ICON[p.id] ?? p.icon ?? ('info' as IconName),
      order: p.order ?? 50,
    })),
  ].sort((a, b) => a.order - b.order);

  // `setLeftTab` already opens the panel, so picking from the rail while it is
  // shut shows that panel — which is what every editor with a rail does, and
  // what the old collapsed rail failed to do: it switched the hidden tab and
  // left the panel shut.
  const pick = (id: string): void => setTab(id as never);

  const body = registered.some((p) => p.id === tab)
    ? registered.find((p) => p.id === tab)!.render()
    : tab === 'shapes' ? <ShapePalette />
    : tab === 'icons' ? <IconBrowser />
    : tab === 'images' ? <ImageTools />
    : <FigureBrowser />;

  const phone = useDevice((d) => d.ff === 'phone');
  return (
    <aside
      className={'left' + (open ? '' : ' shut')}
      style={open && !phone ? { width: leftWidth } : undefined}
      aria-label="Library"
      {...paneHoverFocusProps('left')}
    >
      {phone && open ? <SheetGrip label="library" onClose={() => showSheet(null)} /> : null}
      <LibraryRail items={items} active={tab} onPick={pick} onToggle={toggle} collapsed={!open} />
      {open ? <div className="lib-body">{body}</div> : null}
      {open && !phone ? (
        <div
          className="pane-resize-handle right-edge"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize left panel"
          aria-valuemin={236}
          aria-valuemax={480}
          aria-valuenow={leftWidth}
          title="Drag to resize · Double-click to reset"
          onPointerDown={(e) => startPanelResize(e, leftWidth, 1, setLeftWidth)}
          onDoubleClick={() => { setLeftWidth(DEFAULT_LEFT_WIDTH); window.dispatchEvent(new Event('resize')); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); setLeftWidth(leftWidth - 16); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); setLeftWidth(leftWidth + 16); }
          }}
        />
      ) : null}
    </aside>
  );
}

function RightPanel(): JSX.Element {
  const open = useUI((s) => s.inspectorOpen);
  const rightWidth = useUI((s) => s.rightWidth);
  const setRightWidth = useUI((s) => s.setRightWidth);
  const toggle = useUI((s) => s.toggleInspector);
  // the active tab lives in the UI store, so the AI command, ⌘I and the
  // copilot's own opener can switch the rail to Copilot from anywhere
  const rtab = useUI((s) => s.rightTab);
  const setRTab = useUI((s) => s.setRightTab);
  // panels registered by plugins for the right rail sit beside the inspector
  const [, forceRight] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeRegistry(() => forceRight()), []);
  const extra = listPanels('right');
  const phone = useDevice((d) => d.ff === 'phone');

  if (!open) {
    return (
      <aside className="right rail" aria-label="Inspector (collapsed)">
        <button type="button" className="rail-btn" aria-label="Expand inspector" title="Expand inspector (])" onClick={toggle}>
          <Icon name="chevronLeft" />
        </button>
      </aside>
    );
  }

  const tabs = [
    { id: 'inspector', title: 'Inspect' },
    ...extra.map((p) => ({ id: p.id, title: p.title })),
  ];

  return (
    <aside
      className="right"
      style={!phone ? { width: rightWidth } : undefined}
      aria-label="Inspector"
      {...paneHoverFocusProps('right')}
    >
      {!phone ? (
        <div
          className="pane-resize-handle left-edge"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize right panel"
          aria-valuemin={256}
          aria-valuemax={520}
          aria-valuenow={rightWidth}
          title="Drag to resize · Double-click to reset"
          onPointerDown={(e) => startPanelResize(e, rightWidth, -1, setRightWidth)}
          onDoubleClick={() => { setRightWidth(DEFAULT_RIGHT_WIDTH); window.dispatchEvent(new Event('resize')); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); setRightWidth(rightWidth + 16); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); setRightWidth(rightWidth - 16); }
          }}
        />
      ) : null}
      {phone ? <SheetGrip label="inspector" onClose={() => showSheet(null)} /> : null}
      {extra.length > 0 && (
        <div className="tabs">
          <div
            className="tabs-scroll"
            role="tablist"
            aria-label="Right sidebar panels"
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              const idx = tabs.findIndex((t) => t.id === rtab);
              if (idx < 0) return;
              const next = e.key === 'ArrowRight'
                ? (idx + 1) % tabs.length
                : (idx - 1 + tabs.length) % tabs.length;
              setRTab(tabs[next].id);
            }}
          >
            {tabs.map((t) => {
              const sel = rtab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={sel}
                  aria-controls="rpanel-body"
                  tabIndex={sel ? 0 : -1}
                  className={'tab' + (sel ? ' on' : '')}
                  onClick={() => setRTab(t.id)}
                >
                  {t.title}
                </button>
              );
            })}
          </div>
          <button type="button" className="mini collapse" aria-label="Collapse inspector" title="Collapse inspector (])" onClick={toggle}>
            <Icon name="chevronRight" size={13} />
          </button>
        </div>
      )}
      <div id="rpanel-body" className="rail-body" role="tabpanel" aria-label={tabs.find((t) => t.id === rtab)?.title ?? 'Inspector'}>
        {extra.find((p) => p.id === rtab)?.render() ?? <Inspector />}
      </div>
    </aside>
  );
}

let activeAutoHide: AutoHideController | null = null;

function paneHoverFocusProps(side: PaneSide) {
  return {
    onPointerDown: () => activeAutoHide?.onPanelActivity(side),
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'touch') activeAutoHide?.onPanelEnter(side);
    },
    onPointerLeave: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'touch') activeAutoHide?.onPanelLeave(side);
    },
    onFocus: () => activeAutoHide?.onPanelFocusIn(side),
    onBlur: (e: React.FocusEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        activeAutoHide?.onPanelFocusOut(side);
      }
    },
  };
}

/**
 * Panes out of the way when they are not in use, so the canvas has the room:
 * interacting with the canvas or pressing Escape folds the library and
 * inspector (when nothing is selected and neither panel is actively edited),
 * hovering or focusing inside a panel keeps it open while moving away folds it,
 * and the inspector comes back with a selection when this hid it.
 */
function useAutoHidePanes(): void {
  useEffect(() => setSystemPaste(pasteSystemClipboard), []);
  useEffect(() => {
    const hasSel = (): boolean => {
      const sel = useEditor.getState().sel;
      return sel.nodes.length + sel.edges.length > 0;
    };
    const isCopilotBusy = (): boolean => {
      const c = useCopilot.getState();
      return c.busy || !!c.proposal;
    };
    const isEditingInPane = (side: PaneSide): boolean => {
      const aside = document.querySelector(side === 'left' ? 'aside.left' : 'aside.right');
      const active = document.activeElement;
      if (aside && active && aside.contains(active) && (isEditableElement(active) || !!active.closest('button, [role="tab"]'))) {
        return true;
      }
      if (side === 'right' && isCopilotBusy()) return true;
      return false;
    };

    const ctrl = createAutoHideController({
      read: () => {
        const ui = useUI.getState();
        return {
          autoHidePanes: ui.autoHidePanes,
          leftOpen: ui.leftOpen,
          inspectorOpen: ui.inspectorOpen,
          rightTab: ui.rightTab,
          hasSelection: hasSel(),
          inspectorFollowsSelection: inspectorFollowsSelection(useDevice.getState().ff),
          rightBusy: isCopilotBusy(),
        };
      },
      collapseLeft: () => {
        const ui = useUI.getState();
        if (ui.leftOpen) ui.toggleLeft();
      },
      collapseInspector: () => {
        const ui = useUI.getState();
        if (ui.inspectorOpen) ui.toggleInspector();
      },
      expandInspector: () => {
        const ui = useUI.getState();
        if (!ui.inspectorOpen) ui.toggleInspector();
      },
      isEditing: isEditingInPane,
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (id) => clearTimeout(id),
    });
    activeAutoHide = ctrl;

    const onDown = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement ?? null;
      if (!target?.closest?.('.canvas-wrap, .dg-canvas')) return;
      ctrl.onCanvasPointerDown();
      queueMicrotask(() => ctrl.onCanvasInteractAfterSelect());
    };
    window.addEventListener('pointerdown', onDown, true);

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const ui = useUI.getState();
      if (viewportZoomBlocked(!!ui.dialog, ui.cmdOpen, useExportDialog.getState().open) || ui.helpOpen || ui.aiOpen) return;
      if (isEditableElement(event.target as Element | null)) return;
      queueMicrotask(() => ctrl.onEscape());
    };
    window.addEventListener('keydown', onKeyDown);

    const stopEditor = useEditor.subscribe((state, prev) => {
      if (state.sel === prev.sel) return;
      ctrl.onSelectionChange(state.sel.nodes.length + state.sel.edges.length > 0);
    });
    const stopUI = useUI.subscribe((state, prev) => {
      if (state.leftOpen !== prev.leftOpen) ctrl.onPaneOpenChange('left', state.leftOpen);
      if (state.inspectorOpen !== prev.inspectorOpen) ctrl.onPaneOpenChange('right', state.inspectorOpen);
    });

    // When a pane folds or opens the canvas changes width; keep what was in
    // its middle in the middle, rather than letting the drawing slide sideways
    const wrap = document.querySelector('.canvas-wrap');
    let width = wrap?.getBoundingClientRect().width ?? 0;
    const resize = typeof ResizeObserver === 'undefined' || !wrap ? null : new ResizeObserver(() => {
      const w = wrap.getBoundingClientRect().width;
      const dw = w - width;
      width = w;
      if (Math.abs(dw) < 1) return;
      const ed = useEditor.getState();
      ed.setView({ ...ed.view, x: ed.view.x + dw / 2 });
    });
    if (resize && wrap) resize.observe(wrap);
    return () => {
      if (activeAutoHide === ctrl) activeAutoHide = null;
      ctrl.dispose();
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKeyDown);
      stopEditor();
      stopUI();
      resize?.disconnect();
    };
  }, []);
}

/**
 * Moving between arrangements — a tablet rotated, a window dragged narrow —
 * lowers the panels on the way to a phone or tablet, where they would cover
 * the drawing, and brings them back on the way to a desktop.
 */
function useFormFactorPanes(): void {
  useEffect(() => useDevice.subscribe((d, prev) => {
    if (d.ff === prev.ff) return;
    const ui = useUI.getState();
    const want = d.ff === 'desktop';
    if (ui.leftOpen !== want) ui.toggleLeft();
    if (ui.inspectorOpen !== want) ui.toggleInspector();
  }), []);
  // which panes are up, on <html>: the canvas's body-mounted affordances (the
  // code chip, the navigator) step aside from a pane that floats over them
  useEffect(() => {
    const stamp = (): void => {
      const ui = useUI.getState();
      const root = document.documentElement;
      root.dataset.left = ui.leftOpen ? 'open' : 'shut';
      root.dataset.right = ui.inspectorOpen ? 'open' : 'shut';
    };
    stamp();
    return useUI.subscribe((s, p) => { if (s.leftOpen !== p.leftOpen || s.inspectorOpen !== p.inspectorOpen) stamp(); });
  }, []);
}

/**
 * On a phone or tablet a document opens fitted to its drawing — the shapes and
 * every route, the banner's title when that still pays (`focusFrame`), 16px
 * clear, at most 100 % — instead of at 100 % from its top-left corner, which
 * on a phone showed a slice of the banner and nothing else. The
 * same happens when a window becomes a phone or tablet. A document is "opened"
 * when the document and the view change together (open, switch page, new
 * page); an edit never moves the view, and a pan never changes the document.
 */
function useFitOnOpen(): void {
  useEffect(() => {
    let frame = 0;
    let resizeFrame = 0;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const fitSoon = (): void => {
      cancelAnimationFrame(frame);
      // after the canvas has re-rendered at its new size
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => fitOpenedViewport()); });
    };
    // On a desktop the refit follows the canvas only while the view is still
    // the one this hook fitted: once the user zooms or pans, opening a pane or
    // resizing the window leaves their view alone.
    const viewKey = (): string => {
      const v = useEditor.getState().view;
      return `${v.zoom.toFixed(4)}|${Math.round(v.x)}|${Math.round(v.y)}`;
    };
    let fittedView: string | null = null;
    const runFit = (): void => {
      if (fitsOnOpen(useDevice.getState().ff)) {
        fitOpenedViewport();
      } else if (Object.keys(useEditor.getState().doc.nodes).length > 0) {
        if (fittedView !== null && fittedView !== viewKey()) return;
        zoomFitViewport();
        fittedView = viewKey();
      }
    };
    const adjustOnResize = (): void => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(runFit);
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(runFit, 200);
    };
    if (fitsOnOpen(useDevice.getState().ff)) fitSoon();
    const offDoc = useEditor.subscribe((s, p) => {
      if (s.doc !== p.doc && s.view !== p.view && fitsOnOpen(useDevice.getState().ff)) fitSoon();
    });
    const offDevice = useDevice.subscribe((d, p) => {
      if (d.ff !== p.ff || d.w !== p.w || d.h !== p.h) {
        if (fitsOnOpen(d.ff)) fitSoon();
        else adjustOnResize();
      }
    });
    const offUI = useUI.subscribe((s, p) => {
      if (s.leftOpen !== p.leftOpen || s.inspectorOpen !== p.inspectorOpen) adjustOnResize();
    });
    let ro: ResizeObserver | null = null;
    let lastW = -1;
    let lastH = -1;
    if (typeof ResizeObserver !== 'undefined') {
      const el = document.querySelector('.canvas-wrap') ?? document.querySelector('.dg-canvas');
      if (el) {
        ro = new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect;
          if (!rect) return;
          const rw = Math.round(rect.width);
          const rh = Math.round(rect.height);
          if (lastW === -1 && lastH === -1) { lastW = rw; lastH = rh; return; }
          if (Math.abs(rw - lastW) >= 2 || Math.abs(rh - lastH) >= 2) {
            lastW = rw; lastH = rh;
            adjustOnResize();
          }
        });
        ro.observe(el);
      }
    }
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resizeFrame);
      if (resizeTimer) clearTimeout(resizeTimer);
      offDoc();
      offDevice();
      offUI();
      ro?.disconnect();
    };
  }, []);
}

/** Behind a phone's bottom sheet: a tap on the drawing lowers the sheet. */
function SheetScrim(): JSX.Element | null {
  const phone = useDevice((d) => d.ff === 'phone');
  const up = useUI((s) => s.leftOpen || s.inspectorOpen);
  if (!phone || !up) return null;
  return <div className="sheet-scrim" aria-hidden="true" onPointerDown={(e) => { e.preventDefault(); showSheet(null); }} />;
}

export default function Shell({ children }: { children?: ReactNode }): JSX.Element {
  useChromeShortcuts();
  useAutoHidePanes();
  useDiagramPaste();
  useFormFactorPanes();
  useFitOnOpen();
  useEffect(() => { initHelpFeatures(); }, []);
  const helpOpen = useUI((s) => s.helpOpen);
  const phone = useDevice((d) => d.ff === 'phone');
  return (
    <ContextMenuProvider>
      <div className="shell">
        <Toolbar />
        <PageStrip />
        <div className="shell-body">
          <LeftPanel />
          <main className="canvas-wrap">
            <div className="dg-canvas">{children}</div>
          </main>
          <SheetScrim />
          <RightPanel />
          <ImageIntake />
        </div>
        {phone ? <MobileDock /> : null}
        <StatusBar />
        <CommandPalette />
        <AppDialog />
        <PptxTemplateDialog />
        <SaveTemplateDialog />
        <SlideLayoutDialog />
        <LiveRoot />
        {helpOpen ? <HelpDialog /> : null}
      </div>
    </ContextMenuProvider>
  );
}
