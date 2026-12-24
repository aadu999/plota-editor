/**
 * Feature bootstrap for the stencil libraries and the data tools.
 *
 * `initStencilFeatures()` and `initDataFeatures()` are idempotent and register
 * everything through `commandRegistry` — two left panels, one canvas overlay
 * and a command set — so neither the Shell nor the Toolbar has to know these
 * features exist. The module is imported (for its side effect) by
 * `src/io/index.ts`, which the chrome already pulls in.
 */
import { createElement } from 'react';
import { useEditor } from '../engine/store.ts';
import { registerCommands, registerOverlay, registerPanel } from '../ui/commandRegistry.ts';
import { useUI } from '../ui/uiState.ts';
import { initErdFeatures } from '../stencils/erdFeatures.ts';
import { indexDoc } from '../stencils/nodeContext.ts';
import { STENCIL_HEADS } from '../stencils/arrowheads.ts';
import StencilPanel from '../stencils/StencilPanel.tsx';
import TableOverlay from '../stencils/TableOverlay.tsx';
import DataPanel from './DataPanel.tsx';
import { initAIFeatures } from '../ai/init.ts';
import { docToCsv } from './importModel.ts';
import { docToPdf } from '../io/exportPdf.ts';
import { download } from '../io/serialize.ts';
import {
  addTableColumn, addTableRow, applyRulesNow, insertTable, removeTableColumn, removeTableRow,
  selectedTable,
} from './actions.ts';

const ed = () => useEditor.getState();
const ui = () => useUI.getState();

const showPanel = (id: string): void => {
  const u = ui();
  if (!u.leftOpen) u.toggleLeft();
  u.setLeftTab(id as never);
};

let stencilsReady = false;
let dataReady = false;

/**
 * Panels have to survive the Shell mounting after us: it subscribes to the
 * registry in its own effect, so a second registration on the next tick makes
 * the tab appear whichever order the effects fire in (same trick the Layers
 * panel uses).
 */
function addPanel(p: Parameters<typeof registerPanel>[0]): void {
  registerPanel(p);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(p), 0);
}

/**
 * One scoped stylesheet, injected from here rather than edited into the shared
 * `ui/styles.css` (which another module owns). It only fixes what these panels
 * need: the shape grid's 1fr columns collapse on long stencil labels, and the
 * data panel wants tighter controls.
 */
function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-stencils-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-stencils-css';
  el.textContent =
    '[data-panel="stencils"] .shape-grid{grid-template-columns:repeat(3,minmax(0,1fr))}' +
    '[data-panel="stencils"] .shape-l{font-size:9px}' +
    '[data-panel="data"] input,[data-panel="data"] select,[data-panel="data"] textarea{color:inherit}' +
    '[data-panel="data"] input[type=color]{padding:0;width:22px;height:16px;border:none;background:none}';
  document.head.appendChild(el);
}

export function initStencilFeatures(): void {
  if (stencilsReady) return;
  stencilsReady = true;
  injectCss();

  // content-driven stencils (table cells, UML compartments, ERD rows) resolve
  // their node through this index
  indexDoc(ed().doc);
  useEditor.subscribe((s) => { indexDoc(s.doc); });

  addPanel({ id: 'stencils', title: 'Stencils', side: 'left', order: 15, icon: 'shape',
    render: () => createElement(StencilPanel) });

  initErdFeatures();

  registerOverlay({ id: 'table-columns', layer: 'canvas', order: 60,
    render: () => createElement(TableOverlay) });

  const HEAD_LABEL: Record<string, string> = {
    generalization: 'UML generalisation (hollow triangle)',
    aggregation: 'UML aggregation (hollow diamond)',
    composition: 'UML composition (filled diamond)',
    crowOne: "ERD crow's foot — exactly one",
    crowMany: "ERD crow's foot — many",
    crowZeroOne: "ERD crow's foot — zero or one",
    crowOneMany: "ERD crow's foot — one or many",
    crowZeroMany: "ERD crow's foot — zero or many",
  };

  registerCommands(STENCIL_HEADS.map((head) => ({
    id: `edge.head.${head}`,
    title: `Connector end: ${HEAD_LABEL[head]}`,
    group: 'Connector',
    keywords: `arrow head uml erd cardinality ${head.toLowerCase()}`,
    enabled: () => ed().sel.edges.length > 0,
    run: () => {
      const ids = ed().sel.edges;
      ed().mutate('Connector end', (d) => {
        ids.forEach((id) => {
          const e = d.edges[id];
          if (e) e.style = { ...(e.style ?? {}), end: head };
        });
      });
      ui().notify(`${HEAD_LABEL[head]} —.`);
    },
  })));

  registerCommands([
    { id: 'stencils.show', title: 'Stencils: open the library', group: 'Stencils', icon: 'shape',
      keywords: 'bpmn uml erd network stencil shapes library', run: () => showPanel('stencils') },
    { id: 'table.insert', title: 'Insert table', group: 'Table', icon: 'grid',
      keywords: 'table grid rows columns insert', run: () => { insertTable(3, 3); showPanel('data'); } },
    { id: 'table.row.add', title: 'Table: add row', group: 'Table',
      enabled: () => !!selectedTable(), keywords: 'table row add',
      run: () => { const t = selectedTable(); if (t) addTableRow(t.id); } },
    { id: 'table.row.remove', title: 'Table: remove row', group: 'Table',
      enabled: () => !!selectedTable(), keywords: 'table row delete remove',
      run: () => { const t = selectedTable(); if (t) removeTableRow(t.id); } },
    { id: 'table.col.add', title: 'Table: add column', group: 'Table',
      enabled: () => !!selectedTable(), keywords: 'table column add',
      run: () => { const t = selectedTable(); if (t) addTableColumn(t.id); } },
    { id: 'table.col.remove', title: 'Table: remove column', group: 'Table',
      enabled: () => !!selectedTable(), keywords: 'table column delete remove',
      run: () => { const t = selectedTable(); if (t) removeTableColumn(t.id); } },
  ]);
}

export function initDataFeatures(): void {
  if (dataReady) return;
  dataReady = true;
  injectCss();

  addPanel({ id: 'data', title: 'Data', side: 'left', order: 45, icon: 'info',
    render: () => createElement(DataPanel) });

  registerCommands([
    { id: 'data.show', title: 'Shape data: open the panel', group: 'Data', icon: 'info',
      keywords: 'shape data properties custom fields badge', run: () => showPanel('data') },
    { id: 'data.import', title: 'Import CSV or JSON as shapes', group: 'Data', icon: 'upload',
      keywords: 'import csv json data table rows edges', run: () => showPanel('data') },
    { id: 'data.export.csv', title: 'Export node data as CSV', group: 'Data', icon: 'download',
      keywords: 'export csv data round trip',
      run: () => {
        const doc = ed().doc;
        download(`${(doc.title || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-nodes.csv`,
          docToCsv(doc), 'text/csv;charset=utf-8');
        ui().notify('Exported node data as CSV');
      } },
    { id: 'export.pdf.pages', title: 'Export every page as one PDF', group: 'Export', icon: 'download',
      keywords: 'pdf export multipage pages print',
      run: () => {
        // document order, not "current page first"
        const docs = ed().pages.map((pg) => pg.doc);
        void exportPdf({ pages: docs.slice(1) }, `${docs.length} page${docs.length === 1 ? '' : 's'}`, docs[0]);
      } },
    { id: 'export.pdf.tiled', title: 'Export PDF tiled onto A4', group: 'Export', icon: 'download',
      keywords: 'pdf export tile a4 poster print oversized',
      run: () => { void exportPdf({ pageSize: 'a4', tile: true, tileOverlap: 18 }, 'tiled A4'); } },
    { id: 'data.rules.apply', title: 'Apply conditional formatting', group: 'Data', icon: 'check',
      keywords: 'conditional formatting rules apply restyle',
      run: () => ui().notify(`Conditional formatting: ${applyRulesNow()} shape(s) updated`) },
  ]);
}

async function exportPdf(opts: Parameters<typeof docToPdf>[1], what: string, first?: Parameters<typeof docToPdf>[0]): Promise<void> {
  const doc = first ?? ed().doc;
  try {
    const blob = await docToPdf(doc, opts);
    download(`${(doc.title || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`, blob, 'application/pdf');
    ui().notify(`Exported PDF (${what})`);
  } catch (err) {
    ui().notify(`PDF export failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Bring both feature sets up. Safe to call more than once. */
export function initDataAndStencilFeatures(): void {
  initStencilFeatures();
  initDataFeatures();
}

initDataAndStencilFeatures();

// AI copilot (src/ai) — appended after the stencil/data bootstrap.
initAIFeatures();

// In-app help (src/ui/helpFeature.ts) — dynamic so this module stays free of the ui/ import graph.
void import('../ui/helpFeature.ts').then((m) => m.initHelpFeatures());

// Diagram-as-code (src/dsl) — the split-pane code editor, the template
// gallery, mode-aware prompt generation and the code → diagram readers.
void import('../dsl/feature.ts').then((m) => m.initDslFeatures());

// Session branding (src/branding) — the kicker, badge and logo every diagram
// in the session shares. The document always keeps its own name.
void import('../branding/index.ts').then((m) => m.initBrandingFeatures());

// Live legend (src/legend) — a real, positionable, exporting legend element
// that derives itself from the styles actually in use on the page.
void import('../legend/index.ts').then((m) => m.initLegendFeatures());

// Data charts (src/chart) — the Charts gallery panel, the chart commands, and the Inspector opening on a selected chart; the panel loads on first open.
void import('../chart/feature.ts').then((m) => m.initChartFeatures());

// Notes and badges (src/notes) — the right-rail Notes panel and the note commands.
void import('../notes/feature.ts').then((m) => m.initNotesFeatures());
