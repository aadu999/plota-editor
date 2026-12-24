/**
 * In-app help: the data behind the Help panel, plus its registration.
 *
 * Two rules shape this file.
 *
 *  1. **The shortcut reference is generated, never transcribed.** Every row in
 *     the panel comes out of `ALL_SHORTCUTS` (`src/ui/shortcuts.ts`), which is
 *     the same table `Shell.useChromeShortcuts` matches against and
 *     `tests/shortcuts.test.mjs` audits. Add a shortcut there and it appears
 *     here; there is no second list to forget.
 *  2. **It stays importable from `node --test`.** Nothing at module scope
 *     touches React, the DOM or the editor store (which imports extensionless
 *     modules Node cannot resolve). The panel component and the store are
 *     pulled in with dynamic `import()` from inside `initHelpFeatures()` and
 *     the task handlers, so `tests/helpPanel.test.mjs` can import this module
 *     and check the generated tables without a browser.
 */
import { PRODUCT } from '../product';
import { ALL_SHORTCUTS, displayCombo } from './shortcuts.ts';
import type { ShortcutOwner, ShortcutSpec } from './shortcuts.ts';
import { listCommands, registerCommands } from './commandRegistry.ts';
import { useUI } from './uiState.ts';

// ───────────────────────────────────────────── shortcut reference

/** Human-facing grouping of the owner column in `ALL_SHORTCUTS`. */
export const SHORTCUT_GROUP_OF: Record<ShortcutOwner, string> = {
  'Shell.useChromeShortcuts': 'Application and tools',
  Canvas: 'Editing the diagram',
  CommandPalette: 'Application and tools',
  'view/index': 'View and navigation',
  'style/index': 'Style',
  'ai/CommandBar': 'AI',
  'ui/ColourStrip': 'Style',
  dsl: 'Diagram as code',
  unbound: 'Not bound',
};

/** Order the groups appear in the panel. */
export const SHORTCUT_GROUP_ORDER = [
  'Application and tools', 'Editing the diagram', 'View and navigation', 'Style', 'AI', 'Not bound',
];

export interface ShortcutRow {
  id: string;
  /** printable combo for the running platform */
  keys: string;
  /** the raw combo, exactly as `ALL_SHORTCUTS` spells it */
  combo: string;
  label: string;
  group: string;
  /** the module that binds it — shown as a hint, useful when filing a bug */
  boundIn: ShortcutOwner;
}

/**
 * Every shortcut the app advertises, as display rows.
 * Derived from `ALL_SHORTCUTS`: one row in, one row out, same order.
 */
export function shortcutRows(mac = isMac()): ShortcutRow[] {
  return ALL_SHORTCUTS.map((s: ShortcutSpec) => ({
    id: s.id,
    keys: displayCombo(s.combo, mac),
    combo: s.combo,
    label: s.label,
    group: SHORTCUT_GROUP_OF[s.boundIn] ?? 'Other',
    boundIn: s.boundIn,
  }));
}

/** `shortcutRows()` bucketed into `SHORTCUT_GROUP_ORDER`, empty groups dropped. */
export function shortcutGroups(rows: ShortcutRow[] = shortcutRows()): { group: string; rows: ShortcutRow[] }[] {
  const seen = [...new Set([...SHORTCUT_GROUP_ORDER, ...rows.map((r) => r.group)])];
  return seen
    .map((group) => ({ group, rows: rows.filter((r) => r.group === group) }))
    .filter((g) => g.rows.length > 0);
}

/** Case-insensitive substring match over the label, the keys and the id. */
export function filterShortcuts(query: string, rows: ShortcutRow[] = shortcutRows()): ShortcutRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) =>
    r.label.toLowerCase().includes(q)
    || r.keys.toLowerCase().includes(q)
    || r.combo.toLowerCase().includes(q)
    || r.id.toLowerCase().includes(q)
    || r.group.toLowerCase().includes(q));
}

export function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '');
}

// ───────────────────────────────────────────── first five minutes

export interface HelpStep { title: string; body: string }

export const FIRST_FIVE_MINUTES: HelpStep[] = [
  {
    title: '1 · Put a shape down',
    body: 'The left panel opens on Shapes. Drag one onto the canvas, or click it to arm the '
      + 'shape tool (S) and then click the canvas. Assets › Search every library searches shapes, '
      + 'stencils, icons, images and figures at once.',
  },
  {
    title: '2 · Connect it',
    body: 'Hover a shape and eight ports appear on its outline. Drag from a port to another shape. '
      + 'Drag into empty space instead and a new shape is created, connected and put straight into '
      + 'text editing. Press C for the dedicated connect tool.',
  },
  {
    title: '3 · Type into it',
    body: 'Double-click a shape (or select it and press Enter). The first block is the label, the '
      + 'block under it is the description; Tab moves between them. Labels understand **bold**, '
      + '*italic*, _underline_, ~~strike~~, `code` and [text](url).',
  },
  {
    title: '4 · Let it tidy itself',
    body: 'Smart Route (R) keeps connectors out of shapes and Crossovers (J) draws hop-over bridges '
      + 'where two connectors cross. Select several shapes and use the right-click Arrange menu, or '
      + 'the command palette (Ctrl/⌘ K), to align, distribute and match sizes.',
  },
  {
    title: '5 · Get it out',
    body: 'Export › Export… opens the dialog with padding, PNG scale, transparency, header/footer '
      + `and page scope, and a live preview. SVG and ${PRODUCT.jsonLabel} round-trip back into the editor; `
      + '.drawio keeps editing in diagrams.net; Mermaid is the text form for docs and PRs.',
  },
];

// ───────────────────────────────────────────── "how do I…"

export interface HelpTask {
  id: string;
  title: string;
  hint: string;
  /** a command registered in `ui/commandRegistry`; run when present */
  command?: string;
  /** fallback for the handful of actions that are not registry commands */
  act?: () => void | Promise<void>;
}

const ed = async () => (await import('../engine/store.ts')).useEditor.getState();
const notify = (m: string): void => useUI.getState().notify(m);

export const HELP_TASKS: HelpTask[] = [
  {
    id: 'help.task.connect',
    title: 'Connect two shapes',
    hint: 'Arms the connect tool (C). Or just hover a shape and drag off one of its eight ports.',
    act: async () => { (await ed()).setTool('connect'); notify('Connect tool — drag from a port onto another shape'); },
  },
  {
    id: 'help.task.smartroute',
    title: 'Keep connectors out of my shapes',
    hint: 'Toggles Smart Route (R): obstacle-avoiding orthogonal routing, on the canvas and in exports.',
    act: async () => {
      const s = await ed();
      s.toggle('avoidObstacles');
      notify(`Smart Route ${(await ed()).avoidObstacles ? 'on' : 'off'}`);
    },
  },
  { id: 'help.task.find', title: 'Find a shape by its label', hint: 'Opens the find bar (Ctrl/⌘ F).', command: 'view.find' },
  {
    id: 'help.task.borderLabel',
    title: 'Put a label on a shape’s border',
    hint: 'Select a shape first. The text sits on the outline with a knock-out chip behind it.',
    command: 'style.label.border',
  },
  {
    id: 'help.task.autofit',
    title: 'Stop a label overflowing its shape',
    hint: 'Inspector › Text fitting: off keeps the authored size, shrink only scales down, fit fills the shape.',
    act: () => {
      const ui = useUI.getState();
      if (!ui.inspectorOpen) ui.toggleInspector();
      notify('Inspector › Text fitting — off · shrink · fit');
    },
  },
  { id: 'help.task.stencils', title: 'Use BPMN, UML, ERD or network shapes', hint: 'Opens the Stencils library.', command: 'assets.stencils' },
  { id: 'help.task.erdAttr', title: 'Add an attribute to an ERD entity', hint: 'Select an entity. Lines are plain text: “PK id: uuid”.', command: 'erd.attribute.add' },
  { id: 'help.task.erdFit', title: 'Resize an ERD entity to its attributes', hint: 'Select one or more entities.', command: 'erd.fit' },
  {
    id: 'help.task.import',
    title: 'Open a draw.io, Lucidchart, Mermaid or PlantUML file',
    hint: 'File picker (Ctrl/⌘ O). Format is detected from the content, not the extension. Ctrl/⌘ V pastes the same formats.',
    act: async () => { await (await import('./exporters.ts')).pickAndImport(); },
  },
  {
    id: 'help.task.export',
    title: 'Export with options (padding, PNG scale, pages)',
    hint: 'Opens the export dialog (Ctrl/⌘ ⇧ E) with a live preview.',
    act: async () => { (await import('./ExportDialog.tsx')).openExportDialogUI(); },
  },
  {
    id: 'help.task.save',
    title: 'Save this diagram in the browser',
    hint: 'Writes to Figures › My diagrams in this browser’s storage (Ctrl/⌘ S). It is not a file — use Export for that.',
    act: async () => { (await import('./exporters.ts')).saveToLibrary(); },
  },
  { id: 'help.task.data', title: 'Attach data to shapes and colour them by rule', hint: 'Opens the Data panel: typed properties, badges, conditional formatting, CSV.', command: 'data.show' },
  { id: 'help.task.table', title: 'Insert a table', hint: 'Drops a 3×3 table and opens the Data panel to edit it.', command: 'table.insert' },
  { id: 'help.task.assets', title: 'Search every library at once', hint: 'Shapes, stencils, icons, images, figures and named styles in one search.', command: 'assets.show' },
  {
    id: 'help.task.page',
    title: 'Add a second page',
    hint: 'Pages live in one document; JSON and PDF export can cover all of them.',
    act: async () => { (await ed()).addPage(); notify('New page added'); },
  },
  { id: 'help.task.group', title: 'Group shapes into a container', hint: 'Select two or more shapes (Ctrl/⌘ G).', command: 'group' },
  { id: 'help.task.space', title: 'Space shapes evenly', hint: 'Select three or more shapes.', command: 'tidy.spaceH' },
  { id: 'help.task.rulers', title: 'Show rulers and pull out guides', hint: 'Drag off a ruler to drop a persistent guide (Alt R).', command: 'view.rulers' },
  { id: 'help.task.present', title: 'Present full screen', hint: 'Presentation mode (F5).', command: 'view.present' },
  { id: 'help.task.critique', title: 'Check the diagram for problems', hint: 'Rule-based critique — no model needed. Each finding carries the fix it would apply.', command: 'ai.critique.run' },
  { id: 'help.task.ollama', title: 'Use a local Ollama model', hint: 'Probes 127.0.0.1:11434. If the browser is refused, the panel prints the OLLAMA_ORIGINS fix.', command: 'ai.model.detectOllama' },
  { id: 'help.task.theme', title: 'Restyle the whole diagram', hint: 'Applies a built-in theme; per-shape overrides stay on top.', command: 'style.theme.reset' },
];

/** Case-insensitive match over title and hint. */
export function filterTasks(query: string, tasks: HelpTask[] = HELP_TASKS): HelpTask[] {
  const q = query.trim().toLowerCase();
  if (!q) return tasks;
  return tasks.filter((t) => t.title.toLowerCase().includes(q) || t.hint.toLowerCase().includes(q));
}

/**
 * Run a task. Registry commands are looked up by id so a disabled command
 * explains itself instead of doing nothing.
 */
export function runHelpTask(task: HelpTask): void {
  if (task.command) {
    const cmd = listCommands().find((c) => c.id === task.command);
    if (!cmd) { notify(`That action is not available in this build (${task.command})`); return; }
    if (cmd.enabled && !cmd.enabled()) { notify(`${cmd.title} — not available right now. ${task.hint}`); return; }
    cmd.run();
    return;
  }
  void task.act?.();
}

// ───────────────────────────────────────────── what's new

export interface HelpNews { version: string; title: string; points: string[] }

export const WHATS_NEW: HelpNews[] = [
  {
    version: 'Unreleased',
    title: 'Documentation',
    points: [
      'This Help panel: first five minutes, a generated shortcut reference, a “how do I…” list that runs the action, and this changelog.',
      'A written user guide under docs/, a rewritten README and a CHANGELOG.',
    ],
  },
  {
    version: '0.1.0',
    title: 'Routing, labels and text',
    points: [
      'Rewritten router: A* over a visibility lattice, a guaranteed escape ring, whole-graph port distribution and lane separation so parallel connectors no longer stack.',
      'Crossover hops (J): horizontal runs jump vertical ones, so a crossing is drawn exactly once.',
      'Border and outside label placement, with a knock-out chip behind border text.',
      'Auto-fit text: off · shrink · fit, solved on a quantised ladder so canvas and export agree exactly.',
    ],
  },
  {
    version: '0.1.0',
    title: 'Interoperability',
    points: [
      `Import and paste from draw.io (plain and compressed), Lucidchart, PlantUML, Mermaid, SVG and ${PRODUCT.jsonLabel} — one sniffer, one set of readers for both paths.`,
      'Export dialog: metadata, header/footer, reference overlay, transparency, padding, PNG scale, page scope, live preview.',
      'PDF export, including one file per page and tiled A4.',
    ],
  },
  {
    version: '0.1.0',
    title: 'Stencils and data',
    points: [
      'ERD entities with typed attributes (PK / FK / PFK / UQ / NN / IX) and crow’s-foot cardinality presets.',
      'BPMN, UML, network and table stencils; tables with a live column overlay.',
      'Shape data, badges, conditional formatting rules and CSV import/export.',
    ],
  },
  {
    version: '0.1.0',
    title: 'AI copilot',
    points: [
      'Deterministic op plans, rule-based critique with applicable fixes, outline → diagram, label normalisation — all without a model.',
      'Providers: none · Ollama · OpenAI-compatible · WebLLM, with connection failures classified and remediated (the OLLAMA_ORIGINS CORS case in particular).',
    ],
  },
  {
    version: '0.1.0',
    title: 'Chrome',
    points: [
      'Per-target context menu (canvas, node, nodes, edge, edges, mixed, container, image, ERD, table, page) driven by a pure model.',
      'Unified Assets library, layers panel, pages strip, minimap, rulers and guides, presentation mode, find-in-diagram.',
    ],
  },
];

// ───────────────────────────────────────────── registration

let ready = false;

/** Open the readable Help dialog. */
export function openHelp(section?: string): void {
  useUI.getState().setHelp(true);
  if (section && typeof window !== 'undefined') {
    // The dialog mounts after the state update; dispatch after React has had a
    // turn to install HelpPanel's section listener.
    setTimeout(() => window.dispatchEvent(new CustomEvent('plota:help-section', { detail: section })), 0);
  }
}

const editableTarget = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return !!el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-help-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-help-css';
  el.textContent = `
[data-panel="help"] .help-lede{margin:0 0 8px;font-size:11.5px;line-height:1.5;color:var(--c-text-mute)}
[data-panel="help"] .help-step{margin:0 0 8px}
[data-panel="help"] .help-step b{display:block;font-size:11.5px;margin-bottom:2px}
[data-panel="help"] .help-step span{display:block;font-size:11px;line-height:1.5;color:var(--c-text-mute)}
[data-panel="help"] .help-task{display:block;width:100%;text-align:left;background:none;border:1px solid transparent;
  border-radius:5px;padding:4px 6px;color:inherit;cursor:pointer;font:inherit}
[data-panel="help"] .help-task:hover{background:var(--c-panel-3);border-color:var(--c-line)}
[data-panel="help"] .help-task b{display:block;font-size:11.5px;font-weight:600}
[data-panel="help"] .help-task span{display:block;font-size:10.5px;line-height:1.45;color:var(--c-text-mute)}
[data-panel="help"] .help-keys{width:100%;border-collapse:collapse}
[data-panel="help"] .help-keys td{padding:2px 4px;font-size:11px;vertical-align:top}
[data-panel="help"] .help-keys td.k{white-space:nowrap;width:1%;font-family:var(--mono);color:var(--c-accent)}
[data-panel="help"] .help-keys tr:hover{background:var(--c-panel-2)}
[data-panel="help"] .help-gt{margin:8px 0 3px;font-size:10px;text-transform:uppercase;letter-spacing:.06em;
  color:var(--c-text-mute)}
[data-panel="help"] .help-news li{font-size:11px;line-height:1.5;margin-bottom:3px}
[data-panel="help"] .help-news ul{margin:2px 0 8px;padding-left:15px}
[data-panel="help"] .help-empty{font-size:11px;color:var(--c-text-mute);padding:6px 4px}
.help-tb-btn{font-weight:700}
.help-modal{position:fixed;inset:0;z-index:320;display:grid;place-items:center;padding:clamp(16px,4vw,48px);
  background:var(--c-scrim-solid,rgba(8,15,26,.55));backdrop-filter:blur(10px) saturate(1.2)}
.help-dialog{display:flex;flex-direction:column;width:min(860px,94vw);height:min(760px,88vh);min-height:420px;
  background:var(--c-panel,#fff);border:1px solid var(--c-line);border-radius:14px;box-shadow:0 24px 70px rgba(var(--c-shadow-rgb),.52),inset 0 1px 0 rgba(255,255,255,.05);
  color:var(--c-text);outline:none;overflow:hidden}
.help-dialog-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 24px 14px;border-bottom:1px solid var(--c-line)}
.help-dialog-head h2{margin:0;font-size:20px;line-height:1.2}
.help-dialog-head p{margin:5px 0 0;color:var(--c-text-mute);font-size:12px}
.help-dialog>[data-panel="help"]{flex:1;min-height:0;overflow:auto;padding:16px 24px 28px}
.help-dialog [data-panel="help"] .help-lede,.help-dialog [data-panel="help"] .help-step span{font-size:12px;line-height:1.6}
.help-dialog [data-panel="help"] .help-step b,.help-dialog [data-panel="help"] .help-task b{font-size:13px}
.help-dialog [data-panel="help"] .help-task span,.help-dialog [data-panel="help"] .help-news li{font-size:12px;line-height:1.55}
.help-dialog [data-panel="help"] .help-keys td{padding:5px 8px;font-size:12px}
.help-dialog [data-panel="help"] .help-gt{margin-top:16px;font-size:11px}
`;
  document.head.appendChild(el);
}

/**
 * The `?` affordance in the toolbar. The Toolbar component is owned elsewhere,
 * so the button is mounted into its own slot with its own React root — the
 * same trick `ai/init.ts` uses for the command bar. The toolbar mounts after
 * this module runs, hence the short poll.
 */
function mountToolbarButton(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-help-slot')) return;
  let tries = 0;
  const place = (): void => {
    const bar = document.querySelector('.toolbar .tb-right');
    if (!bar) {
      if (++tries > 60) window.clearInterval(timer);
      return;
    }
    window.clearInterval(timer);
    if (document.getElementById('dg-help-slot')) return;
    const slot = document.createElement('span');
    slot.id = 'dg-help-slot';
    bar.appendChild(slot);
    void Promise.all([import('react'), import('react-dom/client')]).then(([react, dom]) => {
      dom.createRoot(slot).render(react.createElement('button', {
        type: 'button',
        className: 'ibtn help-tb-btn',
        title: 'Help — first steps, shortcuts and “how do I…” (F1)',
        'aria-label': 'Help',
        'data-help-button': '1',
        onClick: () => openHelp(),
      }, '?'));
    });
  };
  const timer = window.setInterval(place, 120);
  place();
}

function onKey(e: KeyboardEvent): void {
  if (editableTarget(e.target)) return;
  const meta = e.metaKey || e.ctrlKey;
  if (e.key === 'F1' && !meta) { e.preventDefault(); openHelp(); return; }
  if (e.key === '?' && !meta && !e.altKey) { e.preventDefault(); openHelp(); }
}

/** Bring the help feature up. Safe to call more than once. */
export function initHelpFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();

  registerCommands([
    {
      id: 'help.show', title: 'Help: open the help panel', group: 'Help', icon: 'info',
      hint: 'F1', keywords: 'help documentation guide shortcuts getting started how do i manual',
      run: () => openHelp(),
    },
    {
      id: 'help.shortcuts', title: 'Help: keyboard shortcut reference', group: 'Help', icon: 'info',
      keywords: 'keyboard shortcuts keys bindings cheatsheet',
      run: () => openHelp('keys'),
    },
    {
      id: 'help.tasks', title: 'Help: how do I…', group: 'Help', icon: 'info',
      keywords: 'help tasks how to recipes walkthrough',
      run: () => openHelp('tasks'),
    },
    {
      id: 'help.whatsnew', title: 'Help: what’s new', group: 'Help', icon: 'history',
      keywords: 'changelog release notes new changes',
      run: () => openHelp('news'),
    },
  ]);

  if (typeof window === 'undefined') return;
  window.addEventListener('keydown', onKey, true);
  mountToolbarButton();

}
