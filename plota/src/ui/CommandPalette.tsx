/** ⌘K / Ctrl-K command palette — fuzzy access to everything in the chrome. */
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { ShapeKind, Tool, Vec } from '../engine/types';
import { useEditor } from '../engine/store';
import { SHAPES, SHAPE_GROUPS } from '../engine/shapes';
import { useAI, findIssues, suggestLayout } from '../ai';
import { Icon } from './icons';
import type { IconName } from './icons';
import { useUI } from './uiState';
import { useFigureIndex, loadFigure } from './FigureBrowser';
import { alignNodes, distributeNodes } from './arrange';
import { EXPORT_FORMATS, exportDoc, pickAndImport, pickAndImportVision } from './exporters';
import ExportDialog, { docActions, openExportDialogUI } from './ExportDialog';
import { fuzzyScore, mod, zoomFitViewport, canvasSize } from './util';
import { useModalBodyClass } from './modalChrome';
import {
  stencilEntries, iconEntries, panelEntries, pageEntries, documentEntries,
} from './universalSearch';
import {
  browserOnline, iconifyBlockedReason, iconifySearch, iconifySvgUrl, tryIconifySVG,
  type IconifyHit,
} from './iconifyFallback';

export interface Command {
  id: string;
  title: string;
  group: string;
  hint?: string;
  /** extra search terms, never displayed */
  keywords?: string;
  icon?: IconName;
  /** optional live preview image URL (e.g. Iconify search hit) */
  previewSrc?: string;
  disabled?: boolean;
  run(): void;
}

/** Centre of the visible canvas in document coordinates. */
function viewportCentre(): Vec {
  const { view } = useEditor.getState();
  const { w, h } = canvasSize();
  return { x: (w / 2 - view.x) / view.zoom, y: (h / 2 - view.y) / view.zoom };
}

const TOOL_CMDS: { tool: Tool; label: string; key: string; icon: IconName }[] = [
  { tool: 'select', label: 'Select tool', key: 'V', icon: 'select' },
  { tool: 'pan', label: 'Pan tool', key: 'H', icon: 'pan' },
  { tool: 'connect', label: 'Connect tool', key: 'C', icon: 'connect' },
  { tool: 'text', label: 'Text tool', key: 'T', icon: 'text' },
  { tool: 'shape', label: 'Shape tool', key: 'S', icon: 'shape' },
];

import { listCommands, subscribeRegistry } from './commandRegistry';

/** Commands contributed by feature modules through the registry. */
function usePluginCommands(): Command[] {
  const [, force] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeRegistry(() => force()), []);
  return listCommands().map((c) => ({
    id: c.id, title: c.title, group: c.group ?? 'Plugins',
    hint: c.hint, keywords: c.keywords, icon: c.icon,
    disabled: c.enabled ? !c.enabled() : false,
    run: c.run,
  })) as Command[];
}

export function useCommands(): Command[] {
  const plugin = usePluginCommands();
  const { figures } = useFigureIndex();
  const st = useEditor();
  const ui = useUI();
  const ai = useAI();

  return useMemo(() => {
    const sel = st.sel;
    const many = sel.nodes.length >= 2;
    const three = sel.nodes.length >= 3;
    const cmds: Command[] = [];

    TOOL_CMDS.forEach((t) => cmds.push({
      id: `tool.${t.tool}`, title: t.label, group: 'Tools', hint: t.key, icon: t.icon,
      run: () => st.setTool(t.tool),
    }));

    Object.entries(SHAPE_GROUPS).forEach(([group, kinds]) => {
      kinds.forEach((k: ShapeKind) => cmds.push({
        id: `insert.${k}`,
        title: `Insert ${SHAPES[k].label.toLowerCase()}`,
        group: `Insert · ${group}`,
        icon: 'shape',
        run: () => {
          const id = st.addNode(k, viewportCentre());
          st.select({ nodes: [id], edges: [] });
        },
      }));
    });

    const alignCmds: { id: string; title: string; icon: IconName; run: () => void; need3?: boolean }[] = [
      { id: 'left', title: 'Align left', icon: 'alignLeft', run: () => alignNodes(sel.nodes, 'left') },
      { id: 'centreH', title: 'Align horizontal centres', icon: 'alignCenterH', run: () => alignNodes(sel.nodes, 'centreH') },
      { id: 'right', title: 'Align right', icon: 'alignRight', run: () => alignNodes(sel.nodes, 'right') },
      { id: 'top', title: 'Align top', icon: 'alignTop', run: () => alignNodes(sel.nodes, 'top') },
      { id: 'middleV', title: 'Align vertical centres', icon: 'alignMiddleV', run: () => alignNodes(sel.nodes, 'middleV') },
      { id: 'bottom', title: 'Align bottom', icon: 'alignBottom', run: () => alignNodes(sel.nodes, 'bottom') },
      { id: 'distH', title: 'Distribute horizontally', icon: 'distH', need3: true, run: () => distributeNodes(sel.nodes, 'h') },
      { id: 'distV', title: 'Distribute vertically', icon: 'distV', need3: true, run: () => distributeNodes(sel.nodes, 'v') },
    ];
    alignCmds.forEach((a) => cmds.push({
      id: `align.${a.id}`, title: a.title, group: 'Arrange', icon: a.icon,
      disabled: a.need3 ? !three : !many, run: a.run,
    }));

    cmds.push(
      { id: 'file.new', title: 'New diagram', group: 'File', icon: 'plus', hint: `${mod()}N`, run: () => {
        void (async () => {
          if (st.dirty && !(await ui.confirm('New diagram', 'Discard the current unsaved diagram and create a new one?', 'Discard and create'))) return;
          const title = await ui.prompt('New diagram', 'Choose a title for the new diagram.', 'Untitled diagram');
          if (title === null) return;
          st.newDocument(title.trim() || 'Untitled diagram');
          ui.notify('New diagram created');
        })();
      } },
      { id: 'page.add', title: 'Add new page', group: 'Pages', icon: 'plus', keywords: 'page sheet tab add new create', run: () => { st.addPage(); ui.notify('New page added'); } },
      { id: 'slide.add', title: 'Add slide…', group: 'Pages', icon: 'plus', keywords: 'slide deck presentation layout add new insert', run: () => { void import('../present/slideLayoutActions').then((m) => m.openLayoutPicker('add')); } },
      { id: 'slide.layout', title: 'Change slide layout…', group: 'Pages', icon: 'layers', keywords: 'slide deck presentation layout change switch template', run: () => { void import('../present/slideLayoutActions').then((m) => m.openLayoutPicker('change')); } },
      { id: 'page.duplicate', title: 'Duplicate current page', group: 'Pages', icon: 'copy', keywords: 'page sheet tab duplicate clone', run: () => { st.duplicatePage(); ui.notify('Page duplicated'); } },
      { id: 'page.rename', title: 'Rename current page', group: 'Pages', icon: 'text', keywords: 'page sheet tab rename title', run: () => {
        void (async () => {
          const cur = st.pages.find((p) => p.id === st.activePageId);
          const v = await ui.prompt('Rename page', 'Choose a name for this page.', cur?.name ?? 'Page');
          if (v?.trim()) st.renamePage(v);
        })();
      } },
      { id: 'page.delete', title: 'Delete current page', group: 'Pages', icon: 'trash', keywords: 'page sheet tab delete remove', disabled: st.pages.length <= 1, run: () => {
        void (async () => {
          const cur = st.pages.find((p) => p.id === st.activePageId);
          if (cur && Object.keys(cur.doc.nodes).length > 0) {
            if (!(await ui.confirm('Delete page', `Delete “${cur.name}” and its ${Object.keys(cur.doc.nodes).length} shape(s)?`, 'Delete page'))) return;
          }
          st.deletePage();
          ui.notify('Page deleted');
        })();
      } },
      { id: 'page.next', title: 'Next page', group: 'Pages', icon: 'chevronRight', keywords: 'page next switch forward', disabled: st.pages.length <= 1, run: () => {
        const idx = st.pages.findIndex((p) => p.id === st.activePageId);
        if (idx >= 0 && idx < st.pages.length - 1) st.switchPage(st.pages[idx + 1].id);
      } },
      { id: 'page.prev', title: 'Previous page', group: 'Pages', icon: 'chevronLeft', keywords: 'page previous prev switch back', disabled: st.pages.length <= 1, run: () => {
        const idx = st.pages.findIndex((p) => p.id === st.activePageId);
        if (idx > 0) st.switchPage(st.pages[idx - 1].id);
      } },
      { id: 'arrange.front', title: 'Bring to front', group: 'Arrange', icon: 'front', hint: `${mod()}]`, disabled: !sel.nodes.length && !sel.edges.length, run: () => st.bringToFront([...sel.nodes, ...sel.edges]) },
      { id: 'arrange.back', title: 'Send to back', group: 'Arrange', icon: 'back', hint: `${mod()}[`, disabled: !sel.nodes.length && !sel.edges.length, run: () => st.sendToBack([...sel.nodes, ...sel.edges]) },
      { id: 'edit.undo', title: 'Undo', group: 'Edit', icon: 'undo', hint: `${mod()}Z`, disabled: !st.past.length, run: st.undo },
      { id: 'edit.redo', title: 'Redo', group: 'Edit', icon: 'redo', hint: `${mod()}⇧Z`, disabled: !st.future.length, run: st.redo },
      { id: 'edit.selectAll', title: 'Select all', group: 'Edit', icon: 'select', hint: `${mod()}A`, run: st.selectAll },
      { id: 'edit.duplicate', title: 'Duplicate selection', group: 'Edit', icon: 'copy', hint: `${mod()}D`, disabled: !sel.nodes.length, run: st.duplicateSelection },
      { id: 'edit.delete', title: 'Delete selection', group: 'Edit', icon: 'trash', hint: 'Del', disabled: !sel.nodes.length && !sel.edges.length, run: st.deleteSelection },
    );

    cmds.push(
      { id: 'view.grid', title: `${st.showGrid ? 'Hide' : 'Show'} grid`, group: 'View', icon: 'grid', hint: 'G', run: () => st.toggle('showGrid') },
      { id: 'view.snap', title: `${st.snap ? 'Disable' : 'Enable'} snap to grid`, group: 'View', icon: 'magnet', hint: '⇧G', run: () => st.toggle('snap') },
      { id: 'view.avoid', title: `${st.avoidObstacles ? 'Use standard' : 'Use smart'} obstacle routing`, group: 'View', icon: 'route', hint: 'R', run: () => st.toggle('avoidObstacles') },
      { id: 'view.cross', title: `${st.edgeJumps ? 'Hide' : 'Show'} crossover hops`, group: 'View', icon: 'hop', hint: 'J', run: () => st.toggle('edgeJumps') },
      { id: 'view.fitViewport', title: 'Zoom to fit', group: 'View', icon: 'fit', hint: `${mod()}⇧F`, run: zoomFitViewport },
      { id: 'view.reset', title: 'Zoom to 100%', group: 'View', icon: 'zoomIn', hint: `${mod()}0`, run: () => st.zoomTo(1) },
      { id: 'view.left', title: `${ui.leftOpen ? 'Collapse' : 'Expand'} left panel`, group: 'View', icon: 'chevronLeft', run: ui.toggleLeft },
      { id: 'view.inspector', title: `${ui.inspectorOpen ? 'Collapse' : 'Expand'} inspector`, group: 'View', icon: 'chevronRight', run: ui.toggleInspector },
      { id: 'view.autoHide', title: `${ui.autoHidePanes ? 'Keep panels open' : 'Auto-hide panels when not in use'}`, group: 'View', icon: 'chevronRight', run: ui.toggleAutoHidePanes },
    );

    cmds.push({
      id: 'geom.autosize',
      title: 'Auto size to content',
      group: 'Arrange',
      icon: 'fit',
      keywords: 'autosize fit shrink resize',
      disabled: !sel.nodes.length,
      run: () => docActions.autoSizeSelection(),
    });

    cmds.push({
      id: 'export.dialog',
      title: 'Export… (options, metadata and preview)',
      group: 'File',
      icon: 'download',
      run: openExportDialogUI,
    });
    EXPORT_FORMATS.filter((f) => f.id !== 'dialog').forEach((f) => cmds.push({
      id: `export.${f.id}`, title: `Export as ${f.label}`, group: 'File', icon: 'download',
      run: () => { void exportDoc(f.id); },
    }));
    cmds.push({
      id: 'file.import', title: 'Import a diagram (JSON, SVG, Mermaid)', group: 'File', icon: 'upload',
      run: () => { void pickAndImport(); },
    });
    cmds.push({
      id: 'file.import.vision', title: 'Image to diagram (preview): turn a picture of a diagram into editable shapes', group: 'File', icon: 'eye',
      run: () => { void pickAndImportVision(); },
    });

    figures.forEach((f) => cmds.push({
      id: `figure.${f.slug}`,
      title: `Figure ${f.num} — ${f.title}`,
      group: 'Figures',
      hint: `${f.nodeCount}N/${f.edgeCount}E`,
      icon: 'play',
      run: () => { void loadFigure(f); },
    }));

    cmds.push(
      { id: 'ai.open', title: 'Open AI assistant', group: 'AI', icon: 'ai', run: () => ui.setAI(true) },
      { id: 'ai.embed', title: 'Load embedding model', group: 'AI', icon: 'ai', disabled: ai.embed.state === 'ready', run: () => { void ai.loadEmbedder(); } },
      { id: 'ai.llm', title: 'Load local LLM', group: 'AI', icon: 'ai', disabled: !ai.llm.available || ai.llm.state === 'ready', run: () => { void ai.loadLLM(); } },
      { id: 'ai.check', title: 'Run diagram check', group: 'AI', icon: 'warn', run: () => { const n = findIssues(st.doc).length; ui.setAI(true); ui.notify(n ? `${n} issue${n === 1 ? '' : 's'} found — see the AI panel` : 'No issues found'); } },
      { id: 'ai.tidy', title: 'Tidy layout', group: 'AI', icon: 'route', run: () => { const s = suggestLayout(st.doc); if (s) s.apply(); else ui.notify('The layout is already tidy'); } },
      { id: 'ai.analyse', title: 'Analyse diagram (suggestions + issues)', group: 'AI', icon: 'ai', run: () => { ui.setAI(true); void ai.analyse(st.doc, sel.nodes[0]); } },
    );

    // Everything else the product contains — stencils, the icon catalog, the
    // panels, the pages, and the shapes on the open page. See
    // `universalSearch.ts` for why a command-only palette was not enough.
    cmds.push(
      ...stencilEntries(viewportCentre),
      ...iconEntries(viewportCentre),
      ...panelEntries(),
      ...pageEntries(),
      ...documentEntries(st.doc),
    );

    cmds.push(...plugin);
    return cmds;
  }, [st, ui, ai, figures, plugin]);
}

/**
 * The palette is mounted once by the shell, so it is also where the export
 * dialog gets mounted — that keeps the dialog available everywhere without
 * touching the shell or the toolbar.
 */
export default function CommandPalette(): JSX.Element {
  const open = useUI((s) => s.cmdOpen);
  const setCmd = useUI((s) => s.setCmd);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmd(!useUI.getState().cmdOpen);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [setCmd]);

  return (
    <>
      {open ? <Palette onClose={() => setCmd(false)} /> : null}
      <ExportDialog />
    </>
  );
}

const ONLINE_SEARCH_ID = 'iconify.search-online';

function Palette({ onClose }: { onClose: () => void }): JSX.Element {
  // `.shell` is `position: fixed`, so it is a stacking context: the palette's
  // z-index 300 is 300 *inside the shell*, and cannot out-rank the DSL code
  // pane or the AI bar, which are mounted straight onto <body>. The code pane
  // sat on top of the open palette — the user saw a search box appearing
  // "below" the code panel with half its rows covered. Marking the body is
  // the same fix the export dialog already uses.
  useModalBodyClass();
  const commands = useCommands();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const [iconifyHits, setIconifyHits] = useState<IconifyHit[]>([]);
  const [iconifyBusy, setIconifyBusy] = useState(false);
  /**
   * The query the user explicitly asked to search online. The online icon
   * catalogue is a third-party service, so typing in the palette never calls
   * it on its own: the user picks the "Search icons online" row first, and the
   * search runs for that query only.
   */
  const [onlineQ, setOnlineQ] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const needle = q.trim();
    if (onlineQ === null || onlineQ !== needle || needle.length < 2 || !browserOnline() || iconifyBlockedReason()) {
      setIconifyHits([]);
      setIconifyBusy(false);
      return;
    }
    let cancelled = false;
    setIconifyBusy(true);
    const timer = setTimeout(() => {
      void iconifySearch(needle, { limit: 16 })
        .then((hits) => {
          if (!cancelled) {
            setIconifyHits(hits);
            setIconifyBusy(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setIconifyHits([]);
            setIconifyBusy(false);
          }
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, onlineQ]);

  const results = useMemo(() => {
    const needle = q.trim();
    const local = !needle
      ? commands.slice(0, 80)
      : (() => {
          const floor = 9 * needle.length;
          const rank = (c: Command): number => {
            const direct = fuzzyScore(needle, c.title);
            const grouped = fuzzyScore(needle, `${c.group} ${c.title}`) - 40;
            const keyed = c.keywords ? fuzzyScore(needle, `${c.title} ${c.keywords}`) - 30 : -1e9;
            const best = Math.max(direct, grouped, keyed);
            return best >= 900 || best >= floor ? best : -1;
          };
          return commands
            .map((c) => ({ c, s: rank(c) }))
            .filter((r) => r.s >= 0)
            .sort((a, b) => b.s - a.s)
            .slice(0, 64)
            .map((r) => r.c);
        })();

    const canSearchOnline = needle.length >= 2 && browserOnline() && !iconifyBlockedReason();
    if (canSearchOnline && onlineQ !== needle) {
      return [...local.slice(0, 79), {
        id: ONLINE_SEARCH_ID,
        title: `Search icons online for “${needle}”`,
        group: 'Online · Iconify',
        hint: 'Online',
        icon: 'search',
        run: () => setOnlineQ(needle),
      } as Command];
    }
    if (needle.length < 2 || !iconifyHits.length) return local;

    const iconifyCmds: Command[] = iconifyHits.map((h) => {
      return {
        id: `iconify.${h.id}`,
        title: `${h.name} (${h.full})`,
        group: `Online · Iconify · ${h.set}`,
        hint: 'Online',
        previewSrc: iconifySvgUrl(h.prefix, h.slug, 20),
        run: () => {
          const ui = useUI.getState();
          void tryIconifySVG(h.full).then((svg) => {
            if (!svg) {
              ui.notify(`Could not fetch Iconify icon “${h.full}”`);
              return;
            }
            const src = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
            const st = useEditor.getState();
            const selNodes = st.sel.nodes.filter((id) => !!st.doc.nodes[id]);
            if (selNodes.length) {
              st.mutate(`Set icon ${h.name}`, (d) => {
                for (const id of selNodes) {
                  const n = d.nodes[id];
                  if (n) n.image = { src, fit: 'contain', alt: h.name, naturalW: 64, naturalH: 64 };
                }
              });
            } else {
              // `addNode` takes only kind/position/text; the richer payload
              // rides the same armed-init channel the icon palettes use
              st.armNodeInit({
                w: 88,
                h: 88,
                image: { src, fit: 'contain', alt: h.name, naturalW: 64, naturalH: 64 },
                silent: true,
              });
              const id = st.addNode('icon', viewportCentre(), h.name);
              st.select({ nodes: [id], edges: [] });
            }
          });
        },
      };
    });
    return [...local, ...iconifyCmds].slice(0, 80);
  }, [commands, q, iconifyHits, onlineQ]);

  useEffect(() => { setIdx(0); }, [q]);

  useEffect(() => {
    const el = listRef.current?.children[idx] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [idx]);

  const runAt = (i: number) => {
    const c = results[i];
    if (!c || c.disabled) return;
    // the online-search row runs in place: the palette stays open for the hits
    if (c.id === ONLINE_SEARCH_ID) { c.run(); return; }
    onClose();
    c.run();
  };

  return (
    <div className="cmd-layer" onPointerDown={onClose}>
      <div className="cmd" onPointerDown={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette">
        <div className="cmd-in">
          <Icon name="search" size={15} />
          <input
            autoFocus
            className="inp"
            placeholder="Type a command, shape or figure…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') { e.preventDefault(); onClose(); }
              else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(results.length - 1, i + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); runAt(idx); }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <ul className="cmd-list" ref={listRef}>
          {results.map((c, i) => (
            <li key={c.id}>
              <button
                type="button"
                className={'cmd-item' + (i === idx ? ' on' : '') + (c.disabled ? ' off' : '')}
                onMouseEnter={() => setIdx(i)}
                onClick={() => runAt(i)}
                disabled={c.disabled}
              >
                <span className="cmd-ic">
                  {c.previewSrc
                    ? <img src={c.previewSrc} alt="" width={14} height={14} style={{ display: 'block' }} />
                    : c.icon ? <Icon name={c.icon} size={14} /> : null}
                </span>
                <span className="cmd-t">{c.title}</span>
                <span className="cmd-g">{c.group}</span>
                {c.hint ? <kbd>{c.hint}</kbd> : null}
              </button>
            </li>
          ))}
          {!results.length && !iconifyBusy ? <li className="empty">Nothing matches “{q}”.</li> : null}
          {iconifyBusy ? <li className="empty">Searching icons online (Iconify)…</li> : null}
        </ul>
      </div>
    </div>
  );
}
