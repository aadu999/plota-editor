/**
 * "Make it colourful" — one click, and a designer does not wince.
 *
 * The failure mode this is written against is the rainbow: every shape a
 * different hue, nothing dominant, nothing quiet, and the reader's eye with
 * nowhere to land. What a person with taste actually does to a flat grey
 * diagram is much more restrained, and it is a recipe, not an inspiration:
 *
 *   1. **One dominant hue**, the theme's own, carries the structure. Most
 *      shapes are a pale tint of it or plain paper.
 *   2. **Accents are spent, not sprinkled.** Two accent hues at most, used on
 *      the shapes that classify the diagram (decisions, data), never on the
 *      majority.
 *   3. **Hero shapes get the strong treatment** — the entry and the exit, and
 *      only those. They get the gradients too: a gradient on every box is
 *      wallpaper, a gradient on the two shapes the eye should find first is
 *      emphasis.
 *   4. **Containers sit below their contents**, always paler, never competing.
 *   5. **Green, amber and red are reserved.** They appear only on shapes that
 *      genuinely mean success, warning or failure. Spending red on "the third
 *      box" costs the diagram the ability to say "this one is broken".
 *   6. **Borders and shadows are derived from the fill**, never chosen — see
 *      `furnitureFor`.
 *
 * The result is deliberately less colourful than "make it colourful" sounds.
 * That is the point.
 */
import type { Doc, DNode, NodeStyle } from '../engine/types';
import { roleOf, type Role } from './roles';
import { themeColours, tintOf, shadeOf, swatchOf } from './ramps';
import { furnitureFor } from './guardrails';
import { gradientNodeStyle } from './gradientPresets';
import { containerStyles, isContainer, type StylePatch } from './assign';
import { clearGradient } from './gradient';
import { mix, deltaE } from './space';

export interface ColourfulOptions {
  /** gradients on the hero shapes (default true) */
  gradients?: boolean;
  /** how much colour to spend: 'calm' tints only, 'balanced' default, 'bold' more strong fills */
  intensity?: 'calm' | 'balanced' | 'bold';
  /** restyle connectors to match (default true) */
  edges?: boolean;
}

export interface ColourfulPlan {
  patches: StylePatch[];
  edgeStroke?: string;
  /** the palette actually spent, for the preview strip */
  palette: Array<{ label: string; fill: string; ink: string }>;
  notes: string[];
}

/** Shapes whose fill is not ours to touch. */
const LEAVE_ALONE = new Set([
  'text', 'image', 'icon', 'lifeline', 'figArrow', 'figChevron', 'figBanner', 'figMsg',
]);

/** Roles that get the strong treatment. Everything else stays quiet. */
const HERO: Role[] = ['start', 'end'];

/**
 * Which roles are allowed a strong fill at each intensity.
 *
 * "Bold" does not mean *more hues* — it means the same palette, spent harder.
 * A bold diagram promotes the classifying shapes to full strength; it never
 * introduces a colour the calm version did not have.
 */
const STRONG_AT: Record<NonNullable<ColourfulOptions['intensity']>, Role[]> = {
  calm: ['start'],
  balanced: ['start', 'end', 'error'],
  bold: ['start', 'end', 'error', 'actor', 'decision'],
};

export function planColourful(doc: Doc, opts: ColourfulOptions = {}): ColourfulPlan {
  const tc = themeColours(doc.theme);
  const intensity = opts.intensity ?? 'balanced';
  const useGradients = opts.gradients !== false;
  const strong = new Set<Role>(STRONG_AT[intensity]);
  const patches: StylePatch[] = [];
  const spent = new Map<string, { label: string; fill: string; ink: string }>();
  const notes: string[] = [];

  const nodes = (doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {}))
    .map((id) => doc.nodes?.[id]).filter((n): n is DNode => !!n);

  const roleFill = (role: Role): { fill: string; label: string } => {
    switch (role) {
      case 'start': return { fill: shadeOf(tc.primary, 0.45, tc), label: 'Entry' };
      case 'end': return { fill: shadeOf(tc.neutral, 0.6, tc), label: 'Exit' };
      case 'error': return { fill: shadeOf(tc.danger, 0.45, tc), label: 'Failure' };
      case 'warning': return { fill: tintOf(tc.warning, 0.9, tc), label: 'Warning' };
      case 'success': return { fill: tintOf(tc.success, 0.9, tc), label: 'Success' };
      case 'decision': return { fill: tintOf(tc.accent2, 0.85, tc), label: 'Decision' };
      case 'data': return { fill: tintOf(tc.info, 0.8, tc), label: 'Data' };
      case 'actor': return { fill: shadeOf(tc.accent2, 0.5, tc), label: 'Actor' };
      case 'external': return { fill: tintOf(tc.bright, 0.5, tc), label: 'External' };
      case 'note': return { fill: tintOf(tc.neutral, 0.3, tc), label: 'Note' };
      default: return { fill: tintOf(tc.primary, 0.12, tc), label: 'Process' };
    }
  };

  for (const n of nodes) {
    if (LEAVE_ALONE.has(n.kind) || isContainer(n)) continue;
    const role = roleOf(n);
    const { fill, label } = roleFill(role);
    const prev = clearGradient(n.style ?? {});
    const hero = useGradients && HERO.includes(role) && strong.has(role);

    let style: NodeStyle;
    if (hero) {
      style = { ...prev, ...gradientNodeStyle(fill, tc, role === 'start' ? 'depth' : 'sheen'), shadow: true };
    } else {
      const sw = swatchOf(fill, tc);
      const { stroke } = furnitureFor(fill, tc.paper);
      style = {
        ...prev,
        fill: sw.fill, stroke, color: sw.ink, bodyColor: sw.ink,
        fillGradient: undefined, fillFlat: undefined,
      };
    }
    patches.push({ id: n.id, style });
    if (!spent.has(label)) spent.set(label, { label, fill, ink: swatchOf(fill, tc).ink });
  }

  for (const [id, style] of containerStyles(doc, tc)) {
    const prev = clearGradient(doc.nodes?.[id]?.style ?? {});
    patches.push({ id, style: { ...prev, ...style } });
    if (!spent.has('Container')) {
      spent.set('Container', { label: 'Container', fill: style.fill ?? tc.paper, ink: style.color ?? tc.ink });
    }
  }

  // Connectors follow the dominant hue, muted. A diagram whose boxes are
  // coloured and whose lines are still default grey looks half-finished; lines
  // at full strength look like a wiring harness.
  const edgeStroke = opts.edges === false ? undefined : mix(tc.neutral, tc.primary, 0.45);

  const reserved = ['Failure', 'Warning', 'Success'].filter((l) => spent.has(l));
  notes.push(reserved.length
    ? `Reserved colours used only where the diagram says so: ${reserved.join(', ').toLowerCase()}.`
    : 'No success/warning/failure wording found, so green, amber and red were left unspent.');
  if (useGradients) notes.push('Gradients applied to entry and exit shapes only.');

  return { patches, edgeStroke, palette: [...spent.values()], notes };
}

/**
 * How many distinct hues a plan actually spends.
 *
 * The taste guardrail, and the one that is easy to regress: a change to the
 * role table that quietly adds a sixth hue turns a considered palette into a
 * rainbow, and nothing else in the test suite would notice.
 */
export function hueCount(plan: ColourfulPlan): number {
  const fills = plan.palette.map((p) => p.fill);
  const groups: string[] = [];
  for (const f of fills) if (!groups.some((g) => deltaE(g, f) < 14)) groups.push(f);
  return groups.length;
}
