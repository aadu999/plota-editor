/**
 * Everything colour does to a document.
 *
 * All of it goes through the same two-phase shape: a *plan* is computed purely
 * (and is therefore testable and previewable), then written. Preview uses
 * `mutateQuiet`, which paints without touching history, and the commit seals
 * the whole run as one entry — so "Make it colourful" is one Ctrl+Z whatever it
 * touched, which is the only thing that makes a one-click recolour safe to try.
 */
import type { Doc, ID, NodeStyle, Theme } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { buildPlan, planPatches, type ColourPlan, type Strategy, type StylePatch } from './assign';
import { planColourful, type ColourfulOptions } from './colourful';
import { lintDocument, type Finding } from './lint';
import { gradientStyle, clearGradient } from './gradient';
import type { Gradient } from '../engine/types';
import { themeColours } from './ramps';
import { inkFor, furnitureFor } from './guardrails';
import { backdropFor, clampOpacity, isNoFill, NO_FILL, normaliseFill } from './transparency';

const ed = () => useEditor.getState();
const notify = (m: string): void => useUI.getState().notify(m);

// ───────────────────────────────────────────── preview session
/**
 * A preview in flight.
 *
 * The original styles are kept verbatim so a cancel restores exactly what was
 * there — including the *absence* of a style, which is why the map holds
 * `undefined` rather than an empty object for a node that had none.
 */
interface Session {
  label: string;
  before: Map<ID, NodeStyle | undefined>;
  beforeEdges: Map<ID, NodeStyle | undefined>;
}
let session: Session | null = null;

export const previewActive = (): boolean => session !== null;

function snapshot(doc: Doc, ids: ID[], label: string): Session {
  const before = new Map<ID, NodeStyle | undefined>();
  for (const id of ids) {
    const s = doc.nodes?.[id]?.style;
    before.set(id, s ? structuredClone(s) : undefined);
  }
  return { label, before, beforeEdges: new Map() };
}

function writePatches(patches: StylePatch[], edgeStroke?: string): void {
  ed().mutateQuiet((d) => {
    for (const p of patches) {
      const n = d.nodes?.[p.id];
      if (!n) continue;
      const next = { ...(n.style ?? {}), ...p.style };
      for (const k of Object.keys(next) as Array<keyof NodeStyle>) {
        if (next[k] === undefined) delete next[k];
      }
      n.style = next;
    }
    if (edgeStroke) {
      for (const e of Object.values(d.edges ?? {})) {
        e.style = { ...(e.style ?? {}), stroke: edgeStroke };
      }
    }
  });
}

/** Paint a plan without touching history. Replaces any preview already up. */
export function previewPlan(patches: StylePatch[], label: string, edgeStroke?: string): void {
  if (session) revertPreview();
  session = snapshot(ed().doc, patches.map((p) => p.id), label);
  if (edgeStroke) {
    for (const [id, e] of Object.entries(ed().doc.edges ?? {})) {
      session.beforeEdges.set(id, e.style ? structuredClone(e.style) as NodeStyle : undefined);
    }
  }
  writePatches(patches, edgeStroke);
}

/** Put everything back the way it was. */
function revertPreview(): void {
  if (!session) return;
  const s = session;
  ed().mutateQuiet((d) => {
    for (const [id, style] of s.before) {
      const n = d.nodes?.[id];
      if (!n) continue;
      if (style) n.style = structuredClone(style); else delete n.style;
    }
    for (const [id, style] of s.beforeEdges) {
      const e = d.edges?.[id];
      if (!e) continue;
      if (style) e.style = structuredClone(style) as typeof e.style; else delete e.style;
    }
  });
}

/**
 * Seal the preview as one undoable change.
 */
export function commitPreview(): void {
  if (!session) return;
  const label = session.label;
  session = null;
  ed().commit(label);
}

/**
 * Abandon the preview.
 *
 * The restore is written quietly and then sealed, because the editor's quiet
 * buffer has no "discard" — leaving it unsealed would fold this run's patches
 * into whatever the user did next. Sealing and immediately undoing leaves the
 * undo stack exactly as it was; the only trace is a redo entry whose effect is
 * nil, which is a smaller wart than a corrupted history.
 */
export function cancelPreview(): void {
  if (!session) return;
  const label = session.label;
  revertPreview();
  session = null;
  ed().commit(label);
  ed().undo();
}

// ───────────────────────────────────────────── the actions
/** Apply a "Colour by …" strategy in one shot, no preview. */
export function applyStrategy(strategy: Strategy): ColourPlan | null {
  const doc = ed().doc;
  const plan = buildPlan(doc, strategy);
  if (!plan.groups.length) { notify('Nothing to colour with that.'); return null; }
  const patches = planPatches(doc, plan);
  previewPlan(patches, plan.title);
  commitPreview();
  return plan;
}

/** Live-preview a strategy without committing. */
export function previewStrategy(strategy: Strategy): ColourPlan | null {
  const doc = ed().doc;
  const plan = buildPlan(doc, strategy);
  if (!plan.groups.length) return null;
  previewPlan(planPatches(doc, plan), plan.title);
  return plan;
}

/** "Make it colourful", previewed. */
export function previewColourful(opts: ColourfulOptions = {}): ReturnType<typeof planColourful> {
  const doc = ed().doc;
  const plan = planColourful(doc, opts);
  previewPlan(plan.patches, 'Make it colourful', plan.edgeStroke);
  return plan;
}

export function applyColourful(opts: ColourfulOptions = {}): void {
  const plan = previewColourful(opts);
  commitPreview();
  notify(`Coloured ${plan.patches.length} shape${plan.patches.length === 1 ? '' : 's'} · ${plan.palette.length} colours`);
}

// ───────────────────────────────────────────── gradients
/**
 * Put a gradient on the selected nodes, with the ink and border it implies.
 *
 * The ink is recomputed rather than kept: a node that was navy-on-white and is
 * now white-on-navy needs its label changed, and leaving that to the user is
 * how a gradient feature ships with unreadable text.
 */
export function applyGradientToSelection(g: Gradient, label = 'Gradient fill'): number {
  const { sel, doc } = ed();
  const ids = sel.nodes;
  if (!ids.length) { notify('Select a shape first'); return 0; }
  const tc = themeColours(doc.theme);
  const style = gradientStyle(g);
  const ink = inkFor(g, { ink: tc.ink, paper: tc.inkOnDark });
  const { stroke } = furnitureFor(style.fillFlat ?? tc.primary, tc.paper);
  ed().mutate(label, (d) => {
    for (const id of ids) {
      const n = d.nodes?.[id];
      if (!n) continue;
      n.style = { ...(n.style ?? {}), ...style, color: ink, bodyColor: ink, stroke };
    }
  });
  return ids.length;
}

/** Take the gradient off the selection, leaving its flat colour. */
export function removeGradientFromSelection(): number {
  const ids = ed().sel.nodes;
  let n = 0;
  ed().mutate('Remove gradient', (d) => {
    for (const id of ids) {
      const node = d.nodes?.[id];
      if (!node?.style?.fillGradient) continue;
      node.style = clearGradient(node.style);
      n++;
    }
  });
  return n;
}

// ───────────────────────────────────────────── flat fill
/**
 * Set a flat fill on the selection, deriving ink and border from it.
 *
 * `none` (and every other spelling of transparent) is a legal fill here and
 * is treated as one: the ink is then chosen against whatever is *behind* each
 * shape — its container, or the page — because that is what its label will
 * actually be sitting on. An authored alpha (`#RRGGBBAA`, `rgba(…)`) is split
 * off into `fillOpacity` at this door, so nothing downstream ever sees it.
 */
export function applyFillToSelection(fill: string, label = 'Fill'): number {
  const { sel, doc } = ed();
  const ids = sel.nodes;
  if (!ids.length) return 0;
  const spec = normaliseFill(fill) ?? { fill };
  const tc = themeColours(doc.theme);
  const transparent = isNoFill(spec.fill) || spec.fillOpacity !== undefined;
  // the border still wants a real colour to derive from, so a "no fill" shape
  // keeps an outline related to the ground rather than losing its edge
  const { stroke } = furnitureFor(isNoFill(spec.fill) ? tc.paper : spec.fill, tc.paper);
  ed().mutate(label, (d) => {
    for (const id of ids) {
      const n = d.nodes?.[id];
      if (!n) continue;
      const behind = transparent ? backdropFor(doc, doc.nodes[id] ?? n) : undefined;
      const ink = inkFor(spec.fill, {
        ink: tc.ink, paper: tc.inkOnDark, behind, alpha: spec.fillOpacity,
      });
      n.style = {
        ...clearGradient(n.style ?? {}),
        fill: spec.fill, color: ink, bodyColor: ink, stroke,
        fillOpacity: spec.fillOpacity,
      };
      if (spec.fillOpacity === undefined) delete n.style.fillOpacity;
    }
  });
  return ids.length;
}

/**
 * Set only the fill's transparency, leaving the colour alone.
 *
 * `0` collapses to `fill: 'none'` — the two are the same picture, and keeping
 * one spelling means every export, lint and contrast path has one case to
 * handle instead of two. Raising a "no fill" shape back above 0 restores the
 * theme's own fill rather than inventing one.
 */
export function applyFillOpacityToSelection(
  alpha: number, ids: string[] = ed().sel.nodes, label = 'Fill opacity',
): number {
  if (!ids.length) return 0;
  const a = clampOpacity(alpha);
  ed().mutate(label, (d) => {
    for (const id of ids) {
      const n = d.nodes?.[id];
      if (!n) continue;
      const style = { ...(n.style ?? {}) };
      if (a <= 0) { style.fill = NO_FILL; delete style.fillOpacity; }
      else {
        if (isNoFill(style.fill)) delete style.fill;
        if (a >= 1) delete style.fillOpacity; else style.fillOpacity = a;
      }
      n.style = style;
    }
  });
  return ids.length;
}

// ───────────────────────────────────────────── lint
export function runLint(doc = ed().doc): Finding[] {
  return lintDocument(doc);
}

/** Apply every fix a set of findings offers, as one undo entry. */
export function applyFixes(findings: Finding[]): number {
  const patches = findings.flatMap((f) => f.fix ?? []);
  if (!patches.length) return 0;
  ed().mutate('Fix colour issues', (d) => {
    for (const p of patches) {
      const n = d.nodes?.[p.id];
      if (!n) continue;
      const next = { ...(n.style ?? {}), ...p.style };
      for (const k of Object.keys(next) as Array<keyof NodeStyle>) {
        if (next[k] === undefined) delete next[k];
      }
      n.style = next;
    }
  });
  return patches.length;
}

// ───────────────────────────────────────────── swatch memory
const RECENT_KEY = 'dg.colour.recent';
const RECENT_MAX = 12;

/** Recently used colours, newest first. Per-browser, never in the document. */
export function recentColours(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((c) => typeof c === 'string').slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

export function rememberColour(c: string): void {
  try {
    const next = [c.toUpperCase(), ...recentColours().filter((x) => x !== c.toUpperCase())].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* private mode — swatch memory is a convenience, not a feature */ }
}

/** Swap the whole document theme for a generated one, as one undo entry. */
export function applyThemeObject(theme: Theme, label?: string): void {
  ed().mutate(label ?? `Theme · ${theme.name}`, (d) => {
    d.theme = structuredClone(theme);
  });
}
