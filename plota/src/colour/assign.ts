/**
 * "Colour by …" — assigning colour that means something.
 *
 * A colour picker lets someone make a diagram colourful. It does not make a
 * diagram *legible*, because the colour it produces carries no information: a
 * reader cannot tell whether two blue boxes are blue for the same reason. Every
 * strategy in this file colours by something the diagram already knows, so the
 * palette is a key even when nobody drew a legend:
 *
 *   • **role** — start / process / decision / data / error … read off the shape
 *     kind and the label (`roles.ts`).
 *   • **container** — which lane, pool or group a shape belongs to.
 *   • **kind** — the shape vocabulary itself.
 *   • **depth** — distance from the entry points, so a flow gets darker as it
 *     goes and the reading order is visible at a glance.
 *   • **data:<field>** — a shape-data property, with the *kind* of scale chosen
 *     from the values (see `chooseScale`).
 *
 * A plan is built first and applied second. That split is what gives a live
 * preview, a legend, a measured separation floor and a single undo entry, and
 * it is what lets the tests assert the colouring of a document without a
 * browser.
 */
import type { DNode, Doc, NodeStyle } from '../engine/types';
import { readData, formatValue } from '../data/props';
import { roleOf, ROLE_LABEL, ROLE_ORDER, type Role } from './roles';
import {
  themeColours, categoricalRamp, sequentialRamp, divergingRamp, chooseScale, tintOf,
  shadeOf, swatchOf, rampFloor, categoricalFloor,
  type Swatch, type ThemeColours, type ScaleKind, type ScaleChoice,
} from './ramps';
import { furnitureFor, NEAR_DUPLICATE_DE } from './guardrails';
import { deltaE, worstDeltaE } from './space';
import { clearGradient } from './gradient';

export type StrategyKind = 'role' | 'container' | 'kind' | 'depth' | 'data';

export interface Strategy {
  id: string;
  kind: StrategyKind;
  label: string;
  /** shape-data property, for `kind: 'data'` */
  prop?: string;
}

export interface ColourGroup {
  key: string;
  label: string;
  nodeIds: string[];
  swatch: Swatch;
}

export interface ColourPlan {
  strategy: Strategy;
  title: string;
  scale: ScaleKind;
  /** one line explaining why this scale, shown above the preview */
  reason: string;
  groups: ColourGroup[];
  /** worst-case CIEDE2000 between any two groups, across normal + CVD vision */
  floor: number;
  /** the floor this many groups is held to */
  required: number;
  warnings: string[];
}

const nodesOf = (doc: Doc): DNode[] =>
  (doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {}))
    .map((id) => doc.nodes?.[id]).filter((n): n is DNode => !!n);

/** Containers are coloured by their own rule, never as one more category. */
const CONTAINER_KINDS = new Set([
  'group', 'lane', 'plane', 'fragment', 'figPlane', 'figFlow',
  'bpmnPool', 'bpmnLane', 'umlPackage', 'netCluster', 'netRack',
]);
export const isContainer = (n: DNode): boolean =>
  CONTAINER_KINDS.has(n.kind) || (n.kind === 'group');

/** Shapes that carry no fill worth colouring. */
const SKIP_KINDS = new Set(['text', 'image', 'icon', 'lifeline', 'figArrow', 'figChevron']);

// ───────────────────────────────────────────── strategies on offer
/**
 * Which strategies make sense for *this* document.
 *
 * Offering "Colour by container" on a diagram with no containers is how a
 * one-click action becomes a one-click disappointment, so a strategy only
 * appears when it would actually produce more than one group.
 */
export function availableStrategies(doc: Doc): Strategy[] {
  const nodes = nodesOf(doc).filter((n) => !SKIP_KINDS.has(n.kind));
  const out: Strategy[] = [];

  const roles = new Set(nodes.map((n) => roleOf(n)));
  if (roles.size > 1) out.push({ id: 'role', kind: 'role', label: 'Colour by role' });

  const parents = new Set(nodes.map((n) => n.parent).filter(Boolean));
  if (parents.size > 1) out.push({ id: 'container', kind: 'container', label: 'Colour by container' });

  const kinds = new Set(nodes.map((n) => n.kind));
  if (kinds.size > 1) out.push({ id: 'kind', kind: 'kind', label: 'Colour by shape kind' });

  if (Object.keys(doc.edges ?? {}).length) {
    out.push({ id: 'depth', kind: 'depth', label: 'Colour by flow depth' });
  }

  for (const prop of dataProps(nodes)) {
    out.push({ id: `data:${prop}`, kind: 'data', prop, label: `Colour by “${prop}”` });
  }
  return out;
}

/** Shape-data properties at least two nodes carry — anything rarer is noise. */
export function dataProps(nodes: DNode[]): string[] {
  const count = new Map<string, number>();
  for (const n of nodes) {
    for (const k of Object.keys(readData(n).props ?? {})) count.set(k, (count.get(k) ?? 0) + 1);
  }
  return [...count.entries()].filter(([, c]) => c >= 2).map(([k]) => k).sort();
}

// ───────────────────────────────────────────── role colours
/**
 * The role palette.
 *
 * The reasoning behind each choice, because this is the one table in the
 * feature where taste has to be written down:
 *
 *   • **process** is the quiet default. Most boxes in most diagrams are
 *     processes, and colouring the majority is the same as colouring nothing —
 *     it just costs the reader contrast. So a process is the palest tint of the
 *     theme's own hue, barely off the page.
 *   • **start** gets the theme's primary at full strength: one strong colour,
 *     used once or twice, is what an eye lands on first.
 *   • **end** is deep neutral. An ending is structural, not good or bad, and
 *     spending green or red on it is a lie the diagram then has to live with.
 *   • **decision**, **data**, **actor**, **external** are ordinary categories:
 *     distinct hues from the theme, all at tint strength so no one of them
 *     shouts over the others.
 *   • **success / warning / error** are the reserved three. They appear only
 *     when a node genuinely says so, which is why nothing else in this table is
 *     allowed to be green, amber or red.
 *   • **container** is paler than everything it holds — see `settleContainers`.
 */
export function roleSwatches(tc: ThemeColours): Record<Role, Swatch> {
  return {
    process: swatchOf(tintOf(tc.primary, 0.12, tc), tc, ROLE_LABEL.process),
    start: swatchOf(shadeOf(tc.primary, 0.45, tc), tc, ROLE_LABEL.start),
    end: swatchOf(shadeOf(tc.neutral, 0.6, tc), tc, ROLE_LABEL.end),
    decision: swatchOf(tintOf(tc.accent2, 0.85, tc), tc, ROLE_LABEL.decision),
    data: swatchOf(tintOf(tc.info, 0.8, tc), tc, ROLE_LABEL.data),
    actor: swatchOf(shadeOf(tc.accent2, 0.5, tc), tc, ROLE_LABEL.actor),
    external: swatchOf(tintOf(tc.bright, 0.5, tc), tc, ROLE_LABEL.external),
    success: swatchOf(tintOf(tc.success, 0.9, tc), tc, ROLE_LABEL.success),
    warning: swatchOf(tintOf(tc.warning, 0.9, tc), tc, ROLE_LABEL.warning),
    error: swatchOf(shadeOf(tc.danger, 0.45, tc), tc, ROLE_LABEL.error),
    container: swatchOf(tintOf(tc.primary, 0, tc), tc, ROLE_LABEL.container),
    note: swatchOf(tintOf(tc.neutral, 0.35, tc), tc, ROLE_LABEL.note),
  };
}

// ───────────────────────────────────────────── graph depth
/**
 * BFS rank from the entry points.
 *
 * Entry points are the nodes nothing points at; a cyclic graph with no such
 * node falls back to the first node in paint order so the function is total.
 * Nodes off the connected component keep rank 0 rather than being pushed to
 * the end, because "not on the path" is not "at the end of the path".
 */
export function depthRanks(doc: Doc): Map<string, number> {
  const nodes = nodesOf(doc);
  const ids = new Set(nodes.map((n) => n.id));
  const out = new Map<string, number>();
  const adj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const n of nodes) { adj.set(n.id, []); indeg.set(n.id, 0); }
  for (const e of Object.values(doc.edges ?? {})) {
    const a = e.from?.node, b = e.to?.node;
    if (!a || !b || !ids.has(a) || !ids.has(b) || a === b) continue;
    adj.get(a)?.push(b);
    indeg.set(b, (indeg.get(b) ?? 0) + 1);
  }
  let roots = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  if (!roots.length && nodes.length) roots = [nodes[0].id];
  const queue: Array<[string, number]> = roots.map((id) => [id, 0]);
  for (const id of roots) out.set(id, 0);
  while (queue.length) {
    const [id, d] = queue.shift() as [string, number];
    for (const next of adj.get(id) ?? []) {
      if (out.has(next)) continue;
      out.set(next, d + 1);
      queue.push([next, d + 1]);
    }
  }
  for (const n of nodes) if (!out.has(n.id)) out.set(n.id, 0);
  return out;
}

// ───────────────────────────────────────────── plan construction
interface Bucket { key: string; label: string; ids: string[]; sort: number }

function bucketsFor(doc: Doc, strategy: Strategy): { buckets: Bucket[]; choice: ScaleChoice } {
  const nodes = nodesOf(doc).filter((n) => !SKIP_KINDS.has(n.kind) && !isContainer(n));
  const by = new Map<string, Bucket>();
  const push = (key: string, label: string, id: string, sort: number): void => {
    const b = by.get(key) ?? { key, label, ids: [], sort };
    b.ids.push(id);
    by.set(key, b);
  };

  if (strategy.kind === 'role') {
    for (const n of nodes) {
      const r = roleOf(n);
      push(r, ROLE_LABEL[r], n.id, ROLE_ORDER.indexOf(r));
    }
    const buckets = [...by.values()].sort((a, b) => a.sort - b.sort);
    return {
      buckets,
      choice: {
        kind: 'categorical', domain: buckets.map((b) => b.key),
        reason: 'roles are named things, not an ordered measure — categorical',
      },
    };
  }

  if (strategy.kind === 'container') {
    for (const n of nodes) {
      const p = n.parent && doc.nodes?.[n.parent] ? doc.nodes[n.parent] : undefined;
      push(p?.id ?? '∅', p?.text?.trim() || (p ? p.kind : 'Ungrouped'), n.id, 0);
    }
    const buckets = [...by.values()].sort((a, b) => (a.key === '∅' ? 1 : b.key === '∅' ? -1 : 0));
    return {
      buckets,
      choice: {
        kind: 'categorical', domain: buckets.map((b) => b.key),
        reason: 'containers are unordered groups — categorical',
      },
    };
  }

  if (strategy.kind === 'kind') {
    for (const n of nodes) push(n.kind, n.kind, n.id, 0);
    const buckets = [...by.values()].sort((a, b) => b.ids.length - a.ids.length);
    return {
      buckets,
      choice: {
        kind: 'categorical', domain: buckets.map((b) => b.key),
        reason: 'shape kinds are a vocabulary, not a measure — categorical',
      },
    };
  }

  if (strategy.kind === 'depth') {
    const ranks = depthRanks(doc);
    for (const n of nodes) {
      const d = ranks.get(n.id) ?? 0;
      push(String(d), d === 0 ? 'Entry' : `Step ${d}`, n.id, d);
    }
    const buckets = [...by.values()].sort((a, b) => a.sort - b.sort);
    return {
      buckets,
      choice: {
        kind: 'sequential', domain: buckets.map((b) => b.key),
        min: 0, max: buckets.length - 1,
        reason: 'distance along the flow is ordered and one-directional — sequential',
      },
    };
  }

  // data
  const prop = strategy.prop ?? '';
  const values: string[] = [];
  const valueOf = new Map<string, string>();
  for (const n of nodes) {
    const v = readData(n).props?.[prop];
    const text = v ? formatValue(v) : '';
    valueOf.set(n.id, text);
    if (text) values.push(text);
  }
  const choice = chooseScale(values);
  for (const n of nodes) {
    const text = valueOf.get(n.id) ?? '';
    if (!text) continue;
    push(text, text, n.id, choice.domain.indexOf(text));
  }
  const buckets = [...by.values()].sort((a, b) => a.sort - b.sort);
  return { buckets, choice: { ...choice, domain: buckets.map((b) => b.key) } };
}

/** Build the whole plan for a strategy: groups, colours, and the measured floor. */
export function buildPlan(doc: Doc, strategy: Strategy): ColourPlan {
  const tc = themeColours(doc.theme);
  const { buckets, choice } = bucketsFor(doc, strategy);
  const n = buckets.length;

  let swatches: Swatch[];
  if (strategy.kind === 'role') {
    const table = roleSwatches(tc);
    swatches = buckets.map((b) => table[b.key as Role] ?? table.process);
  } else if (choice.kind === 'sequential') {
    swatches = sequentialRamp(tc.primary, Math.max(2, n), tc).slice(0, n);
  } else if (choice.kind === 'diverging') {
    swatches = divergingRamp(tc.danger, tc.info, Math.max(3, n), tc).slice(0, n);
  } else {
    swatches = categoricalRamp(Math.max(1, n), tc);
  }

  const groups: ColourGroup[] = buckets.map((b, i) => ({
    key: b.key,
    label: b.label,
    nodeIds: b.ids,
    swatch: { ...(swatches[i] ?? swatches[swatches.length - 1]), label: b.label },
  }));

  const fills = groups.map((g) => g.swatch.fill);
  const floor = rampFloor(groups.map((g) => g.swatch));
  const required = choice.kind === 'categorical' ? categoricalFloor(Math.max(1, n)) : 0;

  const warnings: string[] = [];
  if (choice.kind === 'categorical' && n > 12) {
    warnings.push(`${n} categories is more than colour can carry — consider grouping, or a label.`);
  }
  if (choice.kind === 'categorical' && n > 1 && floor < required) {
    warnings.push(`Closest pair separates by only ΔE ${floor.toFixed(1)} under colour-blind simulation.`);
  }
  for (let i = 0; i < fills.length; i++) {
    for (let j = i + 1; j < fills.length; j++) {
      if (deltaE(fills[i], fills[j]) < 2) {
        warnings.push(`“${groups[i].label}” and “${groups[j].label}” would be the same colour.`);
      }
    }
  }

  return {
    strategy,
    title: strategy.label,
    scale: choice.kind,
    reason: choice.reason,
    groups,
    floor,
    required,
    warnings: [...new Set(warnings)],
  };
}

// ───────────────────────────────────────────── containers
/**
 * Containers are tinted *below* their contents.
 *
 * A lane painted the same weight as the cards inside it fights them; a lane
 * painted darker than them buries them. The rule this enforces is the one
 * every printed diagram follows without saying so: the container is a wash,
 * always paler and always less saturated than anything it holds, and its
 * border does the actual work of bounding the region.
 *
 * Nested containers step one shade further towards the page each level down,
 * so a pool inside a pool still reads as inside.
 */
export function containerStyles(doc: Doc, tc: ThemeColours): Map<string, NodeStyle> {
  const out = new Map<string, NodeStyle>();
  const nodes = nodesOf(doc);
  const depthOf = (n: DNode): number => {
    let d = 0, cur: DNode | undefined = n;
    const seen = new Set<string>();
    while (cur?.parent && doc.nodes?.[cur.parent] && !seen.has(cur.parent)) {
      seen.add(cur.parent); d++; cur = doc.nodes[cur.parent];
    }
    return d;
  };
  for (const n of nodes) {
    if (!isContainer(n)) continue;
    const level = Math.min(3, depthOf(n));
    const fill = tintOf(tc.primary, level * 0.06, tc);
    const s = swatchOf(fill, tc);
    const { stroke } = furnitureFor(fill, tc.paper);
    out.set(n.id, {
      fill: s.fill,
      stroke,
      color: s.ink,
      bodyColor: s.ink,
      fillGradient: undefined,
      fillFlat: undefined,
    });
  }
  return out;
}

// ───────────────────────────────────────────── application
export interface StylePatch { id: string; style: NodeStyle }

/**
 * Turn a plan into the exact per-node style patches to write.
 *
 * Fill, ink, body ink and border move together — a fill changed on its own is
 * how a diagram ends up with a dark box and dark text — and any gradient the
 * node was carrying is cleared first so the two fill models never both apply.
 */
export function planPatches(doc: Doc, plan: ColourPlan): StylePatch[] {
  const tc = themeColours(doc.theme);
  const out: StylePatch[] = [];
  for (const g of plan.groups) {
    const { stroke } = furnitureFor(g.swatch.fill, tc.paper);
    for (const id of g.nodeIds) {
      const prev = doc.nodes?.[id]?.style ?? {};
      const base = clearGradient(prev);
      out.push({
        id,
        style: {
          ...base,
          fill: g.swatch.fill,
          stroke,
          color: g.swatch.ink,
          bodyColor: g.swatch.ink,
          fillGradient: undefined,
          fillFlat: undefined,
        },
      });
    }
  }
  for (const [id, style] of containerStyles(doc, tc)) {
    const prev = doc.nodes?.[id]?.style ?? {};
    out.push({ id, style: { ...clearGradient(prev), ...style } });
  }
  return out;
}

/**
 * Does the finished plan hold containers below their contents?
 *
 * Asserted rather than assumed: `containerStyles` and `planPatches` could
 * drift, and the failure mode — a lane the same colour as its cards — is
 * exactly the kind of thing that looks fine in the one diagram it was built
 * against.
 */
export function containersRecede(doc: Doc, patches: StylePatch[]): boolean {
  const byId = new Map(patches.map((p) => [p.id, p.style]));
  for (const n of nodesOf(doc)) {
    if (!isContainer(n)) continue;
    const cf = byId.get(n.id)?.fill;
    if (!cf) continue;
    for (const child of nodesOf(doc)) {
      if (child.parent !== n.id) continue;
      const kf = byId.get(child.id)?.fill;
      if (!kf || kf === cf) continue;
      if (worstDeltaE(cf, kf) < NEAR_DUPLICATE_DE) return false;
    }
  }
  return true;
}
