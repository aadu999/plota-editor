/**
 * Context-menu model — a *pure* description of what the right-click menu
 * contains for a given target.
 *
 * Nothing in this file touches React, the store or the DOM: `buildContextMenu`
 * takes a snapshot (`MenuCtx`) and returns a tree of `MenuEntry`. The renderer
 * (`ContextMenu.tsx`) turns that tree into markup and `menuActions.ts` turns an
 * `action` id plus its `arg` into a document mutation. Keeping the three apart
 * is what makes the menu testable: `tests/menuModel.test.mjs` builds every
 * target variant and checks the sections, the labels and the enablement
 * without a browser.
 *
 * Two invariants the tests enforce:
 *   • every entry that a user can activate carries a non-empty `label`
 *     (swatches and chips carry a non-empty `name`), so nothing renders as a
 *     bare unlabelled button;
 *   • every `action` is one of `MENU_ACTION_IDS`, and `menuActions.ts` is typed
 *     as a total record over that union, so the model can never point at a
 *     handler that does not exist.
 */
import type {
  DEdge,
  DNode,
  Doc,
  EdgeRouting,
  ID,
  LineStyle,
  ShapeKind,
  Vec,
} from "../engine/types"
import type { IconName } from "./icons"
import { SHAPES, SHAPE_GROUPS } from "../engine/shapes.ts"
import { STENCIL_CATEGORIES } from "../stencils/catalog.ts"
import {
  STRIP_COLUMNS,
  colourName,
  fillPalette,
  normaliseHex,
  strokePalette,
} from "./palette.ts"

// ───────────────────────────────────────────────── actions
export const MENU_ACTION_IDS = [
  // clipboard
  "cut",
  "copy",
  "paste",
  "pasteInPlace",
  "duplicate",
  "delete",
  "deleteSmart",
  // style clipboard / named styles
  "copyStyle",
  "pasteStyle",
  "clearStyleClip",
  "saveNamedStyle",
  "applyNamedStyle",
  // z-order
  "bringToFront",
  "bringForward",
  "sendBackward",
  "sendToBack",
  // structure
  "group",
  "ungroup",
  "fitToContents",
  "releaseFromParent",
  "releaseChildren",
  "selectChildren",
  // state
  "toggleLock",
  "toggleHide",
  // geometry
  "align",
  "distribute",
  "matchSize",
  "autoSize",
  "rotate",
  "resetRotation",
  // shape
  "morph",
  "addShape",
  "addStencil",
  "addConnected",
  "editText",
  "setLink",
  "clearLink",
  // notes and badges
  "addNote",
  "showNotes",
  // paint
  "fill",
  "stroke",
  "lineStyle",
  "transparentFill",
  "noBorder",
  "strokeWidth",
  "opacity",
  // connector
  "routing",
  "arrowStart",
  "arrowEnd",
  "swapEnds",
  "addWaypoint",
  "clearWaypoints",
  "editEdgeLabel",
  // image / icon
  "imageFit",
  "replaceImage",
  "replaceIcon",
  "openImages",
  // layers
  "assignLayer",
  // selection
  "selectAll",
  "selectAllEdges",
  "selectSameKind",
  "selectNone",
  "invertSelection",
  // view
  "toggleGrid",
  "toggleSnap",
  "toggleDarkCanvas",
  "undo",
  "redo",
  "zoomFit",
  "zoomSelection",
  // export
  "exportSelection",
  "copyAsImage",
  "exportDialog",
  // pages
  "pageAdd",
  "slideAdd",
  "slideLayout",
  "pageDuplicate",
  "pageRename",
  "pageDelete",
  "pageSwitch",
  // anything already in the command registry (arg = command id)
  "command",
] as const

export type MenuActionId = (typeof MENU_ACTION_IDS)[number]
const ACTION_SET = new Set<string>(MENU_ACTION_IDS)
export const isMenuAction = (v: string): v is MenuActionId => ACTION_SET.has(v)

// ───────────────────────────────────────────────── entries
export interface Swatch {
  id: string
  /** accessible name, e.g. "Mist blue" */
  name: string
  value: string
  action: MenuActionId
  active?: boolean
  /** draw as a struck-through "no colour" chip instead of a solid */
  none?: boolean
  /** open a real colour picker seeded with `value` rather than applying it */
  custom?: boolean
}

export interface Chip {
  id: string
  label: string
  /** longer accessible name when the visible label is a glyph */
  name?: string
  action: MenuActionId
  arg?: string
  active?: boolean
  /** decorative preview class, e.g. a dashed rule */
  sample?: string
}

export type MenuEntry =
  | { kind: "separator"; id: string }
  | { kind: "label"; id: string; label: string }
  | {
      kind: "item"
      id: string
      label: string
      action: MenuActionId
      arg?: string
      icon?: IconName
      hint?: string
      disabled?: boolean
      checked?: boolean
      danger?: boolean
      description?: string
    }
  | {
      kind: "submenu"
      id: string
      label: string
      entries: MenuEntry[]
      icon?: IconName
      disabled?: boolean
      hint?: string
    }
  | {
      kind: "swatches"
      id: string
      label: string
      swatches: Swatch[]
      columns?: number
    }
  | { kind: "chips"; id: string; label: string; chips: Chip[]; wrap?: boolean }

export interface MenuSection {
  id: string
  label?: string
  entries: MenuEntry[]
}

export type MenuTargetKind =
  | "canvas"
  | "node"
  | "nodes"
  | "edge"
  | "edges"
  | "mixed"
  | "container"
  | "image"
  | "erd"
  | "table"
  | "page"

export interface MenuModel {
  target: MenuTargetKind
  /** short caption shown at the top of the menu, e.g. "3 shapes" */
  title: string
  subtitle?: string
  sections: MenuSection[]
}

// ───────────────────────────────────────────────── context
export interface MenuCommandInfo {
  id: string
  title: string
  group?: string
  icon?: IconName
  hint?: string
  enabled: boolean
}

export interface MenuCtx {
  /** what the canvas said was under the pointer */
  source: "node" | "edge" | "canvas" | "page"
  doc: Doc
  sel: { nodes: ID[]; edges: ID[] }
  /** the object actually right-clicked, when there was one */
  focusId?: ID
  at?: Vec
  mod: string
  hasClipboard: boolean
  hasStyleClip: boolean
  styleClipFrom?: string
  canUndo: boolean
  canRedo: boolean
  showGrid: boolean
  snap: boolean
  darkCanvas: boolean
  commands: MenuCommandInfo[]
  /** page-tab menus only */
  page?: { id: ID; name: string; index: number; count: number }
  /** every page in the document, for the "Go to page" submenu */
  pages?: { id: ID; name: string }[]
  /** the document is a presentation: its pages are slides with layouts */
  deck?: boolean
  /** most-recently-used colours, newest first (see `recentColours.ts`) */
  recentColours?: string[]
}

// ───────────────────────────────────────────────── palettes
/**
 * The colour rows are *derived from the document theme*, not hard-coded, so a
 * theme swap re-colours the strip. `palette.ts` holds the maths and the
 * accessible names; here we only wrap them as menu entries.
 */
export const fillSwatchValues = (
  ctx: MenuCtx,
): { name: string; value: string }[] => fillPalette(ctx.doc.theme)

export const strokeSwatchValues = (
  ctx: MenuCtx,
): { name: string; value: string }[] => strokePalette(ctx.doc.theme)

const LINE_STYLES: { id: LineStyle; label: string }[] = [
  { id: "solid", label: "Solid" },
  { id: "dashed", label: "Dashed" },
  { id: "dotted", label: "Dotted" },
]

const LINE_WEIGHTS: { id: string; label: string; arg: string }[] = [
  { id: "thin", label: "Thin", arg: "1" },
  { id: "regular", label: "Regular", arg: "1.6" },
  { id: "bold", label: "Bold", arg: "3" },
]

const OPACITIES: { label: string; arg: string }[] = [
  { label: "100% — solid", arg: "1" },
  { label: "75%", arg: "0.75" },
  { label: "50% — half", arg: "0.5" },
  { label: "25% — ghost", arg: "0.25" },
]

const ROUTINGS: { id: EdgeRouting; label: string; description: string }[] = [
  {
    id: "orthogonal",
    label: "Orthogonal",
    description: "Right-angle segments, obstacle aware",
  },
  { id: "elbow", label: "Elbow", description: "A single bend" },
  {
    id: "straight",
    label: "Straight",
    description: "Direct line between ports",
  },
  { id: "curved", label: "Curved", description: "Smooth bezier" },
]

const ARROW_HEADS: { id: string; label: string }[] = [
  { id: "none", label: "None" },
  { id: "arrow", label: "Filled arrow" },
  { id: "open", label: "Open arrow" },
  { id: "triangle", label: "Solid triangle" },
  { id: "diamond", label: "Diamond" },
  { id: "circle", label: "Circle" },
  { id: "bar", label: "Bar" },
  { id: "generalization", label: "UML generalisation" },
  { id: "aggregation", label: "UML aggregation" },
  { id: "composition", label: "UML composition" },
  { id: "crowOne", label: "Crow's foot — exactly one" },
  { id: "crowMany", label: "Crow's foot — many" },
  { id: "crowZeroOne", label: "Crow's foot — zero or one" },
  { id: "crowOneMany", label: "Crow's foot — one or many" },
  { id: "crowZeroMany", label: "Crow's foot — zero or many" },
]

// ───────────────────────────────────────────────── helpers
const CONTAINER_KINDS = new Set<string>([
  "group",
  "lane",
  "plane",
  "fragment",
  "bpmnPool",
  "bpmnLane",
  "umlPackage",
])
const ERD_KINDS = new Set<string>([
  "erdEntity",
  "erdWeakEntity",
  "erdRelationship",
])
// `cloudTile` belongs here: it is a picture-first node (a large service mark
// with its caption beneath), so the picture submenu — fit, and Replace icon —
// is exactly as relevant to it as to an `icon`. Leaving it out is why a tile
// had no replace entry anywhere in the chrome.
const PICTURE_KINDS = new Set<string>(["image", "icon", "cloudTile"])

const sep = (id: string): MenuEntry => ({ kind: "separator", id })

const nodesOf = (ctx: MenuCtx, ids: ID[]): DNode[] =>
  ids.map((i) => ctx.doc.nodes[i]).filter(Boolean) as DNode[]

const edgesOf = (ctx: MenuCtx, ids: ID[]): DEdge[] =>
  ids.map((i) => ctx.doc.edges[i]).filter(Boolean) as DEdge[]

/** The node/edge ids the menu acts on: the selection, or the clicked object. */
export function menuScope(ctx: MenuCtx): { nodes: ID[]; edges: ID[] } {
  const { sel, focusId, source } = ctx
  if (source === "node" && focusId && !sel.nodes.includes(focusId))
    return { nodes: [focusId], edges: [] }
  if (source === "edge" && focusId && !sel.edges.includes(focusId))
    return { nodes: [], edges: [focusId] }
  return { nodes: [...sel.nodes], edges: [...sel.edges] }
}

export function resolveMenuTarget(ctx: MenuCtx): MenuTargetKind {
  if (ctx.source === "page") return "page"
  const { nodes, edges } = menuScope(ctx)
  if (!nodes.length && !edges.length) return "canvas"
  if (nodes.length && edges.length) return "mixed"
  if (edges.length) return edges.length > 1 ? "edges" : "edge"
  if (nodes.length > 1) return "nodes"
  const n = ctx.doc.nodes[nodes[0]]
  if (!n) return "canvas"
  if (n.kind === "table") return "table"
  if (ERD_KINDS.has(n.kind)) return "erd"
  if (PICTURE_KINDS.has(n.kind)) return "image"
  if (CONTAINER_KINDS.has(n.kind)) return "container"
  return "node"
}

const commandEntries = (
  ctx: MenuCtx,
  group: string,
  idPrefix: string,
  limit = 24,
): MenuEntry[] =>
  ctx.commands
    .filter((c) => (c.group ?? "") === group)
    .slice(0, limit)
    .map((c) => ({
      kind: "item" as const,
      id: `${idPrefix}-${c.id}`,
      label: c.title,
      action: "command" as MenuActionId,
      arg: c.id,
      icon: c.icon,
      hint: c.hint,
      disabled: !c.enabled,
    }))

/** Group + Ctrl-modifier hints, resolved for the running platform. */
const K = (ctx: MenuCtx, tail: string): string =>
  `${ctx.mod}${ctx.mod === "Ctrl" ? "+" : ""}${tail}`

// ───────────────────────────────────────────────── shared sections
/**
 * The paint strip — the whole point of the redesign.
 *
 * Every node/edge menu opens with this pinned at the top: one tap on a fill,
 * one tap on a border colour, one tap on a line style. Nothing about recolour
 * costs a submenu any more. Rows, in order:
 *
 *   1. fills   — white + the theme palette tinted, then "no fill" and "custom…"
 *   2. recents — the colours this person actually used, if any
 *   3. strokes — the theme palette as authored, then "no border" and "custom…"
 *   4. chips   — solid/dashed/dotted and thin/regular/bold, one wrapped row
 *
 * Edge-only selections skip row 1 (a connector has no fill) and row 3 becomes
 * "Line colour".
 */
export function paintStrip(
  ctx: MenuCtx,
  nodes: DNode[],
  edges: DEdge[],
): MenuSection {
  const onNodes = nodes.length > 0
  const first = nodes[0]
  const theme = ctx.doc.theme
  const resolvedNode = first
    ? {
        ...(theme.node[first.styleKey ?? first.kind] ??
          theme.node.process ??
          {}),
        ...(first.style ?? {}),
      }
    : {}
  const resolvedEdge = edges[0]
    ? {
        ...(theme.edge[edges[0].styleKey ?? "default"] ?? {}),
        ...(edges[0].style ?? {}),
      }
    : {}
  const resolved = onNodes ? resolvedNode : resolvedEdge

  const fillNow = normaliseHex(
    typeof resolvedNode.fill === "string" ? resolvedNode.fill : "",
  )
  const strokeNow = normaliseHex(
    typeof resolved.stroke === "string" ? resolved.stroke : "",
  )
  const line = (resolved.strokeStyle ?? "solid") as LineStyle
  const width = Number(resolved.strokeWidth ?? 1.6)

  const same = (a: string, b: string): boolean =>
    !!a && a.toUpperCase() === normaliseHex(b).toUpperCase()

  const entries: MenuEntry[] = []

  if (onNodes) {
    const fills = fillPalette(theme)
    entries.push({
      kind: "swatches",
      id: "fill-swatches",
      label: "Fill colour",
      columns: STRIP_COLUMNS,
      swatches: [
        ...fills.map((s) => ({
          id: `fill-${s.value}`,
          name: `${s.name} fill (${s.value})`,
          value: s.value,
          action: "fill" as MenuActionId,
          active: same(fillNow, s.value),
        })),
        {
          id: "fill-none",
          name: "No fill — transparent",
          value: "none",
          action: "transparentFill" as MenuActionId,
          none: true,
          active: fillNow === "none" || resolvedNode.fill === "none",
        },
        {
          id: "fill-custom",
          name: "Custom fill colour…",
          value: fillNow && fillNow !== "none" ? fillNow : "#FFFFFF",
          action: "fill" as MenuActionId,
          custom: true,
        },
      ],
    })
  }

  const recents = (ctx.recentColours ?? [])
    .filter((c) => normaliseHex(c))
    .slice(0, STRIP_COLUMNS)
  if (recents.length) {
    const act: MenuActionId = onNodes ? "fill" : "stroke"
    const what = onNodes ? "fill" : "line colour"
    entries.push({
      kind: "swatches",
      id: "recent-swatches",
      label: "Recently used colours",
      columns: STRIP_COLUMNS,
      swatches: recents.map((c) => {
        const v = normaliseHex(c)
        return {
          id: `recent-${v}`,
          name: `${colourName(v)} ${what} (${v}) — recently used`,
          value: v,
          action: act,
          active: onNodes ? same(fillNow, v) : same(strokeNow, v),
        }
      }),
    })
  }

  const strokes = strokePalette(theme)
  const strokeLabel = onNodes ? "Border colour" : "Line colour"
  entries.push({
    kind: "swatches",
    id: "stroke-swatches",
    label: strokeLabel,
    columns: STRIP_COLUMNS,
    swatches: [
      ...strokes.map((s) => ({
        id: `stroke-${s.value}`,
        name: `${s.name} ${strokeLabel.toLowerCase()} (${s.value})`,
        value: s.value,
        action: "stroke" as MenuActionId,
        active: same(strokeNow, s.value),
      })),
      ...(onNodes
        ? [
            {
              id: "stroke-none",
              name: "No border",
              value: "none",
              action: "noBorder" as MenuActionId,
              none: true,
              active: resolvedNode.stroke === "none",
            },
          ]
        : []),
      {
        id: "stroke-custom",
        name: `Custom ${strokeLabel.toLowerCase()}…`,
        value: strokeNow && strokeNow !== "none" ? strokeNow : "#0F4C81",
        action: "stroke" as MenuActionId,
        custom: true,
      },
    ],
  })

  const noun = onNodes ? "border" : "line"
  entries.push({
    kind: "chips",
    id: "line-chips",
    label: onNodes ? "Border style and width" : "Line style and width",
    wrap: true,
    chips: [
      ...LINE_STYLES.map((st) => ({
        id: `line-${st.id}`,
        label: st.label,
        name: `${st.label} ${noun}`,
        action: "lineStyle" as MenuActionId,
        arg: st.id,
        active: line === st.id,
        sample: st.id,
      })),
      ...LINE_WEIGHTS.map((w) => ({
        id: `w-${w.id}`,
        label: w.label,
        name: `${w.label} ${noun}, ${w.arg}px`,
        action: "strokeWidth" as MenuActionId,
        arg: w.arg,
        active: Math.abs(width - Number(w.arg)) < 0.05,
        sample: `w${w.id}`,
      })),
    ],
  })

  return { id: "paint", entries }
}

/** The slower style verbs — everything that is not one tap on a colour. */
function styleEntries(ctx: MenuCtx, canPaint: boolean): MenuEntry[] {
  const named = namedStyleList(ctx.doc)
  return [
    {
      kind: "item",
      id: "copy-style",
      label: "Copy style",
      icon: "copy",
      hint: "Ctrl+Alt+C",
      action: "copyStyle",
      disabled: !canPaint,
      description: "Format painter — pick up fill, border and text",
    },
    {
      kind: "item",
      id: "paste-style",
      label: "Paste style",
      icon: "plus",
      hint: "Ctrl+Alt+V",
      action: "pasteStyle",
      disabled: !ctx.hasStyleClip,
      description: ctx.styleClipFrom ? `From ${ctx.styleClipFrom}` : undefined,
    },
    {
      kind: "item",
      id: "clear-style-clip",
      label: "Clear the style clipboard",
      icon: "close",
      action: "clearStyleClip",
      disabled: !ctx.hasStyleClip,
    },
    {
      kind: "submenu",
      id: "named-styles",
      label: "Named styles",
      icon: "shape",
      entries: [
        {
          kind: "item",
          id: "named-save",
          label: "Save selection as a named style…",
          icon: "save",
          action: "saveNamedStyle",
        },
        ...(named.length
          ? [
              sep("sep-named"),
              { kind: "label" as const, id: "lbl-named", label: "Apply" },
            ]
          : []),
        ...named.map((s) => ({
          kind: "item" as const,
          id: `named-${s.key}`,
          label: s.name,
          action: "applyNamedStyle" as MenuActionId,
          arg: s.key,
        })),
        ...(named.length
          ? []
          : [
              {
                kind: "label" as const,
                id: "named-empty",
                label: "No named styles yet",
              },
            ]),
      ],
    },
    {
      kind: "submenu",
      id: "opacity",
      label: "Opacity",
      icon: "shape",
      entries: OPACITIES.map((o) => ({
        kind: "item" as const,
        id: `opacity-${o.arg}`,
        label: o.label,
        action: "opacity" as MenuActionId,
        arg: o.arg,
      })),
    },
  ]
}

interface NamedStyleRow {
  key: string
  name: string
}
function namedStyleList(doc: Doc): NamedStyleRow[] {
  const raw = (doc.meta?.namedStyles ?? []) as {
    key?: string
    name?: string
    target?: string
  }[]
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (e) =>
        e &&
        typeof e.key === "string" &&
        typeof e.name === "string" &&
        e.name.trim().length > 0,
    )
    .map((e) => ({ key: e.key as string, name: e.name as string }))
}

function dangerSection(label: string, hint = "Del"): MenuSection {
  return {
    id: "danger",
    entries: [
      {
        kind: "item",
        id: "delete",
        label,
        icon: "trash",
        hint,
        action: "delete",
        danger: true,
      },
    ],
  }
}

// ───────────────────────────────────────────────── shared submenus
/**
 * Arrange — deliberately *flat*, with headings instead of nested submenus.
 * A flat list of 18 rows behind one hover beats four nested menus behind
 * three: the pointer travels once and everything is visible at a glance.
 */
function arrangeSubmenu(ctx: MenuCtx, count: number): MenuEntry {
  const many = count > 1
  const three = count > 2
  return {
    kind: "submenu",
    id: "arrange",
    label: "Arrange",
    icon: "alignLeft",
    entries: [
      { kind: "label", id: "lbl-order", label: "Order" },
      {
        kind: "item",
        id: "forward",
        label: "Bring forward",
        icon: "front",
        hint: K(ctx, "⇧]"),
        action: "bringForward",
      },
      {
        kind: "item",
        id: "backward",
        label: "Send backward",
        icon: "back",
        hint: K(ctx, "⇧["),
        action: "sendBackward",
      },
      sep("sep-arr-1"),
      { kind: "label", id: "lbl-align", label: "Align" },
      {
        kind: "item",
        id: "align-left",
        label: "Align left",
        icon: "alignLeft",
        action: "align",
        arg: "left",
        disabled: !many,
      },
      {
        kind: "item",
        id: "align-centreH",
        label: "Align centres horizontally",
        icon: "alignCenterH",
        action: "align",
        arg: "centreH",
        disabled: !many,
      },
      {
        kind: "item",
        id: "align-right",
        label: "Align right",
        icon: "alignRight",
        action: "align",
        arg: "right",
        disabled: !many,
      },
      {
        kind: "item",
        id: "align-top",
        label: "Align top",
        icon: "alignTop",
        action: "align",
        arg: "top",
        disabled: !many,
      },
      {
        kind: "item",
        id: "align-middleV",
        label: "Align middles vertically",
        icon: "alignMiddleV",
        action: "align",
        arg: "middleV",
        disabled: !many,
      },
      {
        kind: "item",
        id: "align-bottom",
        label: "Align bottom",
        icon: "alignBottom",
        action: "align",
        arg: "bottom",
        disabled: !many,
      },
      {
        kind: "item",
        id: "dist-h",
        label: "Distribute horizontally",
        icon: "distH",
        action: "distribute",
        arg: "h",
        disabled: !three,
      },
      {
        kind: "item",
        id: "dist-v",
        label: "Distribute vertically",
        icon: "distV",
        action: "distribute",
        arg: "v",
        disabled: !three,
      },
      sep("sep-arr-2"),
      { kind: "label", id: "lbl-size", label: "Size" },
      {
        kind: "item",
        id: "match-w",
        label: "Match width",
        icon: "distH",
        action: "matchSize",
        arg: "w",
        disabled: !many,
      },
      {
        kind: "item",
        id: "match-h",
        label: "Match height",
        icon: "distV",
        action: "matchSize",
        arg: "h",
        disabled: !many,
      },
      {
        kind: "item",
        id: "match-both",
        label: "Match width and height",
        icon: "fit",
        action: "matchSize",
        arg: "both",
        disabled: !many,
      },
      {
        kind: "item",
        id: "autosize",
        label: "Auto-size to text",
        icon: "fit",
        action: "autoSize",
      },
      sep("sep-arr-3"),
      { kind: "label", id: "lbl-rotate", label: "Rotate" },
      {
        kind: "item",
        id: "rot-90",
        label: "Rotate 90° clockwise",
        icon: "redo",
        action: "rotate",
        arg: "90",
      },
      {
        kind: "item",
        id: "rot-270",
        label: "Rotate 90° anticlockwise",
        icon: "undo",
        action: "rotate",
        arg: "-90",
      },
      {
        kind: "item",
        id: "rot-180",
        label: "Rotate 180°",
        icon: "history",
        action: "rotate",
        arg: "180",
      },
      {
        kind: "item",
        id: "rot-reset",
        label: "Reset rotation",
        icon: "history",
        action: "resetRotation",
      },
      sep("sep-arr-4"),
      {
        kind: "item",
        id: "group",
        label: "Group",
        icon: "group",
        hint: K(ctx, "G"),
        action: "group",
        disabled: !many,
      },
      {
        kind: "item",
        id: "ungroup",
        label: "Ungroup",
        icon: "ungroup",
        hint: K(ctx, "⇧G"),
        action: "ungroup",
      },
    ],
  }
}

function layerSubmenu(ctx: MenuCtx): MenuEntry {
  const layers = ctx.doc.layers ?? []
  return {
    kind: "submenu",
    id: "layer",
    label: "Move to layer",
    icon: "grid",
    entries: layers.length
      ? layers.map((l) => ({
          kind: "item" as const,
          id: `layer-${l.id}`,
          label: l.name,
          action: "assignLayer" as MenuActionId,
          arg: l.id,
        }))
      : [
          {
            kind: "label" as const,
            id: "layer-empty",
            label: "No layers defined",
          },
        ],
  }
}

function selectSubmenu(ctx: MenuCtx, kind?: ShapeKind): MenuEntry {
  const entries: MenuEntry[] = [
    {
      kind: "item",
      id: "select-all",
      label: "Select all",
      icon: "select",
      hint: K(ctx, "A"),
      action: "selectAll",
    },
  ]
  if (kind) {
    entries.push({
      kind: "item",
      id: "select-same",
      label: `Select all ${SHAPES[kind]?.label ?? kind} shapes`,
      icon: "select",
      action: "selectSameKind",
      arg: kind,
    })
  }
  entries.push(
    {
      kind: "item",
      id: "select-edges",
      label: "Select all connectors",
      icon: "connect",
      action: "selectAllEdges",
    },
    {
      kind: "item",
      id: "select-invert",
      label: "Invert selection",
      icon: "select",
      action: "invertSelection",
    },
    {
      kind: "item",
      id: "select-none",
      label: "Deselect",
      icon: "close",
      action: "selectNone",
    },
  )
  return {
    kind: "submenu",
    id: "select",
    label: "Select",
    icon: "select",
    entries,
  }
}

function exportSubmenu(ctx: MenuCtx, what: string): MenuEntry {
  return {
    kind: "submenu",
    id: "export-selection",
    label: `Export ${what}`,
    icon: "download",
    entries: [
      {
        kind: "item",
        id: "exp-svg",
        label: "Export as SVG",
        icon: "download",
        action: "exportSelection",
        arg: "svg",
      },
      {
        kind: "item",
        id: "exp-png",
        label: "Export as PNG",
        icon: "download",
        action: "exportSelection",
        arg: "png",
      },
      {
        kind: "item",
        id: "exp-copy",
        label: "Copy as image",
        icon: "copy",
        action: "copyAsImage",
      },
      sep("sep-exp"),
      {
        kind: "item",
        id: "exp-dialog",
        label: "Export dialog…",
        icon: "download",
        hint: K(ctx, "⇧E"),
        action: "exportDialog",
      },
    ],
  }
}

function aiSubmenu(ctx: MenuCtx): MenuEntry | null {
  const ai = commandEntries(ctx, "AI", "ai", 12)
  if (!ai.length) return null
  return { kind: "submenu", id: "ai", label: "AI", icon: "ai", entries: ai }
}

function viewSubmenu(ctx: MenuCtx): MenuEntry {
  return {
    kind: "submenu",
    id: "view",
    label: "View",
    icon: "grid",
    entries: [
      {
        kind: "item",
        id: "grid",
        label: "Show grid",
        icon: "grid",
        hint: "G",
        action: "toggleGrid",
        checked: ctx.showGrid,
      },
      {
        kind: "item",
        id: "snap",
        label: "Snap to grid",
        icon: "magnet",
        hint: "⇧G",
        action: "toggleSnap",
        checked: ctx.snap,
      },
      {
        kind: "item",
        id: "dark",
        label: "Dark canvas preview",
        icon: "info",
        hint: "Alt D",
        action: "toggleDarkCanvas",
        checked: ctx.darkCanvas,
      },
      sep("sep-view"),
      {
        kind: "item",
        id: "zoom-fit",
        label: "Zoom to fit",
        icon: "fit",
        hint: K(ctx, "⇧F"),
        action: "zoomFit",
      },
      {
        kind: "item",
        id: "zoom-sel",
        label: "Zoom to selection",
        icon: "fit",
        hint: K(ctx, "2"),
        action: "zoomSelection",
      },
    ],
  }
}

function shapeSubmenu(
  id: string,
  label: string,
  action: MenuActionId,
): MenuEntry {
  const core = Object.entries(SHAPE_GROUPS).flatMap(([group, kinds], gi) => [
    ...(gi ? [sep(`${id}-sep-${group}`)] : []),
    { kind: "label" as const, id: `${id}-grp-${group}`, label: group },
    ...kinds.map((k: ShapeKind) => ({
      kind: "item" as const,
      id: `${id}-${k}`,
      label: SHAPES[k].label,
      action,
      arg: k,
    })),
  ])
  const stencils: MenuEntry[] = [
    sep(`${id}-sep-stencils`),
    {
      kind: "submenu",
      id: `${id}-stencils`,
      label: "Stencil libraries",
      icon: "shape",
      entries: STENCIL_CATEGORIES.flatMap((cat, ci) => [
        ...(ci ? [sep(`${id}-scat-sep-${cat.id}`)] : []),
        {
          kind: "label" as const,
          id: `${id}-scat-${cat.id}`,
          label: cat.title,
        },
        ...cat.kinds.map((k) => ({
          kind: "item" as const,
          id: `${id}-stencil-${k}`,
          label: SHAPES[k as ShapeKind]?.label ?? String(k),
          action,
          arg: k as string,
        })),
      ]),
    },
  ]
  return {
    kind: "submenu",
    id,
    label,
    icon: "shape",
    entries: [...core, ...stencils],
  }
}

function connectorSubmenu(ctx: MenuCtx, edges: DEdge[]): MenuEntry {
  const first = edges[0]
  const hasWaypoints = edges.some((e) => (e.waypoints?.length ?? 0) > 0)
  return {
    kind: "submenu",
    id: "connector",
    label: "Connector",
    icon: "route",
    entries: [
      { kind: "label", id: "lbl-routing", label: "Routing" },
      ...ROUTINGS.map((r) => ({
        kind: "item" as const,
        id: `route-${r.id}`,
        label: r.label,
        description: r.description,
        action: "routing" as MenuActionId,
        arg: r.id,
        checked: first?.routing === r.id,
      })),
      sep("sep-conn-1"),
      {
        kind: "submenu",
        id: "arrows",
        label: "Arrowheads",
        icon: "connect",
        entries: [
          { kind: "label", id: "lbl-arrow-end", label: "End (target)" },
          ...ARROW_HEADS.map((h) => ({
            kind: "item" as const,
            id: `end-${h.id}`,
            label: h.label,
            action: "arrowEnd" as MenuActionId,
            arg: h.id,
            checked: (first?.style?.end ?? "arrow") === h.id,
          })),
          sep("sep-arrow"),
          { kind: "label", id: "lbl-arrow-start", label: "Start (source)" },
          ...ARROW_HEADS.map((h) => ({
            kind: "item" as const,
            id: `start-${h.id}`,
            label: h.label,
            action: "arrowStart" as MenuActionId,
            arg: h.id,
            checked: (first?.style?.start ?? "none") === h.id,
          })),
        ],
      },
      {
        kind: "item",
        id: "swap-ends",
        label: "Swap ends",
        icon: "history",
        action: "swapEnds",
      },
      sep("sep-conn-2"),
      { kind: "label", id: "lbl-waypoints", label: "Waypoints" },
      {
        kind: "item",
        id: "add-wp",
        label: "Add waypoint here",
        icon: "plus",
        action: "addWaypoint",
        disabled: !ctx.at || edges.length !== 1,
      },
      {
        kind: "item",
        id: "clear-wp",
        label: "Clear waypoints",
        icon: "history",
        action: "clearWaypoints",
        disabled: !hasWaypoints,
      },
      sep("sep-conn-3"),
      {
        kind: "item",
        id: "edit-edge-label",
        label: "Edit label…",
        icon: "text",
        action: "editEdgeLabel",
        disabled: edges.length !== 1,
      },
    ],
  }
}

/**
 * `More ▸` — the long tail. Everything that used to sit on the root menu and
 * did not earn a slot on frequency lives here, one hover away and grouped
 * under headings so it stays findable.
 */
/** "Notes" in a More submenu: add one to the target (a single shape or connector, or the page), open the panel. */
function notesEntries(ctx: MenuCtx, canAdd: boolean): MenuEntry[] {
  const count = ctx.doc.notes?.length ?? 0
  return [
    { kind: "label", id: "lbl-more-notes", label: "Notes" },
    {
      kind: "item",
      id: "add-note",
      label: "Add note…",
      icon: "plus",
      action: "addNote",
      disabled: !canAdd,
      description: "A numbered marker plus detailed text in the side-notes panel",
    },
    {
      kind: "item",
      id: "show-notes",
      label: count ? `Show notes (${count})` : "Show notes",
      icon: "info",
      action: "showNotes",
    },
  ]
}

function moreSubmenu(
  ctx: MenuCtx,
  opts: {
    nodes: DNode[]
    edges: DEdge[]
    kind?: ShapeKind
    exportWhat?: string
    extra?: MenuEntry[]
  },
): MenuEntry {
  const { nodes, edges } = opts
  const onNodes = nodes.length > 0
  const locked = onNodes && nodes.every((n) => n.locked)
  const hidden = onNodes && nodes.every((n) => n.hidden)
  const canCopy = onNodes || edges.length > 0
  const entries: MenuEntry[] = [
    { kind: "label", id: "lbl-more-clip", label: "Clipboard" },
    {
      kind: "item",
      id: "cut",
      label: "Cut",
      icon: "cut",
      hint: K(ctx, "X"),
      action: "cut",
      disabled: !canCopy,
    },
    {
      kind: "item",
      id: "paste-in-place",
      label: "Paste in place",
      icon: "plus",
      hint: K(ctx, "⇧V"),
      action: "pasteInPlace",
      disabled: !ctx.hasClipboard,
      description: "Paste at the original coordinates",
    },
    sep("sep-more-1"),
    { kind: "label", id: "lbl-more-style", label: "Style" },
    ...styleEntries(ctx, canCopy),
    sep("sep-more-notes"),
    ...notesEntries(ctx, nodes.length + edges.length === 1),
  ]

  if (onNodes) {
    entries.push(
      sep("sep-more-2"),
      { kind: "label", id: "lbl-more-shape", label: "Shape" },
      {
        kind: "item",
        id: "add-connected",
        label: "Add connected shape",
        icon: "connect",
        action: "addConnected",
        disabled: nodes.length !== 1,
      },
      {
        kind: "item",
        id: "set-link",
        label: nodes[0]?.meta?.link ? "Edit link…" : "Add link…",
        icon: "connect",
        action: "setLink",
        disabled: nodes.length !== 1,
      },
      ...(nodes[0]?.meta?.link
        ? [
            {
              kind: "item" as const,
              id: "clear-link",
              label: "Remove link",
              icon: "close" as IconName,
              action: "clearLink" as MenuActionId,
            },
          ]
        : []),
      {
        kind: "item",
        id: "release-parent",
        label: "Release from container",
        icon: "shape",
        action: "releaseFromParent",
        disabled: !nodes.some((n) => n.parent),
      },
      sep("sep-more-3"),
      {
        kind: "item",
        id: "lock",
        label: locked ? "Unlock" : "Lock",
        icon: locked ? "unlock" : "lock",
        hint: K(ctx, "L"),
        action: "toggleLock",
        checked: locked,
      },
      {
        kind: "item",
        id: "hide",
        label: hidden ? "Show" : "Hide",
        icon: hidden ? "info" : "close",
        hint: K(ctx, "⇧H"),
        action: "toggleHide",
        checked: hidden,
      },
    )
  }

  entries.push(
    sep("sep-more-4"),
    layerSubmenu(ctx),
    selectSubmenu(ctx, opts.kind),
  )
  if (opts.exportWhat) entries.push(exportSubmenu(ctx, opts.exportWhat))
  entries.push(viewSubmenu(ctx))
  const ai = aiSubmenu(ctx)
  if (ai) entries.push(ai)
  if (opts.extra?.length) entries.push(sep("sep-more-5"), ...opts.extra)
  return { kind: "submenu", id: "more", label: "More", icon: "dots", entries }
}

// ───────────────────────────────────────────────── row budget
/**
 * How many *rows* the root menu may carry. `verbs` counts item and submenu
 * rows — the vertical list a person scans; `total` also counts the paint
 * strip's swatch and chip rows, which read as one band rather than a list.
 * `tests/menuModel.test.mjs` holds every target to this.
 */
export const ROOT_ROW_BUDGET: Record<
  MenuTargetKind,
  { verbs: number; total: number }
> = {
  canvas: { verbs: 10, total: 10 },
  node: { verbs: 10, total: 15 },
  nodes: { verbs: 10, total: 15 },
  edge: { verbs: 10, total: 14 },
  edges: { verbs: 10, total: 14 },
  mixed: { verbs: 10, total: 15 },
  container: { verbs: 11, total: 16 },
  // One more than the other picture-first targets, and deliberately: "Replace
  // icon…" is promoted out of the Picture submenu to the root, because an
  // action buried in a submenu of a submenu is indistinguishable from an action
  // that does not exist (see `iconReplace.test.mjs`). That promotion is the
  // twelfth row.
  image: { verbs: 12, total: 16 },
  erd: { verbs: 11, total: 16 },
  table: { verbs: 11, total: 16 },
  page: { verbs: 8, total: 8 },
}

/** Root rows a person actually sees, split the way the budget counts them. */
export function rootRowCount(model: MenuModel): {
  verbs: number
  total: number
} {
  const rows = model.sections.flatMap((s) => focusableEntries(s.entries))
  return {
    verbs: rows.filter((e) => e.kind === "item" || e.kind === "submenu").length,
    total: rows.length,
  }
}

// ───────────────────────────────────────────────── builders
function canvasMenu(ctx: MenuCtx): MenuModel {
  const insert = commandEntries(ctx, "Table", "tbl", 1)
  return {
    target: "canvas",
    title: "Canvas",
    subtitle: ctx.doc.title,
    sections: [
      {
        id: "clipboard",
        entries: [
          {
            kind: "item",
            id: "paste",
            label: "Paste here",
            icon: "plus",
            hint: K(ctx, "V"),
            action: "paste",
            // the system clipboard too (Mermaid, draw.io, …): never greyed out
            disabled: false,
          },
          {
            kind: "item",
            id: "paste-in-place",
            label: "Paste in place",
            icon: "plus",
            hint: K(ctx, "⇧V"),
            action: "pasteInPlace",
            disabled: !ctx.hasClipboard,
          },
        ],
      },
      {
        id: "insert",
        entries: [
          shapeSubmenu("add-shape", "Add shape", "addShape"),
          {
            kind: "item",
            id: "open-images",
            label: "Add image…",
            icon: "upload",
            action: "openImages",
          },
        ],
      },
      {
        id: "history",
        entries: [
          {
            kind: "item",
            id: "undo",
            label: "Undo",
            icon: "undo",
            hint: K(ctx, "Z"),
            action: "undo",
            disabled: !ctx.canUndo,
          },
          {
            kind: "item",
            id: "redo",
            label: "Redo",
            icon: "redo",
            hint: K(ctx, "⇧Z"),
            action: "redo",
            disabled: !ctx.canRedo,
          },
          {
            kind: "item",
            id: "select-all",
            label: "Select all",
            icon: "select",
            hint: K(ctx, "A"),
            action: "selectAll",
          },
        ],
      },
      {
        id: "more",
        entries: [
          viewSubmenu(ctx),
          ...commandEntries(ctx, "Agent", "agent", 1),
          {
            kind: "submenu",
            id: "more",
            label: "More",
            icon: "dots",
            entries: [
              ...(insert.length
                ? [
                    {
                      kind: "label" as const,
                      id: "lbl-more-insert",
                      label: "Insert",
                    },
                    ...insert,
                    sep("sep-more-1"),
                  ]
                : []),
              ...notesEntries(ctx, true),
              sep("sep-more-notes"),
              selectSubmenu(ctx),
              exportSubmenu(ctx, "diagram"),
              ...(aiSubmenu(ctx) ? [aiSubmenu(ctx)!] : []),
            ],
          },
        ],
      },
    ],
  }
}

function nodeLikeMenu(ctx: MenuCtx, target: MenuTargetKind): MenuModel {
  const { nodes: ids } = menuScope(ctx)
  const nodes = nodesOf(ctx, ids)
  const one = nodes.length === 1 ? nodes[0] : undefined
  const label = one
    ? one.text?.trim() || SHAPES[one.kind]?.label || one.kind
    : `${nodes.length} shapes`

  // one extra top-level submenu for the specialised kinds, so a table's row
  // and column tools are not two hovers deep on a table
  let special: MenuEntry | null = null
  if (target === "container") {
    special = {
      kind: "submenu",
      id: "container",
      label: "Container",
      icon: "shape",
      entries: [
        {
          kind: "item",
          id: "fit-contents",
          label: "Fit to contents",
          icon: "fit",
          action: "fitToContents",
        },
        {
          kind: "item",
          id: "select-children",
          label: "Select contents",
          icon: "select",
          action: "selectChildren",
        },
        {
          kind: "item",
          id: "release-children",
          label: "Release contents, keep container",
          icon: "ungroup",
          action: "releaseChildren",
        },
        {
          kind: "item",
          id: "ungroup-container",
          label: "Ungroup — dissolve container",
          icon: "ungroup",
          action: "ungroup",
        },
        {
          kind: "item",
          id: "delete-smart",
          label: "Delete container, keep contents",
          icon: "trash",
          action: "deleteSmart",
        },
      ],
    }
  } else if (target === "image") {
    special = {
      kind: "submenu",
      id: "image",
      label: one?.kind === "icon" ? "Icon" : "Picture",
      icon: "fit",
      entries: [
        { kind: "label", id: "lbl-image-fit", label: "Picture fit" },
        {
          kind: "item",
          id: "fit-contain",
          label: "Contain — fit inside",
          action: "imageFit",
          arg: "contain",
          checked: (one?.image?.fit ?? "contain") === "contain",
        },
        {
          kind: "item",
          id: "fit-cover",
          label: "Cover — fill and crop",
          action: "imageFit",
          arg: "cover",
          checked: one?.image?.fit === "cover",
        },
        {
          kind: "item",
          id: "fit-fill",
          label: "Fill — stretch",
          action: "imageFit",
          arg: "fill",
          checked: one?.image?.fit === "fill",
        },
        sep("sep-image"),
        {
          kind: "item",
          id: "replace-icon",
          label: "Replace icon…",
          icon: "star",
          action: "replaceIcon",
          disabled: !nodes.length,
        },
        {
          kind: "item",
          id: "replace-image",
          label: "Replace picture…",
          icon: "upload",
          action: "replaceImage",
          disabled: nodes.length !== 1,
        },
        {
          kind: "item",
          id: "open-image-tools",
          label: "Open the Images panel",
          icon: "upload",
          action: "openImages",
        },
      ],
    }
  } else if (target === "erd") {
    const erd = commandEntries(ctx, "ERD", "erd")
    special = {
      kind: "submenu",
      id: "erd",
      label: "ERD",
      icon: "shape",
      entries: erd.length
        ? erd
        : [{ kind: "label", id: "erd-empty", label: "ERD tools unavailable" }],
    }
  } else if (target === "table") {
    const table = commandEntries(ctx, "Table", "table")
    special = {
      kind: "submenu",
      id: "table",
      label: "Table",
      icon: "grid",
      entries: table.length
        ? table
        : [
            {
              kind: "label",
              id: "table-empty",
              label: "Table tools unavailable",
            },
          ],
    }
  }

  const sections: MenuSection[] = [
    paintStrip(ctx, nodes, []),
    {
      id: "verbs",
      entries: [
        {
          kind: "item",
          id: "edit-text",
          label: "Edit text",
          icon: "text",
          hint: "Enter",
          action: "editText",
          disabled: nodes.length !== 1,
        },
        {
          kind: "item",
          id: "duplicate",
          label: "Duplicate",
          icon: "copy",
          hint: K(ctx, "D"),
          action: "duplicate",
        },
        {
          kind: "item",
          id: "copy",
          label: "Copy",
          icon: "copy",
          hint: K(ctx, "C"),
          action: "copy",
        },
        {
          kind: "item",
          id: "paste",
          label: "Paste here",
          icon: "plus",
          hint: K(ctx, "V"),
          action: "paste",
          // the system clipboard too (Mermaid, draw.io, …): never greyed out
          disabled: false,
        },
      ],
    },
    // Replace icon sits at the top level, not inside the picture submenu: it
    // was reported missing twice, and "it is in a submenu of a submenu" is
    // indistinguishable from "it does not exist".
    ...(nodes.some((node) => node.image?.src)
      ? [
          {
            id: "picture",
            entries: [
              {
                kind: "item" as const,
                id: "replace-icon-top",
                label: "Replace icon…",
                icon: "star" as const,
                action: "replaceIcon" as const,
              },
            ],
          },
        ]
      : []),
    {
      id: "order",
      entries: [
        {
          kind: "item",
          id: "to-front",
          label: "Bring to front",
          icon: "front",
          hint: K(ctx, "]"),
          action: "bringToFront",
        },
        {
          kind: "item",
          id: "to-back",
          label: "Send to back",
          icon: "back",
          hint: K(ctx, "["),
          action: "sendToBack",
        },
      ],
    },
    {
      id: "submenus",
      entries: [
        shapeSubmenu("morph", "Shape", "morph"),
        arrangeSubmenu(ctx, nodes.length),
        ...(special ? [special] : []),
        moreSubmenu(ctx, {
          nodes,
          edges: [],
          kind: one?.kind,
          exportWhat: "selection",
        }),
      ],
    },
    dangerSection(
      nodes.length > 1 ? `Delete ${nodes.length} shapes` : "Delete",
    ),
  ]

  return {
    target,
    title: label,
    subtitle:
      nodes.length > 1
        ? `${nodes.length} shapes selected`
        : SHAPES[one?.kind as ShapeKind]?.label,
    sections,
  }
}

function edgeMenu(ctx: MenuCtx, target: MenuTargetKind): MenuModel {
  const { edges: ids } = menuScope(ctx)
  const edges = edgesOf(ctx, ids)
  const one = edges.length === 1 ? edges[0] : undefined
  return {
    target,
    title: one
      ? one.label?.trim() || "Connector"
      : `${edges.length} connectors`,
    subtitle: one ? `Routing: ${one.routing ?? "orthogonal"}` : undefined,
    sections: [
      paintStrip(ctx, [], edges),
      {
        id: "verbs",
        entries: [
          {
            kind: "item",
            id: "edit-edge-label-top",
            label: "Edit label…",
            icon: "text",
            action: "editEdgeLabel",
            disabled: edges.length !== 1,
          },
          {
            kind: "item",
            id: "duplicate",
            label: "Duplicate",
            icon: "copy",
            hint: K(ctx, "D"),
            action: "duplicate",
          },
          {
            kind: "item",
            id: "copy",
            label: "Copy",
            icon: "copy",
            hint: K(ctx, "C"),
            action: "copy",
          },
          {
            kind: "item",
            id: "paste",
            label: "Paste here",
            icon: "plus",
            hint: K(ctx, "V"),
            action: "paste",
            // the system clipboard too (Mermaid, draw.io, …): never greyed out
            disabled: false,
          },
        ],
      },
      {
        id: "order",
        entries: [
          {
            kind: "item",
            id: "to-front",
            label: "Bring to front",
            icon: "front",
            hint: K(ctx, "]"),
            action: "bringToFront",
          },
          {
            kind: "item",
            id: "to-back",
            label: "Send to back",
            icon: "back",
            hint: K(ctx, "["),
            action: "sendToBack",
          },
        ],
      },
      {
        id: "submenus",
        entries: [
          connectorSubmenu(ctx, edges),
          moreSubmenu(ctx, { nodes: [], edges }),
        ],
      },
      dangerSection(
        edges.length > 1
          ? `Delete ${edges.length} connectors`
          : "Delete connector",
      ),
    ],
  }
}

function mixedMenu(ctx: MenuCtx): MenuModel {
  const { nodes: nids, edges: eids } = menuScope(ctx)
  const nodes = nodesOf(ctx, nids)
  const edges = edgesOf(ctx, eids)
  return {
    target: "mixed",
    title: `${nodes.length} shapes · ${edges.length} connectors`,
    subtitle: "Mixed selection",
    sections: [
      paintStrip(ctx, nodes, edges),
      {
        id: "verbs",
        entries: [
          {
            kind: "item",
            id: "duplicate",
            label: "Duplicate",
            icon: "copy",
            hint: K(ctx, "D"),
            action: "duplicate",
          },
          {
            kind: "item",
            id: "copy",
            label: "Copy",
            icon: "copy",
            hint: K(ctx, "C"),
            action: "copy",
          },
          {
            kind: "item",
            id: "paste",
            label: "Paste here",
            icon: "plus",
            hint: K(ctx, "V"),
            action: "paste",
            // the system clipboard too (Mermaid, draw.io, …): never greyed out
            disabled: false,
          },
        ],
      },
      {
        id: "order",
        entries: [
          {
            kind: "item",
            id: "to-front",
            label: "Bring to front",
            icon: "front",
            hint: K(ctx, "]"),
            action: "bringToFront",
          },
          {
            kind: "item",
            id: "to-back",
            label: "Send to back",
            icon: "back",
            hint: K(ctx, "["),
            action: "sendToBack",
          },
        ],
      },
      {
        id: "submenus",
        entries: [
          arrangeSubmenu(ctx, nodes.length),
          connectorSubmenu(ctx, edges),
          moreSubmenu(ctx, { nodes, edges, exportWhat: "selection" }),
        ],
      },
      dangerSection(`Delete ${nodes.length + edges.length} objects`),
    ],
  }
}

function pageMenu(ctx: MenuCtx): MenuModel {
  const page = ctx.page
  const others = ctx.pages ?? []
  return {
    target: "page",
    title: page?.name ?? "Page",
    subtitle: page ? `Page ${page.index + 1} of ${page.count}` : undefined,
    sections: [
      {
        id: "page",
        entries: [
          {
            kind: "item",
            id: "page-rename",
            label: "Rename page…",
            icon: "text",
            action: "pageRename",
          },
          {
            kind: "item",
            id: "page-duplicate",
            label: "Duplicate page",
            icon: "copy",
            action: "pageDuplicate",
          },
          ...(ctx.deck
            ? [
                { kind: "item" as const, id: "slide-layout", label: "Change slide layout…", icon: "layers" as IconName, action: "slideLayout" as MenuActionId },
                { kind: "item" as const, id: "slide-add", label: "Add slide after…", icon: "plus" as IconName, action: "slideAdd" as MenuActionId },
              ]
            : []),
          {
            kind: "item",
            id: "page-add",
            label: ctx.deck ? "Blank page" : "New page",
            icon: "plus",
            action: "pageAdd",
          },
        ],
      },
      ...(others.length > 1
        ? [
            {
              id: "page-switch",
              entries: [
                {
                  kind: "submenu" as const,
                  id: "page-go",
                  label: "Go to page",
                  icon: "grid" as IconName,
                  entries: others.map((p, i) => ({
                    kind: "item" as const,
                    id: `page-go-${p.id}`,
                    label: `${i + 1}. ${p.name}`,
                    action: "pageSwitch" as MenuActionId,
                    arg: p.id,
                    checked: p.id === page?.id,
                  })),
                },
              ],
            },
          ]
        : []),
      { id: "export", entries: [exportSubmenu(ctx, "page")] },
      {
        id: "danger",
        entries: [
          {
            kind: "item",
            id: "page-delete",
            label: "Delete page",
            icon: "trash",
            danger: true,
            action: "pageDelete",
            disabled: (page?.count ?? 1) <= 1,
          },
        ],
      },
    ],
  }
}

/** The one entry point. Pure: same context in, same model out. */
export function buildContextMenu(ctx: MenuCtx): MenuModel {
  const target = resolveMenuTarget(ctx)
  switch (target) {
    case "page":
      return pageMenu(ctx)
    case "canvas":
      return canvasMenu(ctx)
    case "edge":
    case "edges":
      return edgeMenu(ctx, target)
    case "mixed":
      return mixedMenu(ctx)
    default:
      return nodeLikeMenu(ctx, target)
  }
}

// ───────────────────────────────────────────────── traversal helpers
export function walkEntries(
  sections: MenuSection[],
  fn: (e: MenuEntry) => void,
): void {
  const visit = (list: MenuEntry[]): void => {
    for (const e of list) {
      fn(e)
      if (e.kind === "submenu") visit(e.entries)
    }
  }
  sections.forEach((s) => visit(s.entries))
}

/** Flat list of the entries a keyboard user can land on, in visual order. */
export function focusableEntries(entries: MenuEntry[]): MenuEntry[] {
  return entries.filter(
    (e) =>
      e.kind === "item" ||
      e.kind === "submenu" ||
      e.kind === "swatches" ||
      e.kind === "chips",
  )
}
