/**
 * Auto Layout in the editor: one button, a full control panel behind it, and a
 * preview that costs nothing to reject.
 *
 * Everything is registered through `ui/commandRegistry`, so no shared chrome
 * file has to know this exists:
 *
 *   command  `layout.tidy`      run the engine and show the ghost preview
 *   command  `layout.apply`     commit the preview as ONE undo entry
 *   command  `layout.<algo>`    the same, with the algorithm named
 *   panel    Layout             algorithm, direction, spacing, preserve toggles
 *                               and the diagram-quality readout
 *   overlay  layout-preview     dashed ghosts of where the shapes will land
 *
 * The preview never touches the document, so cancelling leaves the history
 * exactly as it was; applying writes every shape in a single `mutate()`, so it
 * is a single undo.
 */
import { createElement, useEffect, useReducer } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { create } from 'zustand';
import { useEditor } from '../engine/store.ts';
import type { Doc, ID } from '../engine/types.ts';
import { registerCommands, registerOverlay, registerPanel } from '../ui/commandRegistry.ts';
import { Field, Section, SelectInput, Toggle } from '../ui/bits';
import { useUI } from '../ui/uiState.ts';
import { docAxis } from './axis.ts';
import { chooseAlgorithm } from './choose.ts';
import { applyLayoutTo, graphOfDoc, layoutDoc, measureDoc } from './graph.ts';
import { inferIntent } from './infer.ts';
import { splitIntoViews } from './splitViews.ts';
import { metricLines } from './metrics.ts';
import type {
  AlgorithmName, Direction, LayoutOptions, LayoutResult, QualityMetrics,
} from './types.ts';
import { ALGORITHM_LABEL, ALGORITHMS, DEFAULT_SPACING } from './types.ts';

const ed = (): ReturnType<typeof useEditor.getState> => useEditor.getState();
const ui = (): ReturnType<typeof useUI.getState> => useUI.getState();

/** The page (and shapes) the one selected shape links to (A0 PR 9.2: `meta.viewLink`), if it is on this document. */
function linkedPage(): { page: ID; nodes: ID[] } | null {
  const s = ed();
  if (s.sel.nodes.length !== 1) return null;
  const l = s.doc.nodes[s.sel.nodes[0]]?.meta?.viewLink as { page?: unknown; nodes?: unknown } | undefined;
  if (!l || typeof l.page !== 'string' || !s.pages.some((p) => p.id === l.page)) return null;
  return { page: l.page, nodes: Array.isArray(l.nodes) ? l.nodes.filter((x): x is string => typeof x === 'string') : [] };
}

// ───────────────────────────────────────────── store

export interface LayoutSettings {
  algorithm: AlgorithmName | 'auto';
  direction: Direction;
  nodeGap: number;
  rankGap: number;
  preserveIntent: boolean;
  respectLocks: boolean;
  containerAware: boolean;
  /** lay out only the selection when there is one */
  selectionOnly: boolean;
}

export const DEFAULT_SETTINGS: LayoutSettings = {
  algorithm: 'auto',
  direction: 'down',
  nodeGap: DEFAULT_SPACING.nodeGap,
  rankGap: DEFAULT_SPACING.rankGap,
  preserveIntent: true,
  respectLocks: true,
  containerAware: true,
  // with two or more shapes selected, Tidy arranges those (as it did); nothing selected, the whole drawing
  selectionOnly: true,
};

interface LayoutUIState {
  settings: LayoutSettings;
  preview: LayoutResult | null;
  /** what the classifier would pick, and why */
  advice: string;
  notes: string[];
  /**
   * Whether the operator has chosen a direction by hand this session.
   *
   * Until they do, the panel follows whatever axis the document declares, so a
   * pasted `flowchart LR` reads "Left to right". Once they pick one, it is
   * theirs and nothing re-points it under them.
   */
  directionTouched: boolean;
  set(patch: Partial<LayoutSettings>): void;
  run(over?: Partial<LayoutSettings>): void;
  apply(): void;
  cancel(): void;
}

export const useLayoutUI = create<LayoutUIState>((setState, get) => ({
  settings: { ...DEFAULT_SETTINGS },
  preview: null,
  advice: '',
  notes: [],
  directionTouched: false,

  set(patch) {
    setState((s) => ({
      settings: { ...s.settings, ...patch },
      ...(patch.direction !== undefined ? { directionTouched: true } : {}),
    }));
    if (get().preview) get().run();
  },

  run(over) {
    const settings = { ...get().settings, ...over };
    const doc = ed().doc;
    const sel = ed().sel.nodes;
    const only = settings.selectionOnly && sel.length >= 2 ? sel : undefined;
    const declared = docAxis(doc);
    // Show what we are about to do. The select is inert on the auto path, so
    // leaving it reading "Top to bottom" while the run goes left-to-right is a
    // lie the panel tells about its own behaviour.
    if (declared && !get().directionTouched && settings.direction !== declared) {
      settings.direction = declared;
    }
    const options = optionsOf(settings, only, declared);
    const result = layoutDoc(doc, options);
    // A document with a structure no algorithm can express (a sequence
    // diagram, a figure page) gets no preview and no ghosts: there is nothing
    // to accept. The reason goes into `advice`, which the panel already shows.
    if (result.refusal) {
      setState({ settings, preview: null, advice: result.refusal, notes: [] });
      hideBar();
      return;
    }
    const graph = graphOfDoc(doc, { only });
    const choice = chooseAlgorithm(graph, null);
    setState({
      settings,
      preview: result,
      advice: settings.algorithm === 'auto'
        ? `${ALGORITHM_LABEL[result.hints.algorithm]} — ${choice.why}`
        : ALGORITHM_LABEL[result.hints.algorithm],
      notes: settings.preserveIntent ? inferIntent(graph).notes : [],
    });
    showBar();
  },

  apply() {
    const p = get().preview;
    if (!p) return;
    // nothing to write, and an empty mutate would still cost an undo step
    if (p.strategy === 'unchanged') { get().cancel(); return; }
    let changed = 0;
    ed().mutate('Auto layout', (d: Doc) => { changed = applyLayoutTo(d, p).length; });
    setState({ preview: null });
    hideBar();
    // a result that no longer fits the sheet is worth saying out loud: the
    // engine picked the best layout available, but the page is now too small
    const spill = p.after.pageFit < 1
      ? ` — ${Math.round((1 - p.after.pageFit) * 100)}% of it is off the page, make the page bigger`
      : '';
    ui().notify(p.strategy === 'tidied'
      ? `Tidied in place: ${changed} shape(s) nudged, quality ${p.before.score} → ${p.after.score} — one undo step${spill}`
      : `Auto layout: ${changed} shape(s) placed, quality ${p.before.score} → ${p.after.score} — one undo step${spill}`);
  },

  cancel() {
    setState({ preview: null });
    hideBar();
  },
}));

export function optionsOf(s: LayoutSettings, only?: ID[], declared?: Direction): LayoutOptions & { only?: ID[] } {
  return {
    algorithm: s.algorithm,
    // 'auto' lets the engine keep the drawing's own direction — unless the
    // document states one, which is a stronger signal than anything the engine
    // can infer from edge vectors, and which `runLayout` will then not
    // overturn for the sake of a nicer bounding box.
    direction: s.algorithm === 'auto' && s.preserveIntent ? declared : s.direction,
    spacing: { nodeGap: s.nodeGap, rankGap: s.rankGap },
    preserveIntent: s.preserveIntent,
    respectLocks: s.respectLocks,
    containerAware: s.containerAware,
    only,
    // the panel commits through `applyLayoutTo`, which writes the connector
    // endpoints a structured tidy carries as well as the boxes
    structured: 'rebuild',
  };
}

// ───────────────────────────────────────────── preview overlay

function PreviewOverlay(): JSX.Element | null {
  const preview = useLayoutUI((s) => s.preview);
  if (!preview) return null;
  const doc = ed().doc;
  return (
    <g pointerEvents="none" opacity={0.95}>
      {preview.positions.map((p) => {
        const n = doc.nodes[p.id];
        if (!n) return null;
        const same = n.x === p.x && n.y === p.y && n.w === p.w && n.h === p.h;
        return (
          <g key={p.id}>
            {!same && (
              <line x1={n.x + n.w / 2} y1={n.y + n.h / 2} x2={p.x + p.w / 2} y2={p.y + p.h / 2}
                    stroke="var(--c-accent)" strokeWidth={1} strokeDasharray="3 3" opacity={0.5} />
            )}
            <rect x={p.x} y={p.y} width={p.w} height={p.h} rx={6}
                  fill="var(--c-accent)" fillOpacity={same ? 0.05 : 0.12}
                  stroke="var(--c-accent)" strokeWidth={1.5} strokeDasharray="6 4" />
          </g>
        );
      })}
    </g>
  );
}

// ───────────────────────────────────────────── floating apply bar

let barRoot: ReturnType<typeof createRoot> | null = null;

function ApplyBar(): JSX.Element | null {
  const preview = useLayoutUI((s) => s.preview);
  const advice = useLayoutUI((s) => s.advice);
  const apply = useLayoutUI((s) => s.apply);
  const cancel = useLayoutUI((s) => s.cancel);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!useLayoutUI.getState().preview) return;
      if (e.key === 'Escape') { cancel(); }
      if (e.key === 'Enter') { apply(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [apply, cancel]);
  if (!preview) return null;
  const delta = Math.round((preview.after.score - preview.before.score) * 10) / 10;
  /**
   * A run that changes nothing has to say so in words. "quality 87 → 87 (+0),
   * 0 moved" is the same readout a broken button would give, and that is
   * exactly how it was read; the engine actually scored several layouts
   * against the drawing and none of them beat it, which is an answer.
   */
  const settled = preview.strategy === 'unchanged';
  return (
    <div className="dg-layout-bar">
      <span className="dg-layout-bar-title">Tidy Up preview</span>
      <span className="dg-layout-bar-meta">{settled ? 'Already tidy' : advice}</span>
      {settled ? (
        <span className="dg-layout-bar-meta">
          nothing beat your arrangement (quality {preview.before.score}/100) — pick an algorithm
          above to force a change
        </span>
      ) : (
        <>
          <span className={'dg-layout-bar-score' + (delta >= 0 ? ' up' : ' down')}>
            quality {preview.before.score} → {preview.after.score} ({delta >= 0 ? '+' : ''}{delta})
          </span>
          <span className="dg-layout-bar-meta">
            {preview.strategy === 'tidied' ? 'kept your arrangement · ' : ''}
            {preview.moved} moved · {preview.after.crossings} crossings · {preview.elapsedMs}ms
          </span>
        </>
      )}
      <button type="button" className="dg-layout-btn ghost" onClick={cancel}>
        {settled ? 'Close (Esc)' : 'Cancel (Esc)'}
      </button>
      {!settled && (
        <button type="button" className="dg-layout-btn go" onClick={apply}>Apply (Enter)</button>
      )}
    </div>
  );
}

function showBar(): void {
  if (typeof document === 'undefined') return;
  injectCss();
  if (!barRoot) {
    const host = document.createElement('div');
    host.id = 'dg-layout-dock';
    document.body.appendChild(host);
    barRoot = createRoot(host);
    barRoot.render(createElement(ApplyBar));
  }
}
const hideBar = (): void => { /* the bar unmounts itself when preview clears */ };

// ───────────────────────────────────────────── panel

function MetricTile({ label, value, next, hero }: { label: string; value: string | number; next?: string | number; hero?: boolean }): JSX.Element {
  return (
    <div className={'dg-layout-kpi' + (hero ? ' hero' : '')}>
      <span className="dg-layout-kpi-l">{label}</span>
      <span className="dg-layout-kpi-v">
        {value}
        {next !== undefined && next !== value ? <span className="dg-layout-kpi-next"> → {next}</span> : null}
      </span>
    </div>
  );
}

function LayoutPanel(): JSX.Element {
  const s = useLayoutUI((x) => x.settings);
  const set = useLayoutUI((x) => x.set);
  const run = useLayoutUI((x) => x.run);
  const preview = useLayoutUI((x) => x.preview);
  const advice = useLayoutUI((x) => x.advice);
  const notes = useLayoutUI((x) => x.notes);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => useEditor.subscribe(() => tick()), []);

  const live: QualityMetrics = preview ? preview.after : measureDoc(ed().doc);
  const base = preview ? preview.before : live;

  return (
    <div className="panel-scroll dg-layout-panel" data-panel="layout">
      <div className="sect dg-layout-hero">
        <button type="button" className="btn pri" style={{ width: '100%' }} onClick={() => run()}>
          Tidy Up
        </button>
        <p className="dg-layout-advice">{advice || 'Runs the best-fitting algorithm for this diagram.'}</p>
      </div>

      <Section title="Algorithm">
        <div className="prop-grid">
          <Field label="Layout" wide>
            <SelectInput
              value={s.algorithm}
              options={[
                { value: 'auto', label: 'Automatic (choose for me)' },
                ...ALGORITHMS.map((a) => ({ value: a, label: ALGORITHM_LABEL[a] })),
              ]}
              onChange={(v) => set({ algorithm: v as AlgorithmName | 'auto' })}
            />
          </Field>
          <Field label="Direction" wide>
            <div className="seg" role="group" aria-label="Layout direction">
              {([
                ['down', '↓ TB'],
                ['right', '→ LR'],
                ['up', '↑ BT'],
                ['left', '← RL'],
              ] as const).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  className={'seg-b' + (s.direction === val ? ' on' : '')}
                  aria-pressed={s.direction === val}
                  onClick={() => set({ direction: val })}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Shape gap">
            <input
              className="inp"
              type="number"
              min={8}
              max={400}
              value={s.nodeGap}
              onChange={(e) => set({ nodeGap: Number(e.target.value) || DEFAULT_SPACING.nodeGap })}
            />
          </Field>
          <Field label="Layer gap">
            <input
              className="inp"
              type="number"
              min={8}
              max={400}
              value={s.rankGap}
              onChange={(e) => set({ rankGap: Number(e.target.value) || DEFAULT_SPACING.rankGap })}
            />
          </Field>
        </div>
      </Section>

      <Section title="Preserve">
        <div className="dg-layout-toggles">
          <Toggle checked={s.preserveIntent} label="Keep my arrangement" onChange={(v) => set({ preserveIntent: v })} />
          <Toggle checked={s.respectLocks} label="Never move locked shapes" onChange={(v) => set({ respectLocks: v })} />
          <Toggle checked={s.containerAware} label="Lay out containers separately" onChange={(v) => set({ containerAware: v })} />
          <Toggle checked={s.selectionOnly} label="Selection only" onChange={(v) => set({ selectionOnly: v })} />
        </div>
      </Section>

      {notes.length > 0 && (
        <Section title="Kept from your drawing">
          <ul className="dg-layout-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </Section>
      )}

      <Section title="Diagram quality" defaultOpen={false}>
        <div className="dg-layout-kpi-grid">
          <MetricTile hero label="Overall score" value={base.score} next={preview ? live.score : undefined} />
          <MetricTile label="Crossings" value={base.crossings} next={preview ? live.crossings : undefined} />
          <MetricTile label="Bends" value={base.bends} next={preview ? live.bends : undefined} />
          <MetricTile label="Overlaps" value={base.overlaps} next={preview ? live.overlaps : undefined} />
          <MetricTile label="Struck through" value={base.edgeOcclusions} next={preview ? live.edgeOcclusions : undefined} />
          <MetricTile label="On page" value={pct(base.pageFit)} next={preview ? pct(live.pageFit) : undefined} />
          <MetricTile label="Edge length" value={base.totalEdgeLength} next={preview ? live.totalEdgeLength : undefined} />
          <MetricTile label="Alignment" value={pct(base.alignmentScore)} next={preview ? pct(live.alignmentScore) : undefined} />
          <MetricTile label="Spacing" value={pct(base.spacingConsistency)} next={preview ? pct(live.spacingConsistency) : undefined} />
          <MetricTile label="Containers" value={base.containerViolations} next={preview ? live.containerViolations : undefined} />
          <MetricTile label="Aspect" value={base.aspect} next={preview ? live.aspect : undefined} />
          <MetricTile label="Compactness" value={pct(base.compactness)} next={preview ? pct(live.compactness) : undefined} />
        </div>
        {preview && preview.violations.length > 0 && (
          <p className="dg-layout-warn">Could not satisfy: {preview.violations.slice(0, 4).join('; ')}</p>
        )}
      </Section>
    </div>
  );
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;

// ───────────────────────────────────────────── css

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-layout-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-layout-css';
  el.textContent = `
.dg-layout-bar{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:60;
  display:flex;gap:12px;align-items:center;padding:9px 14px;border-radius:10px;
  background:var(--c-panel,var(--c-panel));color:var(--c-text,var(--c-text));
  border:1px solid var(--c-line,var(--c-line));box-shadow:0 10px 30px rgba(var(--c-shadow-rgb), .45);
  font:400 12px/1.4 var(--font,system-ui);max-width:min(94vw,980px);flex-wrap:wrap}
.dg-layout-bar-title{font-weight:700}
.dg-layout-bar-meta{opacity:.72}
.dg-layout-bar-score.up{color:var(--c-green);font-weight:600}
.dg-layout-bar-score.down{color:var(--c-red);font-weight:600}
.dg-layout-btn{border-radius:7px;padding:5px 11px;font:inherit;cursor:pointer;
  border:1px solid var(--c-line,var(--c-line));background:transparent;color:inherit}
.dg-layout-btn.go{background:var(--c-accent);border-color:var(--c-accent);color:var(--c-accent-ink);font-weight:700}
.dg-layout-hero{padding:10px}
.dg-layout-advice{margin:7px 0 0;color:var(--c-text-dim);font-size:11.5px;line-height:1.45}
.dg-layout-toggles{display:flex;flex-direction:column;gap:6px;padding:2px 0}
.dg-layout-notes{margin:2px 0 0 16px;padding:0;font-size:11.5px;color:var(--c-text-dim);line-height:1.5}
.dg-layout-kpi-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.dg-layout-kpi{display:flex;flex-direction:column;gap:2px;padding:7px 9px;border-radius:8px;background:var(--c-sunken);border:1px solid var(--c-line-soft);min-width:0}
.dg-layout-kpi.hero{grid-column:1 / -1;flex-direction:row;align-items:center;justify-content:space-between;background:var(--c-accent-dim);border-color:var(--c-accent-line)}
.dg-layout-kpi-l{font-size:10.5px;color:var(--c-text-mute);font-weight:500}
.dg-layout-kpi-v{font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--c-text)}
.dg-layout-kpi.hero .dg-layout-kpi-v{color:var(--c-accent);font-size:15px}
.dg-layout-kpi-next{color:var(--c-accent);font-weight:600}
.dg-layout-warn{color:var(--c-red);font-size:11px;margin-top:8px}`;
  document.head.appendChild(el);
}

// ───────────────────────────────────────────── bootstrap

let ready = false;

function addPanel(p: Parameters<typeof registerPanel>[0]): void {
  registerPanel(p);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(p), 0);
}

/** Idempotent. Safe to call from more than one entry point. */
export function initLayoutFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();

  addPanel({
    id: 'layout',
    title: 'Layout',
    side: 'right',
    order: 30,
    icon: 'distV',
    render: () => createElement(LayoutPanel),
  });

  registerOverlay({
    id: 'layout-preview',
    layer: 'canvas',
    order: 80,
    render: () => createElement(PreviewOverlay),
  });

  const tidy = (over?: Partial<LayoutSettings>): void => {
    if (Object.keys(ed().doc.nodes).length < 2) { ui().notify('Nothing to lay out yet'); return; }
    useLayoutUI.getState().run(over);
    const { preview: p, advice } = useLayoutUI.getState();
    // no preview means the run was refused, and `run` left the reason behind
    if (!p) { ui().notify(advice); return; }
    ui().notify(p.strategy === 'unchanged'
      ? `Already tidy — nothing scored better than your arrangement (${p.before.score}/100)`
      : p.hints.structure === 'sequence'
        ? 'Sequence tidy: actors re-spaced, lifelines and messages carried with them '
          + '— Enter to apply, Esc to cancel'
        : `Tidy Up: quality ${p.before.score} → ${p.after.score} — Enter to apply, Esc to cancel`);
  };

  registerCommands([
    {
      id: 'layout.tidy',
      title: '✨ Tidy Up — auto layout this diagram',
      group: 'Layout',
      icon: 'distV',
      hint: 'Chooses the algorithm itself, previews, applies as one undo step',
      keywords: 'auto layout tidy arrange clean organise beautify hierarchical sugiyama',
      run: () => tidy({ algorithm: 'auto' }),
    },
    {
      id: 'layout.views.split',
      title: 'Split into overview + details',
      group: 'Layout',
      icon: 'distV',
      hint: 'A large sectioned flowchart as an overview page and one linked page per section (this page is kept)',
      keywords: 'split overview detail pages sections large chart views decompose',
      run: () => { void splitIntoViews(); },
    },
    {
      id: 'layout.views.follow',
      title: 'Go to linked page',
      group: 'Layout',
      icon: 'check',
      keywords: 'follow link page overview detail stub section open',
      enabled: () => linkedPage() !== null,
      run: () => {
        const l = linkedPage();
        if (!l) return;
        ed().switchPage(l.page);
        if (l.nodes.length) useEditor.setState({ sel: { nodes: l.nodes.filter((id) => !!ed().doc.nodes[id]), edges: [] } });
      },
    },
    {
      id: 'layout.apply',
      title: 'Auto layout: apply the preview',
      group: 'Layout',
      icon: 'check',
      keywords: 'auto layout apply commit',
      enabled: () => !!useLayoutUI.getState().preview,
      run: () => useLayoutUI.getState().apply(),
    },
    {
      id: 'layout.cancel',
      title: 'Auto layout: discard the preview',
      group: 'Layout',
      icon: 'close',
      keywords: 'auto layout cancel discard',
      enabled: () => !!useLayoutUI.getState().preview,
      run: () => useLayoutUI.getState().cancel(),
    },
    {
      id: 'layout.panel',
      title: 'Auto layout: open the controls',
      group: 'Layout',
      icon: 'distV',
      keywords: 'auto layout options algorithm direction spacing panel',
      run: () => { if (!ui().inspectorOpen) ui().toggleInspector(); ui().notify('Layout controls are in the right rail'); },
    },
    {
      id: 'layout.measure',
      title: 'Diagram quality: measure this diagram',
      group: 'Layout',
      icon: 'info',
      keywords: 'quality score crossings overlaps metrics measure readout',
      run: () => ui().notify(metricLines(measureDoc(ed().doc)).slice(0, 5).join(' · ')),
    },
    ...ALGORITHMS.map((a) => ({
      id: `layout.${a}`,
      title: `Auto layout: ${ALGORITHM_LABEL[a]}`,
      group: 'Layout',
      icon: 'distV' as const,
      keywords: `auto layout ${a} arrange`,
      run: () => tidy({ algorithm: a }),
    })),
  ]);
}
