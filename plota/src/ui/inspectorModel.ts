/**
 * The Inspector, as data.
 *
 * ### The defect this file exists to fix
 *
 * The panel was 29 `<Section>` headings spread over two files
 * (`ui/Inspector.tsx`, `style/StyleSections.tsx`), each one hand-written JSX
 * with no shared index. Three measured consequences of having no index:
 *
 *  1. **A whole feature went missing.** `colour/gradient.ts` is a complete,
 *     tested gradient implementation — `gradientStyle()` fills in `fill`,
 *     `fillGradient` and `fillFlat`, both renderers paint from it, and
 *     `tests/colourGradient.test.mjs` asserts canvas/export parity on it. Yet
 *     `grep -rn fillGradient src/ui src/style` returned **0 hits**: no control
 *     anywhere in the app could create one. The user's report — "i do not see
 *     options for gradient fill and others" — was exactly right.
 *  2. **Nine more `NodeStyle` properties had no control at all**: `shadow`,
 *     `opacity`, `bodySize`, `bodyInDecor`, `iconOnly`, `autoFitMin`,
 *     `autoFitMax`, plus `fillGradient`/`fillFlat`. `EdgeStyle.opacity` too.
 *  3. **Four properties had two controls each.** `fontSize`, `fontWeight`,
 *     `color` and `align` were editable both in Inspector's "Text" section and
 *     again in StyleSections' "Typography" section, with different defaults and
 *     different mixed-value handling. (`bus` was rendered twice in the edge
 *     inspector, in the same section, from two identical copies of the JSX.)
 *
 * None of that is visible by reading JSX. It becomes visible — and testable —
 * the moment the panel's structure is a value. `Inspector.tsx` is now a
 * renderer over this module, and `tests/inspectorModel.test.mjs` asserts the
 * property that stops (1)–(3) recurring: **every `NodeStyle` and `EdgeStyle`
 * property is owned by exactly one control.** Add a property to
 * `engine/types.ts` and forget the UI, and that test fails.
 *
 * Nothing here imports React, the store or the DOM, so it is importable from
 * `node --test` with no bundler.
 */
import type {
  BorderSide,
  BorderSideKey,
  EdgeStyle,
  Gradient,
  LineStyle,
  NodeBorders,
  NodeStyle,
  Rect,
  ShapeKind,
} from "../engine/types"
import { BORDER_SIDES } from "../engine/types"
import {
  flatten,
  gradientStyle,
  normaliseGradient,
  sampleGradient,
} from "../colour/gradient"
import { cleanBorders, rectOutline } from "../style/borderGeometry"
import { shapePath } from "../engine/shapes"

// ───────────────────────────────────────────────── selection state
/**
 * What the panel is looking at. A selection holding both nodes and edges is
 * not a fourth kind of thing — it is `node` groups followed by `edge` groups,
 * which is what `groupsForSelection` returns.
 */
export type InspectorScope = "doc" | "node" | "edge"

/**
 * Progressive disclosure, in one word per control.
 *
 * `common` is on screen the moment the group opens; `advanced` sits behind the
 * group's "More" disclosure. The split is by measured frequency of use, not by
 * which interface the property happens to live in: `fontSize` and `letterSpacing`
 * are both `NodeStyle` text properties, and only one of them is reached daily.
 */
export type ControlTier = "common" | "advanced"

/** Which object a control writes to. `none` = it writes something else (an action, a node field). */
export type ControlTarget =
  | "nodeStyle"
  | "edgeStyle"
  | "node"
  | "edge"
  | "doc"
  | "action"

export interface InspectorControl {
  /** stable id; also the key `Inspector.tsx` renders it under */
  id: string
  label: string
  group: string
  tier: ControlTier
  target: ControlTarget
  /**
   * The style/document properties this control owns. For `nodeStyle` and
   * `edgeStyle` targets this is the anti-drift claim: no other control may
   * list the same property, and every property must appear on some control.
   */
  props: string[]
  /** one line of help; the renderer puts it in `title=`. */
  hint?: string
}

export interface InspectorGroup {
  id: string
  label: string
  scope: InspectorScope
  /** rendered collapsed until opened — for groups a user visits rarely */
  collapsed?: boolean
  /** only rendered when the renderer says the condition holds (e.g. node has a picture) */
  conditional?: "hasImage" | "multi"
  /**
   * The group delegates to a component that already draws its own heading
   * (`ThemeSection`, `NamedStylesSection`, the format-painter row), so the
   * panel must not wrap it in a second one. The model still carries a label
   * because the label is the group's *intent*, which the tests check and which
   * a future renderer may want.
   */
  bare?: boolean
}

// ───────────────────────────────────────────────── groups
/**
 * Six groups for a node, four for an edge, five for the document — named for
 * what a user is trying to do, not for the interface the data lives in.
 *
 * The old panel grouped by data structure, which is why "font size" was under
 * *Text* and "letter spacing" under *Typography* two sections further down,
 * and why "label placement" was a top-level heading of its own. Those three
 * are one intent — *make this label read the way I want* — so they are one
 * group with a `More` disclosure, not three headings to scan past.
 */
export const INSPECTOR_GROUPS: InspectorGroup[] = [
  // ── nothing selected
  { id: "doc.document", label: "Document", scope: "doc" },
  { id: "doc.canvas", label: "Canvas", scope: "doc" },
  { id: "doc.defaults", label: "Defaults", scope: "doc" },
  { id: "doc.theme", label: "Theme & palette", scope: "doc", bare: true },
  { id: "doc.contents", label: "Contents", scope: "doc", collapsed: true },

  // ── node(s) selected
  { id: "node.shape", label: "Shape", scope: "node" },
  { id: "node.fill", label: "Fill & stroke", scope: "node" },
  { id: "node.text", label: "Text", scope: "node" },
  { id: "node.label", label: "Label & fit", scope: "node", collapsed: true },
  { id: "node.layout", label: "Position & size", scope: "node" },
  {
    id: "node.picture",
    label: "Picture",
    scope: "node",
    conditional: "hasImage",
  },
  { id: "node.reuse", label: "Reuse & painter", scope: "node", bare: true },

  // ── edge(s) selected
  { id: "edge.route", label: "Route", scope: "edge" },
  { id: "edge.line", label: "Line", scope: "edge" },
  { id: "edge.label", label: "Label", scope: "edge" },
  { id: "edge.reuse", label: "Reuse & painter", scope: "edge", bare: true },
]

// ───────────────────────────────────────────────── controls
const C = (
  id: string,
  label: string,
  group: string,
  tier: ControlTier,
  target: ControlTarget,
  props: string[] = [],
  hint?: string,
): InspectorControl => ({ id, label, group, tier, target, props, hint })

export const INSPECTOR_CONTROLS: InspectorControl[] = [
  // ───────── document
  C("doc.title", "Title", "doc.document", "common", "doc", ["title"]),
  C("doc.kicker", "Kicker", "doc.document", "common", "doc", ["kicker"]),
  C("doc.note", "Note", "doc.document", "common", "doc", ["note"]),
  C("doc.badge", "Badge", "doc.document", "advanced", "doc", ["badge"]),
  C("doc.banner", "Title banner", "doc.document", "advanced", "doc", [
    "banner",
  ]),
  C("doc.titleBar", "Title bar colour", "doc.document", "advanced", "doc", [
    "titleBar",
  ]),
  C("doc.export", "Export…", "doc.document", "advanced", "action"),

  C("doc.size", "Page size", "doc.canvas", "common", "doc", [
    "width",
    "height",
  ]),
  C("doc.canvasBg", "Background", "doc.canvas", "common", "doc", [
    "theme.canvasBg",
  ]),
  C("doc.pageFit", "Fit page to content", "doc.canvas", "common", "action"),
  C("doc.autoPage", "Auto-size page", "doc.canvas", "advanced", "doc", [
    "autoPage",
  ]),
  C("doc.edgesOnTop", "Connectors in front", "doc.canvas", "advanced", "doc", [
    "edgesOnTop",
  ]),
  C("doc.grid", "Grid", "doc.canvas", "advanced", "action"),
  C("doc.gridColor", "Grid colour", "doc.canvas", "advanced", "doc", [
    "theme.gridColor",
  ]),

  C("doc.autoFit", "Auto-fit text", "doc.defaults", "common", "doc", [
    "theme.node.autoFit",
  ]),

  C("doc.theme", "Palette", "doc.theme", "common", "action"),
  C("doc.counts", "Counts", "doc.contents", "common", "action"),

  // ───────── node · shape
  C(
    "node.morph",
    "Shape",
    "node.shape",
    "common",
    "node",
    ["kind"],
    "Morph the selection to another primitive",
  ),
  C(
    "node.styleKey",
    "Style key",
    "node.shape",
    "common",
    "node",
    ["styleKey"],
    "Named theme style this shape inherits",
  ),
  C("node.radius", "Corner radius", "node.shape", "common", "nodeStyle", [
    "radius",
  ]),
  C(
    "node.shadow",
    "Drop shadow",
    "node.shape",
    "advanced",
    "nodeStyle",
    ["shadow"],
    "Soft shadow under the shape; exports identically",
  ),
  C(
    "node.opacity",
    "Shape opacity",
    "node.shape",
    "advanced",
    "nodeStyle",
    ["opacity"],
    "Fades the whole shape — border, label and picture. Fill opacity, under Fill, fades only the interior.",
  ),
  C(
    "node.iconOnly",
    "Picture fills shape",
    "node.shape",
    "advanced",
    "nodeStyle",
    ["iconOnly"],
    "Draw the attached picture as the whole graphic instead of a small badge",
  ),

  // ───────── node · fill & stroke
  // One control, four properties. Flat colour, "no fill" and gradient are the
  // same decision — which is why the gradient could go missing when they were
  // modelled as separate widgets and one of them was never built.
  // the one-click paint strip, the same one the right-click menu and Alt+C show
  C("node.paintStrip", "Paint strip", "node.fill", "common", "action"),
  C(
    "node.fill",
    "Fill",
    "node.fill",
    "common",
    "nodeStyle",
    ["fill", "fillGradient", "fillFlat", "fillOpacity"],
    "Theme, none, a flat colour or a gradient — with its opacity",
  ),
  C("node.stroke", "Stroke", "node.fill", "common", "nodeStyle", ["stroke"]),
  C("node.strokeWidth", "Stroke width", "node.fill", "common", "nodeStyle", [
    "strokeWidth",
  ]),
  C("node.strokeStyle", "Line style", "node.fill", "advanced", "nodeStyle", [
    "strokeStyle",
  ]),
  // `common`, not `advanced`, and the reason is the bug report. `borders` had a
  // finished engine (`style/borderGeometry.ts`, both renderers, 12 parity
  // tests) and `grep -rn "\.borders" src/ui` returned 0 hits — the same
  // unreachability that hid the gradient. A feature the house style is named
  // for does not belong behind a disclosure. Measured cost: this takes the
  // `node` scope from 19 always-visible controls to 20, which is exactly the
  // cap `tests/inspectorModel.test.mjs` enforces — so the next control added
  // here has to justify itself against that budget, which is the point.
  C(
    "node.borders",
    "Side borders",
    "node.fill",
    "common",
    "nodeStyle",
    ["borders"],
    'A coloured accent on one edge — the house "accent left" look. Rectangular shapes only.',
  ),

  // ───────── node · text
  C("node.text", "Text", "node.text", "common", "node", ["text"]),
  C("node.body", "Body", "node.text", "common", "node", ["body"]),
  C("node.colour", "Colour", "node.text", "common", "nodeStyle", ["color"]),
  C("node.fontSize", "Size", "node.text", "common", "nodeStyle", ["fontSize"]),
  C("node.fontWeight", "Weight", "node.text", "common", "nodeStyle", [
    "fontWeight",
  ]),
  C("node.align", "Align", "node.text", "common", "nodeStyle", ["align"]),
  C("node.fontFamily", "Font", "node.text", "advanced", "nodeStyle", [
    "fontFamily",
  ]),
  C("node.valign", "Vertical align", "node.text", "advanced", "nodeStyle", [
    "valign",
  ]),
  C("node.bodyColor", "Body colour", "node.text", "advanced", "nodeStyle", [
    "bodyColor",
  ]),
  C("node.bodySize", "Body size", "node.text", "advanced", "nodeStyle", [
    "bodySize",
  ]),
  C(
    "node.bodyInDecor",
    "Body drawn by shape",
    "node.text",
    "advanced",
    "nodeStyle",
    ["bodyInDecor"],
    "Some primitives draw the body line themselves; the layout pass must then leave it alone",
  ),
  C("node.lineHeight", "Line height", "node.text", "advanced", "nodeStyle", [
    "lineHeight",
  ]),
  C("node.letterSpacing", "Tracking", "node.text", "advanced", "nodeStyle", [
    "letterSpacing",
  ]),
  C("node.textCase", "Case", "node.text", "advanced", "nodeStyle", [
    "textCase",
  ]),
  C("node.padding", "Padding", "node.text", "advanced", "nodeStyle", [
    "padding",
  ]),
  C("node.nodeBadge", "Badge", "node.text", "advanced", "node", ["badge"]),
  C("node.flag", "Flag", "node.text", "advanced", "node", ["flag"]),

  // ───────── node · label & fit
  // placement and side are one spatial choice — the 3x3 picker — so they are
  // one control. Splitting them was how "Side: Top" could sit next to
  // "Placement: Inside", a combination the renderer ignores.
  C("node.labelPlacement", "Placement", "node.label", "common", "nodeStyle", [
    "labelPlacement",
    "labelSide",
  ]),
  C("node.autoFit", "Auto-fit", "node.label", "common", "nodeStyle", [
    "autoFit",
  ]),
  C("node.labelOffset", "Offset", "node.label", "advanced", "nodeStyle", [
    "labelOffset",
  ]),
  C("node.autoFitMin", "Smallest size", "node.label", "advanced", "nodeStyle", [
    "autoFitMin",
  ]),
  C("node.autoFitMax", "Largest size", "node.label", "advanced", "nodeStyle", [
    "autoFitMax",
  ]),

  // ───────── node · position & size
  C("node.xy", "Position", "node.layout", "common", "node", ["x", "y"]),
  C("node.wh", "Size", "node.layout", "common", "node", ["w", "h"]),
  C("node.arrange", "Align & distribute", "node.layout", "advanced", "action"),
  C(
    "node.autoSize",
    "Auto size to content",
    "node.layout",
    "advanced",
    "action",
  ),
  C("node.zOrder", "Front / back", "node.layout", "advanced", "action"),
  C("node.locked", "Locked", "node.layout", "advanced", "node", ["locked"]),

  C("node.picture", "Picture tools", "node.picture", "common", "node", [
    "image",
  ]),

  C("node.painter", "Format painter", "node.reuse", "common", "action"),
  C("node.named", "Named styles", "node.reuse", "advanced", "action"),
  C("node.reset", "Reset to theme", "node.reuse", "advanced", "action"),

  // ───────── edge · route
  C("edge.routing", "Routing", "edge.route", "common", "edge", ["routing"]),
  C("edge.styleKey", "Style key", "edge.route", "advanced", "edge", [
    "styleKey",
  ]),
  C("edge.bus", "Bus", "edge.route", "advanced", "edge", ["bus"]),
  C("edge.waypoints", "Clear waypoints", "edge.route", "advanced", "edge", [
    "waypoints",
  ]),

  // ───────── edge · line
  C("edge.paintStrip", "Paint strip", "edge.line", "common", "action"),
  C("edge.stroke", "Stroke", "edge.line", "common", "edgeStyle", ["stroke"]),
  C("edge.strokeWidth", "Width", "edge.line", "common", "edgeStyle", [
    "strokeWidth",
  ]),
  C("edge.strokeStyle", "Dash", "edge.line", "common", "edgeStyle", [
    "strokeStyle",
  ]),
  C("edge.flow", "Flow", "edge.line", "common", "edgeStyle", ["flow"]),
  C("edge.flowStage", "Stage", "edge.line", "advanced", "edgeStyle", ["flowStage"], "0-based causal step index for sequential flow"),
  C("edge.start", "Start head", "edge.line", "common", "edgeStyle", ["start"]),
  C("edge.end", "End head", "edge.line", "common", "edgeStyle", ["end"]),
  C(
    "edge.opacity",
    "Opacity",
    "edge.line",
    "advanced",
    "edgeStyle",
    ["opacity"],
    "Fades the whole connector, line and label together",
  ),

  // ───────── edge · label
  C("edge.label", "Text", "edge.label", "common", "edge", ["label"]),
  C("edge.labelPos", "Position", "edge.label", "common", "edge", ["labelPos"]),
  C("edge.color", "Colour", "edge.label", "common", "edgeStyle", ["color"]),
  C("edge.fontSize", "Size", "edge.label", "common", "edgeStyle", ["fontSize"]),
  // chip colour and chip alpha are the connector's only fill, so they are one
  // control for the same reason node fill and fill opacity are one control
  C("edge.chip", "Chip", "edge.label", "advanced", "edgeStyle", [
    "labelFill",
    "labelFillOpacity",
  ]),

  C("edge.painter", "Format painter", "edge.reuse", "common", "action"),
  C("edge.named", "Named styles", "edge.reuse", "advanced", "action"),
]

// ───────────────────────────────────────────────── queries
export const groupsForScope = (scope: InspectorScope): InspectorGroup[] =>
  INSPECTOR_GROUPS.filter((g) => g.scope === scope)

/**
 * The groups a given selection puts on screen, in render order.
 *
 * A mixed selection is `node` groups then `edge` groups — the same rule the
 * old panel used, now stated once instead of being implied by the order of two
 * JSX fragments.
 */
export function groupsForSelection(sel: {
  nodes: number
  edges: number
}): InspectorGroup[] {
  if (!sel.nodes && !sel.edges) return groupsForScope("doc")
  return [
    ...(sel.nodes ? groupsForScope("node") : []),
    ...(sel.edges ? groupsForScope("edge") : []),
  ]
}

export const controlsInGroup = (
  groupId: string,
  tier?: ControlTier,
): InspectorControl[] =>
  INSPECTOR_CONTROLS.filter(
    (c) => c.group === groupId && (!tier || c.tier === tier),
  )

/** Does this group need a "More" disclosure at all? */
export const hasAdvanced = (groupId: string): boolean =>
  INSPECTOR_CONTROLS.some((c) => c.group === groupId && c.tier === "advanced")

/** The single control that owns a style property, or `undefined` if none does. */
export function ownerOf(
  target: "nodeStyle" | "edgeStyle",
  prop: string,
): InspectorControl | undefined {
  return INSPECTOR_CONTROLS.find(
    (c) => c.target === target && c.props.includes(prop),
  )
}

/** Header text for the panel, from the selection counts. */
export function panelTitle(sel: { nodes: number; edges: number }): string {
  if (sel.nodes && sel.edges) return "Selection"
  if (sel.nodes) return sel.nodes === 1 ? "Node" : "Nodes"
  if (sel.edges) return sel.edges === 1 ? "Edge" : "Edges"
  return "Document"
}

// ───────────────────────────────────────────────── fill, as one value
/**
 * A node's interior, as the single choice the user actually makes.
 *
 * The old panel offered a `ColorInput`, a separate "no fill" chip and a
 * separate opacity slider, and simply had no widget for the fourth case. Four
 * mutually-exclusive states modelled as three unrelated widgets is how one of
 * them stayed unimplemented for the life of the feature. One tagged union, one
 * control, one patch function.
 */
export type FillValue =
  | { kind: "theme" }
  | { kind: "none" }
  | { kind: "flat"; color: string; opacity: number }
  | { kind: "gradient"; gradient: Gradient; opacity: number }

export const FILL_KINDS: Array<{ value: FillValue["kind"]; label: string }> = [
  { value: "theme", label: "Theme" },
  { value: "none", label: "None" },
  { value: "flat", label: "Flat" },
  { value: "gradient", label: "Gradient" },
]

const isNone = (v: string | undefined): boolean =>
  typeof v === "string" &&
  (v.trim().toLowerCase() === "none" ||
    v.trim().toLowerCase() === "transparent")

/** Read a node's override style back into the choice the user made. */
export function readFill(style: NodeStyle | undefined): FillValue {
  const s = style ?? {}
  const opacity =
    typeof s.fillOpacity === "number"
      ? Math.min(1, Math.max(0, s.fillOpacity))
      : 1
  if (s.fillGradient)
    return {
      kind: "gradient",
      gradient: normaliseGradient(s.fillGradient),
      opacity,
    }
  if (isNone(s.fill)) return { kind: "none" }
  if (typeof s.fill === "string" && s.fill)
    return { kind: "flat", color: s.fill, opacity }
  return { kind: "theme" }
}

/**
 * The style patch a `FillValue` writes.
 *
 * Every branch names *every* one of the four properties, `undefined` where the
 * property must be dropped. Switching flat → gradient without clearing nothing,
 * or gradient → flat while leaving `fillGradient` behind, is the bug class this
 * shape makes unrepresentable: `fillGradient` surviving a switch back to flat
 * would keep `collectGradients()` emitting a `<defs>` entry for a gradient
 * nothing paints with, and `effectiveFill()` would keep answering the
 * gradient's flattened colour to every contrast check.
 */
export function fillPatch(v: FillValue): Partial<NodeStyle> {
  const blank = {
    fill: undefined,
    fillGradient: undefined,
    fillFlat: undefined,
    fillOpacity: undefined,
  }
  if (v.kind === "theme") return blank
  if (v.kind === "none") return { ...blank, fill: "none" }
  const alpha = v.opacity >= 1 ? undefined : Math.min(1, Math.max(0, v.opacity))
  if (v.kind === "flat") return { ...blank, fill: v.color, fillOpacity: alpha }
  return { ...blank, ...gradientStyle(v.gradient), fillOpacity: alpha }
}

/** The colour to show in a swatch for any fill — a gradient answers its flattened mean. */
export function fillSwatch(v: FillValue, themeFill = "#FFFFFF"): string {
  if (v.kind === "gradient") return flatten(v.gradient)
  if (v.kind === "flat") return v.color
  if (v.kind === "none") return "none"
  return themeFill
}

export const DEFAULT_GRADIENT_ANGLE = 90

/**
 * Switch fill kind without throwing the user's colour away.
 *
 * Flat → gradient keeps the colour as the first stop and derives a second, so
 * the shape visibly becomes a gradient of the colour it already was rather
 * than snapping to an unrelated default. Gradient → flat keeps the gradient's
 * *area-weighted* mean (`flatten`), which is the colour the shape read as.
 */
export function changeFillKind(
  v: FillValue,
  kind: FillValue["kind"],
  themeFill = "#FFFFFF",
): FillValue {
  if (kind === v.kind) return v
  const opacity = v.kind === "flat" || v.kind === "gradient" ? v.opacity : 1
  if (kind === "theme") return { kind: "theme" }
  if (kind === "none") return { kind: "none" }
  if (kind === "flat")
    return { kind: "flat", color: fillSwatch(v, themeFill), opacity }
  const base =
    v.kind === "gradient" ? flatten(v.gradient) : fillSwatch(v, themeFill)
  const seed = base === "none" ? themeFill : base
  return {
    kind: "gradient",
    opacity,
    gradient: normaliseGradient({
      type: "linear",
      angle: DEFAULT_GRADIENT_ANGLE,
      stops: [
        { offset: 0, color: seed },
        { offset: 1, color: shade(seed, -0.28) },
      ],
    }),
  }
}

/** Darken (t<0) or lighten (t>0) a hex by a fraction, in plain sRGB. */
export function shade(hex: string, t: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(t >= 0 ? c + (255 - c) * t : c * (1 + t)),
  )
  return (
    "#" +
    ch
      .map((c) => Math.min(255, Math.max(0, c)).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  )
}

/** A CSS `background` that previews a gradient in a swatch, matching what SVG paints. */
export function gradientPreviewCss(g: Gradient): string {
  const n = normaliseGradient(g)
  const stops = n.stops
    .map((s) => `${s.color} ${Math.round(s.offset * 100)}%`)
    .join(", ")
  // CSS `linear-gradient` measures its angle from "up, clockwise"; the SVG
  // convention here is 0° = left→right, 90° = top→bottom. 90 + angle converts.
  return n.type === "radial"
    ? `radial-gradient(circle at ${Math.round((n.cx ?? 0.5) * 100)}% ${Math.round((n.cy ?? 0.5) * 100)}%, ${stops})`
    : `linear-gradient(${((n.angle ?? DEFAULT_GRADIENT_ANGLE) + 90) % 360}deg, ${stops})`
}

/** Insert a stop at `offset`, coloured with what the gradient already paints there. */
export function addStop(g: Gradient, offset: number): Gradient {
  const n = normaliseGradient(g)
  const t = Math.min(1, Math.max(0, offset))
  return normaliseGradient({
    ...n,
    stops: [...n.stops, { offset: t, color: sampleGradient(n, t) }],
  })
}

/**
 * Drop a stop. A gradient with fewer than two stops is not a gradient — and
 * `normaliseGradient` would silently duplicate the survivor rather than error —
 * so the last two are not removable.
 */
export function removeStop(g: Gradient, index: number): Gradient {
  const n = normaliseGradient(g)
  if (n.stops.length <= 2) return n
  return normaliseGradient({
    ...n,
    stops: n.stops.filter((_, i) => i !== index),
  })
}

export function setStop(
  g: Gradient,
  index: number,
  patch: { offset?: number; color?: string },
): Gradient {
  const n = normaliseGradient(g)
  const stops = n.stops.map((s, i) => (i === index ? { ...s, ...patch } : s))
  return normaliseGradient({ ...n, stops })
}

// ───────────────────────────────────────────────── side borders, as one value
/**
 * Per-side accent borders, as the choice the user makes.
 *
 * ### Why this is here and not in the component
 *
 * `NodeStyle.borders` shipped with a complete engine — `style/borderGeometry.ts`
 * (pure, shared), both renderers painting from it, `tests/borderParity.test.mjs`
 * at 12 tests / 160 variants / 192 bars / 0 mismatches, and full round-tripping
 * through `io/serialize.ts` — and **no UI at all**:
 *
 *     grep -rn "\.borders" src/ui src/style/StyleSections.tsx   →  0 hits
 *
 * That is byte-for-byte the gradient failure this module was written to stop:
 * a finished, tested capability that no control could reach, reported by the
 * user as *"adding a side border to a shape and all is not present but in the
 * bundled figures it has been used"*. `borders` is now owned by `node.borders`
 * in `INSPECTOR_CONTROLS`, so the reachability test in
 * `tests/inspectorModel.test.mjs` fails the moment that control is removed.
 *
 * The value the UI edits *is* the persisted shape (`NodeBorders`), with `{}`
 * standing for "no accent". There is no second representation to keep in sync,
 * which is what `FillValue` needed only because four properties encode one
 * choice; here one property encodes one choice.
 */
export type BordersValue = NodeBorders

/** Nothing lit. A separate name because `{}` reads as "unset" at the call site. */
export const NO_BORDERS: BordersValue = {}

/**
 * Width a freshly-lit side starts at.
 *
 * Not `BORDER_DEFAULT_WIDTH` (1.6, the *fallback* when a side names no width):
 * an accent the user just switched on must be visibly an accent, and every
 * accent edge measured in the bundled figures is the 3 px house bar. Starting
 * at the outline's own weight would look like nothing happened.
 */
export const BORDER_NEW_WIDTH = 3

export const BORDER_LINE_STYLES: Array<{ value: LineStyle; label: string }> = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
  { value: "dotted", label: "Dotted" },
]

/**
 * The Plota house accent, exactly: 3 px `#0F4C81` down the left edge.
 *
 * `color` is named and `style` is not. `style` is omitted because solid is the
 * documented default in `engine/types.ts` and `borderSegments` already reads
 * `undefined` as solid — writing it would put a redundant key in every saved
 * document. `color` is named because the fallback is the node's `stroke`,
 * which is a pale hairline on every theme style measured, and the point of the
 * preset is the brand blue.
 */
export const ACCENT_LEFT: BordersValue = {
  left: { width: 3, color: "#0F4C81" },
}
export const ACCENT_LEFT_LABEL = "Accent left 3 px #0F4C81"

/** Read a node's override style back into the value the control edits. */
export function readBorders(style: NodeStyle | undefined): BordersValue {
  // `cleanBorders` is the same validator `io/serialize.ts` runs on load, so the
  // panel can never show a side the renderers would refuse to draw.
  return cleanBorders(style?.borders) ?? NO_BORDERS
}

/** The sides currently lit, always in `BORDER_SIDES` order so the UI is stable. */
export const litSides = (v: BordersValue): BorderSideKey[] =>
  BORDER_SIDES.filter((s) => v[s] !== undefined)

/**
 * The style patch a `BordersValue` writes.
 *
 * Only one property, but the same discipline as `fillPatch`: the empty branch
 * names `borders` explicitly as `undefined` rather than returning `{}`. A `{}`
 * patch is a no-op in `patchNodeStyle` (it iterates `Object.entries`), so
 * turning every side off would leave the old `borders` object on the node —
 * the shape would keep its accent while the panel showed none, and the object
 * would ride through save, undo and the format painter forever. That is the
 * stale-`fillGradient` bug in a different property.
 */
export function bordersPatch(v: BordersValue): Partial<NodeStyle> {
  const clean = cleanBorders(v)
  return { borders: clean }
}

/**
 * Change one side. `width: 0` removes it — the spec'd way to switch a side off
 * from the number field, so the user never has to find a second affordance.
 *
 * `style: 'solid'` clears the key rather than storing it, keeping the persisted
 * object canonical; `sameOnAllSides` compares these objects, and a stored
 * `'solid'` on one side and an absent one on another would read as "different"
 * when they paint identically.
 */
export function setBorderSide(
  v: BordersValue,
  side: BorderSideKey,
  patch: Partial<BorderSide>,
): BordersValue {
  const next: BordersValue = { ...v }
  if (patch.width !== undefined && !(patch.width > 0)) {
    delete next[side]
    return next
  }
  const merged: BorderSide = { ...(v[side] ?? {}), ...patch }
  if (merged.style === "solid") delete merged.style
  if (merged.color !== undefined && !merged.color.trim()) delete merged.color
  if (merged.width === undefined) merged.width = BORDER_NEW_WIDTH
  next[side] = merged
  return next
}

/**
 * Light or unlight one side, keeping whatever settings it had.
 *
 * A side that has been off is re-lit with the *other* lit sides' settings when
 * they agree, so clicking the second edge of a pair produces a matching pair
 * rather than a 3 px default next to the 6 px bar the user just dialled in.
 */
export function toggleBorderSide(
  v: BordersValue,
  side: BorderSideKey,
): BordersValue {
  if (v[side]) {
    const next = { ...v }
    delete next[side]
    return next
  }
  return {
    ...v,
    [side]: { ...(uniformSide(v) ?? { width: BORDER_NEW_WIDTH }) },
  }
}

/** The settings shared by every lit side, or undefined when they differ / none are lit. */
export function uniformSide(v: BordersValue): BorderSide | undefined {
  const lit = litSides(v)
  if (!lit.length) return undefined
  const first = v[lit[0]] as BorderSide
  for (const s of lit) if (!sameSide(v[s], first)) return undefined
  return first
}

const sameSide = (
  a: BorderSide | undefined,
  b: BorderSide | undefined,
): boolean =>
  (a?.width ?? null) === (b?.width ?? null) &&
  (a?.color ?? null) === (b?.color ?? null) &&
  (a?.style ?? "solid") === (b?.style ?? "solid")

/** All four sides lit and identical — what the "same on all sides" toggle shows. */
export const sameOnAllSides = (v: BordersValue): boolean =>
  litSides(v).length === BORDER_SIDES.length && uniformSide(v) !== undefined

/**
 * Make every lit side match `litSides()[0]` — the first in top→right→bottom→left
 * order, which is the top-most row the unlinked editor was showing, so the
 * settings the user was looking at are the ones that win. This is what
 * "same on all sides" does when the sides currently disagree.
 *
 * Not expressible as a `setBorderSide` per side: `setBorderSide` *merges*, so
 * copying a side that names no colour would leave each other side's own colour
 * in place and the sides would still differ. This replaces outright.
 */
export function unifySides(v: BordersValue): BordersValue {
  const lit = litSides(v)
  if (lit.length < 2) return v
  const base = v[lit[0]] as BorderSide
  const out: BordersValue = {}
  for (const s of lit) out[s] = { ...base }
  return out
}

/**
 * Light every side with one set of settings (the "all" button and the "same on
 * all sides" toggle), or clear every side ("none").
 */
export function setAllSides(v: BordersValue, on: boolean): BordersValue {
  if (!on) return { ...NO_BORDERS }
  const base: BorderSide =
    uniformSide(v) ??
    (litSides(v).length
      ? { ...(v[litSides(v)[0]] as BorderSide) }
      : { width: BORDER_NEW_WIDTH })
  const out: BordersValue = {}
  for (const s of BORDER_SIDES) out[s] = { ...base }
  return out
}

// ───────────────────────────────────────────── the degradation rule, in the UI
/**
 * The box the enabling rule is measured on when no real node rect is to hand.
 *
 * Any size answers the same for every shape in the catalogue — a diamond is
 * never four axis-aligned runs and a `process` always is — but the rule is a
 * *measurement*, so it needs a box to measure on, and a named constant is
 * better than a magic literal at three call sites.
 */
export const BORDER_PROBE_RECT: Rect = { x: 0, y: 0, w: 160, h: 80 }

/**
 * Can this shape carry side borders?
 *
 * `style/borderGeometry.ts` draws an accent **only** on an axis-aligned
 * (optionally rounded) rectangle, and decides that by parsing the outline the
 * renderer is about to paint — deliberately not from a list of shape kinds,
 * which would rot. The control asks the same question the same way, through
 * the same two functions, so the panel cannot claim a shape the renderer will
 * then refuse. Measured on the probe rect, this answers yes for
 * `figCallout, process, rect, cloudTile, figCard, group, card` and no for
 * `decision, ellipse, store, data, note, cloud`.
 *
 * The control must *disable itself and say why*: silently accepting a border
 * that never appears is the same "nothing happened" the bug report is about.
 */
export function bordersSupported(
  kind: ShapeKind | undefined,
  radius?: number,
  rect: Rect = BORDER_PROBE_RECT,
): boolean {
  if (!kind) return false // mixed selection of shape kinds
  let d: string
  try {
    d = shapePath(kind, rect, radius)
  } catch {
    return false // an unknown kind is not a rectangle
  }
  return rectOutline(d, rect) !== null
}

/** Why the control is off, for the `title=` and the inline note. Undefined when it is on. */
export function bordersDisabledReason(
  kind: ShapeKind | undefined,
  radius?: number,
): string | undefined {
  if (!kind) return "Select shapes of one kind to edit side borders."
  if (bordersSupported(kind, radius)) return undefined
  return "Side borders draw only on rectangular shapes — this outline has no straight top, right, bottom and left to sit on."
}

/** One line describing the value, for the collapsed control and the tooltip. */
export function bordersSummary(v: BordersValue): string {
  const lit = litSides(v)
  if (!lit.length) return "None"
  const u = uniformSide(v)
  const names =
    lit.length === 4
      ? "All sides"
      : lit.map((s) => s[0].toUpperCase() + s.slice(1)).join(", ")
  if (!u) return `${names} (mixed)`
  const bits = [`${u.width ?? BORDER_NEW_WIDTH} px`]
  if (u.color) bits.push(u.color)
  if (u.style && u.style !== "solid") bits.push(u.style)
  return `${names} · ${bits.join(" ")}`
}

// ───────────────────────────────────────────────── key lists (for the tests)
/**
 * The property names the reachability test walks.
 *
 * They are listed literally rather than derived, because TypeScript interfaces
 * do not survive to runtime and `node --test` strips the types. The test that
 * consumes these is only as good as this list, so when `engine/types.ts` gains
 * a property this list must gain it too — which is itself a one-line diff next
 * to the interface, and the test then forces the control to exist.
 */
export const NODE_STYLE_KEYS: readonly (keyof NodeStyle)[] = [
  "fill",
  "fillGradient",
  "fillFlat",
  "fillOpacity",
  "stroke",
  "strokeWidth",
  "strokeStyle",
  "borders",
  "radius",
  "shadow",
  "opacity",
  "color",
  "fontSize",
  "fontWeight",
  "fontFamily",
  "align",
  "valign",
  "padding",
  "labelPlacement",
  "labelSide",
  "labelOffset",
  "lineHeight",
  "letterSpacing",
  "textCase",
  "bodyInDecor",
  "autoFit",
  "autoFitMin",
  "autoFitMax",
  "bodyColor",
  "bodySize",
  "iconOnly",
] as const

/**
 * "Reset to theme", as a patch: every `NodeStyle` override named `undefined`.
 *
 * ### Why this is derived and not written out
 *
 * `Inspector.tsx` used to hand-list the keys here, and the list was a faithful
 * copy of `NODE_STYLE_KEYS` — *until a property was added*. When `borders`
 * landed, the button still said "Drop every style override on the selection"
 * and silently kept the accent edge, because the 31st key was never typed into
 * the 30-key literal. That is the same one-place-forgotten failure that hid the
 * gradient, just with the arrow pointing the other way: not "no control writes
 * it" but "the reset control does not clear it".
 *
 * Deriving it from `NODE_STYLE_KEYS` makes the list impossible to forget: the
 * ownership test already forces a new property into that array, and this then
 * picks it up for free.
 */
export function resetNodeStylePatch(): Partial<NodeStyle> {
  const out: Record<string, undefined> = {}
  for (const k of NODE_STYLE_KEYS) out[k] = undefined
  return out as Partial<NodeStyle>
}

export const EDGE_STYLE_KEYS: readonly (keyof EdgeStyle)[] = [
  "stroke",
  "strokeWidth",
  "strokeStyle",
  "start",
  "end",
  "color",
  "fontSize",
  "opacity",
  "labelFill",
  "labelFillOpacity",
  "flow",
  "flowStage",
] as const
