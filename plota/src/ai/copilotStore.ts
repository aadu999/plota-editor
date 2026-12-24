/**
 * The stateful half of the copilot: it holds the current proposal, previews it
 * against a cloned document, and applies it through the editor store as ONE
 * undoable history entry.
 *
 * All the thinking lives in the pure modules (`copilot.ts`, `critique.ts`,
 * `outline.ts`, `semantic.ts`, `labels.ts`); this file only moves data.
 */
import { create } from 'zustand';
import type { ID } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { canvasSize } from '../ui/util';
import { cachedVector, isReady as embedderReady } from './embeddings';
import { isLLMReady, rawChat } from './llm';
import { providerChat, providerReady, providerSummary, setWebllmBridge } from './providerStore.ts';

// Give the provider registry access to the in-browser engine (see WebllmBridge).
setWebllmBridge({ isReady: isLLMReady, chat: (system, user, opts) => rawChat(system, user, opts) });
import type { Op } from './ops.ts';
import { applyPlan, applyPlanTo, planDiff, summarizePlan } from './ops.ts';
import type { PlanDiff } from './ops.ts';
import { deterministicPlan, fullCritique, planEdit } from './copilot.ts';
import type { ChatFn } from './copilot.ts';
import type { Finding } from './critique.ts';
import { critiqueSummary, mergeDuplicateOps } from './critique.ts';
import { ACTION_TITLE, reviewProposal } from './reviewActions.ts';
import { labelOps } from './labels.ts';
import type { LabelAction } from './labels.ts';
import { duplicatePairs, findByMeaning, semanticGroups, smartConnect } from './semantic.ts';
import type { MeaningHit } from './semantic.ts';
import { outlineOps } from './outline.ts';
import { describeOutcome, findIcons } from './iconSearch.ts';
import type { IconHit, IconSearchOutcome } from './iconSearch.ts';
import { vendorMarkRevision, warmVendorMarks } from '../assets/icons/vendorMarks.ts';
import { growPageForApply } from '../io/pageFit';
import { exportAs } from '../io';
import type { ExportFormat, ExportOptions, ExportResult } from '../io';
import { mermaidToFile } from '../io/mermaid.ts';
import { directIntent } from './intents.ts';
import { reviewSummary } from '../layout/reviewSummary.ts';
import type { ReviewNextAction, ReviewSummary } from '../layout/reviewSummary.ts';
import { splitIntoViews } from '../layout/splitViews.ts';

export interface Proposal {
  /** what the user asked for, or the action name */
  title: string;
  ops: Op[];
  notes: string[];
  source: 'model' | 'deterministic' | 'rule';
  /** one line per op */
  lines: string[];
  diff: PlanDiff;
  warnings: string[];
}

export interface CopilotState {
  input: string;
  busy: boolean;
  error: string | null;
  proposal: Proposal | null;
  /** label of the last applied plan, for the Undo affordance */
  lastApplied: string | null;
  findings: Finding[];
  critiqueNote: string;
  /** the layout review of the page as it was last read (`runReview`) */
  review: ReviewSummary | null;
  search: string;
  hits: MeaningHit[];
  /** transcript of what the copilot has done, newest last */
  log: { role: 'you' | 'copilot'; text: string }[];

  setInput(v: string): void;
  setSearch(v: string): void;
  propose(instruction?: string): Promise<void>;
  proposeOps(title: string, ops: Op[], notes?: string[], source?: Proposal['source']): void;
  clear(): void;
  apply(): void;
  undoLast(): void;
  runCritique(): Promise<void>;
  /** "Explain this layout": the review score and top defects, in words, with the actions that can lower it */
  runReview(): ReviewSummary | null;
  /** run one of the review's actions: Tidy and the critique fixes as a proposal with the before/after score, the split directly */
  reviewAct(action: ReviewNextAction['action']): void;
  applyFinding(f: Finding): void;
  previewFinding(f: Finding): void;
  applyAllFixes(): void;
  fromOutline(text: string): void;
  runLabels(action: LabelAction): void;
  connectSelected(): void;
  groupRelated(): void;
  mergeDuplicates(): void;
  runSearch(q: string): void;
  /**
   * "Find me an icon for X" — the copilot's icon tool. Answers from the
   * bundled catalogue with no model and no network, and upgrades to a genuine
   * vendor mark from Iconify when one is reachable.
   */
  findIcon(query?: string): Promise<IconSearchOutcome>;
  /** the last icon search, so the panel can offer the results */
  iconHits: IconHit[];
}

const ed = () => useEditor.getState();
const ui = () => useUI.getState();

/**
 * The chat adapter for whichever provider is selected (Ollama, an
 * OpenAI-compatible server, in-browser WebLLM), or undefined when there is no
 * model — in which case the deterministic planner runs on its own.
 */
export function maybeChat(): ChatFn | undefined {
  return providerChat();
}

/** Cached embedding vectors, or undefined when the embedder is cold. */
export const maybeVectors = (): ((t: string) => Float32Array | undefined) | undefined =>
  (embedderReady() ? cachedVector : undefined);

/**
 * The `auto_layout` op's provider. It runs the real layout engine
 * (`src/layout`), so an AI plan and the canvas's Tidy Up button produce the
 * same geometry; `planLayout`'s cheap layered guess is only the fallback for a
 * document the engine declines (fewer than two layoutable shapes).
 */
/** Exported so the WebMCP bridge applies plans through the identical path (and the MCP, `layout/tidyWhole.ts`). */
import { layoutFor } from '../layout/tidyWhole.ts';
export { layoutFor };

function buildProposal(title: string, ops: Op[], notes: string[], source: Proposal['source'], warnings: string[] = []): Proposal | null {
  if (!ops.length) return null;
  const before = ed().doc;
  const { doc: after } = applyPlan(before, ops, { layout: layoutFor });
  const diff = planDiff(before, after);
  revealDiff(diff);
  return { title, ops, notes, source, lines: summarizePlan(before, ops), diff, warnings };
}

/**
 * Scroll the viewport onto the pending change, so the ghost preview is
 * actually on screen. Nothing is zoomed — only panned.
 */
function revealDiff(diff: PlanDiff): void {
  const boxes = [
    ...diff.added, ...diff.removed,
    ...diff.moved.map((m) => m.after), ...diff.relabelled.map((m) => m.after),
  ];
  if (!boxes.length) return;
  const cx = (Math.min(...boxes.map((b) => b.x)) + Math.max(...boxes.map((b) => b.x + b.w))) / 2;
  const cy = (Math.min(...boxes.map((b) => b.y)) + Math.max(...boxes.map((b) => b.y + b.h))) / 2;
  const { w, h } = canvasSize();
  if (!w || !h) return;
  const st = ed();
  const z = st.view.zoom;
  const sx = cx * z + st.view.x;
  const sy = cy * z + st.view.y;
  // only move if the change is off-screen or right at the edge
  if (sx > 60 && sx < w - 60 && sy > 60 && sy < h - 60) return;
  st.setView({ x: w / 2 - cx * z, y: h / 2 - cy * z });
}

/** The label of the selected shape — a sensible default icon query. */
function selectionLabel(): string {
  const st = ed();
  const id = st.sel.nodes[0];
  return (id ? st.doc.nodes[id]?.text : '') ?? '';
}

/**
 * Fetch the genuine vendor marks the planned ops ask for. Returns true when at
 * least one real mark arrived, which is the caller's signal to re-plan so the
 * compiled document carries logos rather than stand-ins. Bounded so a slow or
 * blocked network delays a diagram by a moment at most, and never fails.
 */
async function upgradeMarks(ops: Op[]): Promise<boolean> {
  const words = ops
    .map((o) => (o.op === 'add_node' && typeof o.args.icon === 'string' ? o.args.icon : ''))
    .filter(Boolean);
  if (!words.length) return false;
  const before = vendorMarkRevision();
  try {
    await Promise.race([
      warmVendorMarks(words, { timeoutMs: 2500 }),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
  } catch { /* never let icon polish block a diagram */ }
  return vendorMarkRevision() !== before;
}

export const useCopilot = create<CopilotState>((set, get) => ({
  input: '',
  busy: false,
  error: null,
  proposal: null,
  lastApplied: null,
  findings: [],
  critiqueNote: '',
  review: null,
  search: '',
  hits: [],
  iconHits: [],
  log: [],

  setInput(v) { set({ input: v }); },
  setSearch(v) { set({ search: v }); },

  async propose(instruction) {
    const text = (instruction ?? get().input).trim();
    if (!text) { set({ error: 'Describe the change you want first.' }); return; }
    set({ busy: true, error: null });
    try {
      // Export and multi-page Mermaid import are not ops (an op edits one
      // Doc; these download a file or add pages), so they are recognised here
      // before planning — the same two actions the WebMCP bridge exposes.
      const intent = directIntent(text);
      if (intent?.kind === 'review') {
        set({ input: '' });
        const s = get().runReview();
        if (s && intent.improve) {
          const first = s.next.find((n) => n.action !== 'split_views');
          if (first) get().reviewAct(first.action);
        }
        return;
      }
      if (intent?.kind === 'export') {
        const res = await exportDiagram(intent.format);
        set((s) => ({ input: '', log: [...s.log, { role: 'you' as const, text }, { role: 'copilot' as const, text: `Exported ${res.filename || intent.format}.` }] }));
        return;
      }
      if (intent?.kind === 'mermaid-views') {
        const res = importMermaidViews(intent.source);
        if (!res.ok) set({ error: res.error });
        else set({ input: '' });
        return;
      }
      const doc = ed().doc;
      const outcome = await planEdit({
        doc,
        instruction: text,
        selection: ed().sel.nodes,
        chat: maybeChat(),
        vectors: maybeVectors(),
      });
      // A cloud request should draw real service marks, not neutral stand-ins.
      // The plan names its icon words, so: plan, then fetch the marks those
      // words imply. Best effort and time-boxed — offline this is a no-op and
      // the stand-ins stand, labelled as stand-ins rather than passed off as
      // the real logo.
      //
      // This used to call `planEdit` a **second time** when a mark arrived,
      // which meant a second whole generation from a sampling model: the panel
      // had streamed plan A and then quietly showed plan B, with a different
      // op count, under a note that only mentioned icons. That is the reported
      // "i see the model streaming but the content presented is not what it
      // streamed … three runs gave 12, 18 and 17 operations".
      //
      // Re-planning was never needed for this. `applyPlan` resolves icon words
      // at apply time and `resolveIcon`'s memo is invalidated by
      // `vendorMarkRevision()`, so the *same* ops draw the upgraded mark.
      // Measured: with the ops unchanged, priming a genuine `logos:aws-lambda`
      // changes the applied node's `image.src` — asserted in
      // tests/aiIconRouting.test.mjs. `buildProposal` below re-applies them.
      const upgraded = await upgradeMarks(outcome.ops);
      const final = outcome;
      if (upgraded) final.notes.push('Vendor icons upgraded to the real service marks from Iconify.');
      const proposal = buildProposal(text, final.ops, final.notes, final.source === 'none' ? 'rule' : final.source, final.warnings);
      set((s) => ({
        proposal,
        error: proposal ? null : (final.error ?? final.notes[final.notes.length - 1] ?? 'Nothing to do.'),
        log: [...s.log,
          { role: 'you' as const, text },
          { role: 'copilot' as const, text: proposal ? `${final.notes.join(' ')} — ${proposal.ops.length} operation(s) ready to preview.` : (final.error ?? final.notes.join(' ')) }],
      }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ busy: false });
    }
  },

  proposeOps(title, ops, notes = [], source = 'rule') {
    const proposal = buildProposal(title, ops, notes, source);
    set({ proposal, error: proposal ? null : `${title}: nothing to change.` });
  },

  clear() { set({ proposal: null, error: null }); },

  apply() {
    const p = get().proposal;
    if (!p) return;
    const label = `AI: ${p.title.length > 40 ? p.title.slice(0, 39) + '…' : p.title}`;
    let added: ID[] = [];
    ed().mutate(label, (d) => {
      const res = applyPlanTo(d, p.ops, { layout: layoutFor });
      // the sheet makes room for what the copilot just drew — see io/pageFit
      growPageForApply(d, res);
      added = res.addedNodes;
    });
    if (added.length) ed().select({ nodes: added, edges: [] });
    set((s) => ({
      proposal: null,
      lastApplied: label,
      log: [...s.log, { role: 'copilot', text: `Applied ${p.ops.length} operation(s) as one undo step: “${label}”.` }],
    }));
    ui().notify(`${label} — applied as one undo step`);
  },

  undoLast() {
    ed().undo();
    const label = get().lastApplied;
    set({ lastApplied: null });
    ui().notify(label ? `Undone: ${label}` : 'Undone');
  },

  runReview() {
    try {
      const s = reviewSummary(ed().doc);
      const offers = s.next.map((n) => ACTION_TITLE[n.action]).join(', ');
      set((st) => ({
        review: s, error: null,
        log: [...st.log, { role: 'copilot' as const, text: [...s.words, offers ? `I can: ${offers}.` : 'Nothing to improve.'].join('\n') }],
      }));
      return s;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  reviewAct(action) {
    if (action === 'split_views') { void splitIntoViews(); return; }
    const r = reviewProposal(ed().doc, action, { layout: layoutFor });
    if (!r) { ui().notify('Nothing mechanically fixable right now'); return; }
    get().proposeOps(r.title, r.ops, r.notes, 'rule');
  },

  async runCritique() {
    set({ busy: true, error: null });
    try {
      const { findings, notes } = await fullCritique(ed().doc, { chat: maybeChat(), vectors: maybeVectors() });
      set({ findings, critiqueNote: [critiqueSummary(findings), ...notes].join(' ') });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ busy: false });
    }
  },

  previewFinding(f) {
    if (!f.ops.length) {
      ed().select({ nodes: f.nodes, edges: f.edges });
      return;
    }
    get().proposeOps(f.fix ?? f.title, f.ops, [f.detail], 'rule');
  },

  applyFinding(f) {
    if (!f.ops.length) { ed().select({ nodes: f.nodes, edges: f.edges }); return; }
    const label = `AI fix: ${f.rule}`;
    ed().mutate(label, (d) => { growPageForApply(d, applyPlanTo(d, f.ops, { layout: layoutFor })); });
    set((s) => ({
      lastApplied: label,
      findings: s.findings.filter((x) => x.id !== f.id),
      proposal: null,
    }));
    ui().notify(`${f.fix ?? f.title} — applied (⌘Z to undo)`);
  },

  applyAllFixes() {
    const fixable = get().findings.filter((f) => f.ops.length);
    if (!fixable.length) { ui().notify('Nothing mechanically fixable right now'); return; }
    get().proposeOps(`Apply ${fixable.length} critique fixes`, fixable.flatMap((f) => f.ops),
      fixable.map((f) => `${f.rule}: ${f.fix ?? f.title}`), 'rule');
  },

  fromOutline(text) {
    const doc = ed().doc;
    const empty = !Object.keys(doc.nodes).length;
    const offsetY = empty ? 0 : Math.max(0, ...Object.values(doc.nodes).map((n) => n.y + n.h)) + 80;
    const { graph, ops } = outlineOps(text, { offsetY });
    if (!ops.length) { set({ error: 'Nothing readable in that text.' }); return; }
    get().proposeOps(
      graph.title ? `Outline → “${graph.title}”` : 'Outline → diagram',
      ops,
      [`Parsed as ${graph.mode}.`, ...graph.notes],
      'deterministic',
    );
  },

  runLabels(action) {
    const doc = ed().doc;
    const ops = labelOps(doc, ed().sel.nodes, action);
    if (!ops.length) { set({ error: 'Those labels already follow that rule.' }); return; }
    get().proposeOps(`Labels: ${action}`, ops, [`${ops.length} label(s) rewritten.`], 'rule');
  },

  connectSelected() {
    const sel = ed().sel.nodes;
    if (sel.length === 2) {
      get().proposeOps('Connect the two selected shapes',
        [{ op: 'connect', args: { from: sel[0], to: sel[1] } }], [], 'rule');
      return;
    }
    if (sel.length !== 1) { set({ error: 'Select one shape (to rank partners) or two (to connect them).' }); return; }
    const cands = smartConnect(ed().doc, sel[0], { vectors: maybeVectors(), limit: 3 });
    if (!cands.length) { set({ error: 'No sensible connection found for that shape.' }); return; }
    const best = cands[0];
    get().proposeOps(
      `Connect “${ed().doc.nodes[best.from]?.text ?? best.from}” → “${ed().doc.nodes[best.to]?.text ?? best.to}”`,
      best.ops,
      [best.reasons.join(', ') || 'nearest related shape', ...cands.slice(1).map((c) => `Runner-up: ${ed().doc.nodes[c.to]?.text ?? c.to} (${c.score})`)],
      'rule',
    );
  },

  groupRelated() {
    const groups = semanticGroups(ed().doc, { vectors: maybeVectors() });
    if (!groups.length) { set({ error: 'No cluster of related shapes stood out.' }); return; }
    get().proposeOps(
      `Group ${groups[0].ids.length} related shapes as “${groups[0].title}”`,
      groups[0].ops,
      [`Cohesion ${groups[0].cohesion}${maybeVectors() ? ' (embeddings)' : ' (lexical — load the embedder for better clusters)'}`],
      'rule',
    );
  },

  mergeDuplicates() {
    const doc = ed().doc;
    const pairs = duplicatePairs(doc, { vectors: maybeVectors() });
    if (!pairs.length) { set({ error: 'No duplicate labels found.' }); return; }
    const p = pairs[0];
    const ops = mergeDuplicateOps(doc, p.a, p.b);
    get().proposeOps(
      `Merge duplicate “${doc.nodes[p.b]?.text ?? p.b}” into “${doc.nodes[p.a]?.text ?? p.a}”`,
      ops,
      [`Similarity ${p.score} (${p.via}). Connectors are re-pointed before the duplicate is deleted.`],
      'rule',
    );
  },

  runSearch(q) {
    set({ search: q, hits: q.trim() ? findByMeaning(ed().doc, q, { vectors: maybeVectors(), limit: 12 }) : [] });
  },

  async findIcon(query) {
    const q = (query ?? get().input).trim() || selectionLabel();
    set({ busy: true });
    try {
      const outcome = await findIcons(q);
      set((st) => ({
        iconHits: outcome.hits,
        log: [...st.log,
          { role: 'you' as const, text: `Find an icon for “${q}”` },
          { role: 'copilot' as const, text: describeOutcome(outcome) }],
      }));
      ui().notify(outcome.hits.length
        ? `${outcome.hits.length} icon(s) for “${q}” — ${outcome.source === 'bundled' ? 'bundled only' : 'bundled + Iconify'}`
        : `No icon for “${q}” — ${outcome.note}`);
      return outcome;
    } finally {
      set({ busy: false });
    }
  },
}));

/** True when the copilot is running purely on rules (no model resident). */
export const copilotCapabilities = (): { llm: boolean; embeddings: boolean; provider: string; webllm: boolean } => ({
  llm: providerReady() || isLLMReady(),
  embeddings: embedderReady(),
  provider: providerSummary(),
  webllm: isLLMReady(),
});

/** Apply a plan outside the store (used by the canvas quick actions). */
export function applyOpsNow(label: string, ops: Op[]): void {
  if (!ops.length) return;
  ed().mutate(label, (d) => { growPageForApply(d, applyPlanTo(d, ops, { layout: layoutFor })); });
  useCopilot.setState({ lastApplied: label });
  ui().notify(`${label} — applied (⌘Z to undo)`);
}

/** The rule-based plan for an instruction, without touching the model. */
export const previewDeterministic = (instruction: string): Op[] =>
  deterministicPlan(ed().doc, instruction, ed().sel.nodes, maybeVectors())?.ops ?? [];

/**
 * Export the live document and download it — the copilot/WebMCP equivalent
 * of the toolbar's Export dialog. Reuses `exportAs` exactly (same formats,
 * same `download()`), so there is a second code path only for *reaching* it,
 * never for what it does.
 */
export async function exportDiagram(format: ExportFormat, opts: ExportOptions = {}): Promise<ExportResult> {
  const res = await exportAs(ed().doc, format, opts);
  if (opts.save !== false) ui().notify(`Exported ${res.filename || format}`);
  return res;
}

/**
 * Mermaid source → one page per section plus an overview, the same split
 * `mermaidToFile({views:'overview-detail'})` already computes for the MCP
 * server's `import_mermaid_views` — this only wires that existing result onto
 * `addPages`, the same store action "File → Import" uses for a multi-page
 * file. A chart with no sections to split (too small, or not a flowchart)
 * still imports — as the one page `mermaidToFile` falls back to.
 */
export function importMermaidViews(text: string): { ok: true; pages: number; notes: string[] } | { ok: false; error: string } {
  const res = mermaidToFile(text, { views: 'overview-detail' });
  if (!res.ok) return { ok: false, error: res.error };
  ed().addPages(res.file.pages);
  const notes = [
    `${res.file.pages.length} page(s): ${res.file.pages.map((p) => p.name).join(', ')}.`,
    ...res.why,
  ];
  useCopilot.setState((s) => ({
    log: [...s.log,
      { role: 'you' as const, text: 'Import Mermaid as overview + details' },
      { role: 'copilot' as const, text: notes.join(' ') }],
  }));
  ui().notify(`Imported Mermaid — ${res.file.pages.length} page(s)`);
  return { ok: true, pages: res.file.pages.length, notes };
}
