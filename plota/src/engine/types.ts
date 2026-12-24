/**
 * Plota Diagrammer — document schema.
 * This is the single source of truth. Everything (canvas, AI, import/export,
 * the 31 converted figures) speaks this shape.
 */

import { anchorAt, bestSideOf } from './anchors.ts';
import { mintId, type IdScope } from './ids.ts';
import type { Anchor } from './anchors.ts';
import type { ChartSpec } from '../chart/types.ts';

export type { Anchor };

export type ID = string;

// ───────────────────────────────────────────────────────── geometry
export interface Vec { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

/** Named anchor points on a node's boundary. */
export type PortSide = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export const PORT_SIDES: PortSide[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

// ───────────────────────────────────────────────────────── shapes
/** Every shape the renderer can draw. Morphing = changing this field. */
export type ShapeKind =
  | 'process'        // rounded rect
  | 'start'          // pill / terminator
  | 'end'
  | 'stop'
  | 'decision'       // diamond
  | 'gate'           // hexagon
  | 'data'           // parallelogram
  | 'store'          // cylinder
  | 'document'       // wavy-bottom rect
  | 'note'           // folded corner
  | 'actor'          // sequence-diagram head
  | 'lifeline'
  | 'activation'
  | 'fragment'       // alt/opt/loop frame
  | 'lane'           // swimlane band
  | 'plane'          // architecture layer
  | 'group'          // container
  | 'text'           // label only, no outline
  | 'image'
  | 'icon'           // square glyph, no outline, label underneath
  | 'ellipse'
  | 'rect'
  | 'triangle'
  | 'cloud'
  | 'person'
  | 'database'
  | 'queue'
  | 'component'
  | 'card'
  // ── classic flowchart symbols Mermaid names and we could not draw ──
  // Added because 30 of Mermaid's 45 `@{ shape: … }` words silently became a
  // plain process box: the reader had nowhere to send them. Each of these is a
  // silhouette a reader can tell apart at a glance, which is the only reason to
  // have a kind at all — aliases that would draw an existing shape are mapped
  // onto that shape in `io/mermaidFlowchart.ts` instead of duplicated here.
  | 'trapezoid'      // priority action — narrow top, wide base
  | 'trapezoidAlt'   // manual operation — wide top, narrow base
  | 'subroutine'     // predefined process — two inset vertical bars
  | 'delay'          // half-rounded right edge
  | 'manualInput'    // sloped top edge
  | 'loopLimit'      // rectangle with the top corners cut
  | 'storedData'     // curved left and right edges
  | 'internalStorage'// rectangle ruled once across and once down
  | 'display'        // flat left, bowed right
  | 'dividedProcess' // rectangle with a header rule
  | 'linedProcess'   // rectangle with an inset left rule
  | 'stackedProcess' // rectangle with two offset copies behind it
  | 'taggedProcess'  // rectangle with a corner flag
  | 'stackedDocument'// document with two offset copies behind it
  | 'taggedDocument' // document with a corner flag
  | 'paperTape'      // wavy top and bottom
  | 'directAccess'   // cylinder lying on its side
  | 'diskStorage'    // cylinder with a second lid rule
  | 'collate'        // hourglass
  | 'comLink'        // lightning bolt
  | 'summary'        // circle crossed through
  | 'junction'       // small solid dot
  | 'smallCircle'    // small open circle — Mermaid's start terminator
  | 'doubleCircle'   // ringed circle — Mermaid's stop terminator
  | 'forkBar'        // solid bar: fork / join
  | 'braceL'         // comment brace, left
  | 'braceR'         // comment brace, right
  | 'braces'         // comment braces, both sides
  | 'manualFile'     // triangle standing on its apex
  | 'linedDocument'  // document with an inset left rule
  // ── A9 document figure kit (additive, owned by src/stencils/figkit.ts) ──
  | 'figBanner'      // navy gradient title bar: kicker + title + confidentiality pill
  | 'figPlane'       // tinted section container: dot + label + right-hand tag
  | 'figCard'        // white card: bold title over small grey body
  | 'figCallout'     // tinted callout with an accent left edge
  | 'figChevron'     // ▼ between two stacked sections
  | 'figChip'        // inline status pill
  | 'figStepCell'    // numbered step cell
  | 'figTable'       // dark-header zebra table
  | 'figNote'        // rule + footer note line
  | 'figKey'         // legend swatch + caption
  | 'figLaneHead'    // navy lane header
  | 'figLaneCell'    // lane body cell
  | 'figPhaseCard'   // tinted phase / case card: badge, title, location line, dashed rule, evidence
  | 'figFlow'        // the rounded white panel a joined grid, lane stack or sequence sits in
  | 'figArrow'       // the grey → / ↔ / ▼ glyph the document sets between blocks
  | 'figActor'       // one cell of a sequence diagram's navy actor strip
  | 'figLifeline'    // a sequence diagram's dashed vertical lifeline
  | 'figMsg'         // one numbered sequence message: rule, arrowhead and caption
  // ── stencil libraries (additive, owned by src/stencils) ──────────────
  // BPMN 2.0
  | 'bpmnStart' | 'bpmnIntermediate' | 'bpmnEnd'
  | 'bpmnTask' | 'bpmnSubprocess'
  | 'bpmnGatewayExclusive' | 'bpmnGatewayParallel' | 'bpmnGatewayInclusive' | 'bpmnGatewayEvent'
  | 'bpmnDataObject' | 'bpmnDataStore' | 'bpmnPool' | 'bpmnLane' | 'bpmnAnnotation'
  // UML
  | 'umlClass' | 'umlInterface' | 'umlPackage' | 'umlComponent'
  | 'umlActor' | 'umlUseCase' | 'umlNote'
  // ERD
  | 'erdEntity' | 'erdWeakEntity' | 'erdRelationship'
  // network / infrastructure
  | 'netServer' | 'netRack' | 'netRouter' | 'netSwitch' | 'netFirewall'
  | 'netLoadBalancer' | 'netStorage' | 'netVm' | 'netContainer' | 'netCluster'
  | 'netCloud' | 'netMobile' | 'netLaptop' | 'netPrinter'
  // data
  | 'table'
  // data chart drawn by Apache ECharts from `DNode.chart` (src/chart)
  | 'chart'
  // cloud service tile: large vendor glyph, caption beneath (src/stencils/cloudTile.ts)
  | 'cloudTile';

/**
 * How a connector is drawn.
 *  - `orthogonal` — Manhattan; obstacle avoidance follows the document's own
 *    Smart Route toggle, which is the behaviour every existing document has.
 *  - `smart` — Manhattan and *always* obstacle-avoiding, whatever the document
 *    toggle says. This is the automatic choice made explicit per edge.
 *  - `straight`, `curved`, `elbow` — direct line, bezier, fixed 3-segment L/Z.
 */
export type EdgeRouting = 'orthogonal' | 'straight' | 'curved' | 'elbow' | 'smart';
export type ArrowHead =
  | 'none' | 'arrow' | 'open' | 'triangle' | 'diamond' | 'circle' | 'bar'
  // UML relationships (additive, owned by src/stencils)
  | 'generalization'      // hollow closed triangle
  | 'aggregation'         // hollow diamond
  | 'composition'         // filled diamond
  // ERD crow's-foot cardinality
  | 'crowOne' | 'crowMany' | 'crowZeroOne' | 'crowOneMany' | 'crowZeroMany';
export type LineStyle = 'solid' | 'dashed' | 'dotted';

// ───────────────────────────────────────────────────────── style
/**
 * A gradient fill (additive — see `src/colour/gradient.ts`).
 *
 * Held on `NodeStyle.fillGradient` *alongside* `NodeStyle.fill`, which is set
 * to `url(#<id>)` so the live SVG canvas and the SVG exporter paint from the
 * same paint server without either renderer needing to know what a gradient
 * is. Anything that cannot express a gradient (draw.io, a contrast check)
 * reads `NodeStyle.fillFlat` instead — the gradient's area-weighted mean.
 */
export interface GradientStop {
  /** 0…1 along the gradient */
  offset: number;
  color: string;
  /** 0…1, default 1 */
  opacity?: number;
}

export interface Gradient {
  type: 'linear' | 'radial';
  /** linear only: degrees clockwise from "left → right" (90 = top → bottom) */
  angle?: number;
  /** radial only: centre and radius in objectBoundingBox units */
  cx?: number;
  cy?: number;
  r?: number;
  stops: GradientStop[];
}

/**
 * Per-side borders — the document's signature "accent edge".
 *
 * ## Why this exists
 *
 * Reported as *"adding a side border to a shape and all is not present but in
 * the bundled figures it has been used"*, and measured to be exactly true:
 * `NodeStyle` carried only the uniform `stroke` / `strokeWidth` /
 * `strokeStyle`, so no shape could say "left edge only". Meanwhile `figCallout`
 * is described three screens up as "tinted callout with an accent left edge"
 * and gets one by **hard-wiring** a 1 px line into `calloutDecor` in
 * `src/stencils/figkit.ts`; `figPhaseCard` hard-wires a second, unrelated copy.
 * A grep of all 31 bundled figures found no spare thin rectangles faking the
 * bar either — outside those two kit primitives the accent was simply
 * unavailable, at any width, on any side.
 *
 * `borders` is that capability, per side and per node:
 *
 *   style.borders = { left: { width: 3, color: '#0F4C81' } }
 *
 * Every field is optional. `width` falls back to the node's `strokeWidth`,
 * `color` to its `stroke`, and `style` to solid — deliberately *not* inherited
 * from `strokeStyle`, because an accent on a dashed container should still read
 * as a solid accent, which is what every figure in the document does.
 *
 * **Absent means absent**: a node with no `borders` renders exactly as it did
 * before this property existed, byte for byte, in both renderers.
 *
 * The geometry is not here. It lives in `src/style/borderGeometry.ts`, the one
 * pure module both `src/canvas/NodeView.tsx` and `src/io/exportSvg.ts` call, so
 * the canvas and the export cannot drift — including the rule for what happens
 * on an ellipse or a diamond, which is documented there.
 */
export interface BorderSide {
  /** px; defaults to the node's `strokeWidth` */
  width?: number;
  /** defaults to the node's `stroke` */
  color?: string;
  /** defaults to `solid`, never inherited from `strokeStyle` */
  style?: LineStyle;
}

export type BorderSideKey = 'top' | 'right' | 'bottom' | 'left';
/** the order side borders are always emitted in, so both renderers agree */
export const BORDER_SIDES: BorderSideKey[] = ['top', 'right', 'bottom', 'left'];

export type NodeBorders = Partial<Record<BorderSideKey, BorderSide>>;

export interface NodeStyle {
  fill?: string;
  /**
   * Gradient fill. When set, `fill` carries the matching `url(#…)` reference
   * and `fillFlat` the solid colour to fall back to.
   */
  fillGradient?: Gradient;
  /** the flat colour a gradient degrades to (its area-weighted mean) */
  fillFlat?: string;
  /**
   * Interior transparency, 0…1 (default 1). Fades *only* the fill — the
   * border, the label and any picture stay at full strength — which is what
   * makes a container see-through without making its title ghostly.
   * `fill: 'none'` is the fully-transparent end of the same idea and wins
   * over this. See `src/colour/transparency.ts` for why the alpha lives here
   * rather than in an `#RRGGBBAA` fill string.
   */
  fillOpacity?: number;
  stroke?: string;
  strokeWidth?: number;
  strokeStyle?: LineStyle;
  /**
   * Per-side accent borders, drawn *on top of* the uniform outline above —
   * the way CSS `border-left: 3px solid` sits over a 1 px box. See
   * `BorderSide` for the shape and `src/style/borderGeometry.ts` for the
   * geometry both renderers share.
   */
  borders?: NodeBorders;
  radius?: number;
  shadow?: boolean;
  opacity?: number;
  /** text */
  color?: string;
  fontSize?: number;
  fontWeight?: number;
  fontFamily?: string;
  align?: 'left' | 'center' | 'right';
  valign?: 'top' | 'middle' | 'bottom';
  padding?: number;
  /**
   * Where the node's label sits relative to its outline.
   *   inside  — centred in the shape (default)
   *   border  — straddling the outline with a knock-out chip behind it, the
   *             same treatment connector labels get, so the border reads as
   *             passing behind the text
   *   outside — clear of the shape entirely (UML/BPMN external label)
   */
  labelPlacement?: 'inside' | 'border' | 'outside';
  /** which edge of the shape the label attaches to when not inside */
  labelSide?: 'n' | 's' | 'e' | 'w';
  /** extra distance from the outline, px (negative moves it inward) */
  labelOffset?: number;
  /** line spacing multiplier applied to both title and body (1 = default) */
  lineHeight?: number;
  /** extra tracking in px, positive opens the text up */
  letterSpacing?: number;
  /** rendering-only case transform; the stored text is never rewritten */
  textCase?: 'none' | 'upper' | 'lower' | 'title';
  /**
   * The shape's `decor()` draws the body copy itself, so `labelGeometry` must
   * not lay it out a second time.
   *
   * A handful of A9 primitives put furniture *between* the title and the body
   * — a step cell's number badge sits beside the head and its body starts back
   * at the cell's left edge; a phase card puts an accent location line and a
   * dashed rule in between. `labelGeometry` has exactly one text box per node
   * and no hanging indent, so those bodies are drawn from the shared `decor()`
   * hook instead, which both renderers call. The string still lives on
   * `node.body` and is still editable in the inspector.
   */
  bodyInDecor?: boolean;
  /**
   * Automatic text sizing (additive — see `style/labelGeometry.ts`).
   *   off    — `fontSize`/`bodySize` are used verbatim (classic behaviour)
   *   shrink — the nominal size is an upper bound; the text is scaled down
   *            only when it would otherwise spill out of the shape (default)
   *   fit    — the text is scaled both down *and* up to fill the shape
   * Title and body always scale by the same factor, so a resized node keeps
   * its design. Undefined means "the document default", which is `shrink`.
   */
  autoFit?: 'off' | 'shrink' | 'fit';
  /** lower bound, px, for the solved title size (default 6) */
  autoFitMin?: number;
  /** upper bound, px, for the solved title size (default 48) */
  autoFitMax?: number;
  /** secondary/body text */
  bodyColor?: string;
  bodySize?: number;
  /** draw `DNode.image` as the node's whole graphic instead of a small badge */
  iconOnly?: boolean;
}

/**
 * A picture attached to a node. `src` is a data URL (so documents stay
 * self-contained), an http(s) URL, or `asset:<id>` pointing into
 * `Doc.meta.assets` — the deduplicated store used by the import pipeline.
 */
export interface NodeImage {
  src: string;
  /** set when `src` is an `asset:` reference */
  assetId?: ID;
  fit?: 'contain' | 'cover' | 'fill';
  alt?: string;
  naturalW?: number;
  naturalH?: number;
}

export interface EdgeStyle {
  stroke?: string;
  strokeWidth?: number;
  strokeStyle?: LineStyle;
  start?: ArrowHead;
  end?: ArrowHead;
  color?: string;      // label colour
  fontSize?: number;
  /**
   * Label weight. Absent means the historic rule every saved document was
   * drawn with — 500 at 12 px and up, 600 below (`edgeLabelWeight`).
   */
  fontWeight?: number;
  opacity?: number;
  /**
   * The knock-out chip behind a connector's label — a connector's only fill.
   * Defaults to the canvas colour; `'none'` drops the chip so the line and
   * anything under it show through the label.
   */
  labelFill?: string;
  /** 0…1 on that chip (default 0.94, the historic canvas value) */
  labelFillOpacity?: number;
  /** Animated data/signal flow along this connector (`'off'` suppresses `doc.flow`). */
  flow?: EdgeFlow;
  /** 0-based causal step index for sequential flow animation (overrides auto-computed stage). */
  flowStage?: number;
}

export type EdgeFlow = 'off' | 'dash' | 'pulse' | 'packets' | 'comet';

/** A named, reusable style — the theme. Nodes reference these by key. */
export interface Theme {
  id: ID;
  name: string;
  canvasBg: string;
  gridColor: string;
  node: Record<string, NodeStyle>;   // e.g. 'process', 'decision', 'accent.blue'
  edge: Record<string, EdgeStyle>;   // e.g. 'default', 'pass', 'fail', 'retry'
  palette: string[];
  /**
   * The style preset the theme is drawn in (`engine/themeTechnical.ts`).
   * **Absent means Classic** — the look every document saved before M15 has —
   * so no saved document changes appearance.
   */
  preset?: 'technical';
}

// ───────────────────────────────────────────────────────── model
export interface DNode {
  id: ID;
  kind: ShapeKind;
  x: number; y: number; w: number; h: number;
  rotation?: number;           // degrees
  /** primary label */
  text?: string;
  /** secondary descriptive line */
  body?: string;
  /** small numeric/letter badge drawn on the node */
  badge?: string;
  /** visual configuration for `DNode.badge` */
  badgeStyle?: BadgeStyle;
  /** warning chip drawn inside the node, e.g. "D-03 open" */
  flag?: { text: string; critical?: boolean };
  /** picture drawn by the node — the whole graphic for `image`/`icon` kinds,
   *  a small badge beside the label on every other kind */
  image?: NodeImage;
  /** the data chart a `chart` node draws (type, data, toggles — `src/chart/types.ts`) */
  chart?: ChartSpec;
  /** style key into Theme.node, plus per-node overrides */
  styleKey?: string;
  style?: NodeStyle;
  parent?: ID;                 // group / lane / plane membership
  locked?: boolean;
  hidden?: boolean;
  layer?: ID;
  z?: number;
  /** free-form, used by AI and by importers */
  meta?: Record<string, unknown>;
}

export type BadgePosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type BadgeShape = 'auto' | 'circle' | 'pill';

export interface BadgeStyle {
  /** background fill color (default '#0F4C81') */
  color?: string;
  /** text fill color (default '#ffffff') */
  textColor?: string;
  /** corner placement on the node (default top-left, or top-right when an inline picture sits top-left) */
  position?: BadgePosition;
  /** chip geometry: circle (for 1-2 chars), pill, or auto */
  shape?: BadgeShape;
  /** optional badge size scale factor (default 1, clamped 0.7..1.6) */
  scale?: number;
}

export interface EdgeEnd {
  /** attached node; when absent the end is a free point */
  node?: ID;
  /** fixed port, or undefined for "floating" (best side chosen live) */
  port?: PortSide;
  /**
   * `port` names a *face*, not a point: the whole-graph router keeps the end
   * on that face but may slide it along to take its stub off another
   * connector's track (`separateStubs`). Set by importers,
   * whose face choice is good and whose exact point is arbitrary. A port the
   * user placed by hand is never soft. Ignored for corner ports.
   */
  soft?: boolean;
  /** absolute point when node is absent */
  point?: Vec;
}

export interface DEdge {
  id: ID;
  from: EdgeEnd;
  to: EdgeEnd;
  routing: EdgeRouting;
  /** user-dragged intermediate points; router respects these */
  waypoints?: Vec[];
  label?: string;
  /** 0..1 position of the label along the path; undefined = placed
   *  automatically, sliding clear of shapes, handles and other labels */
  labelPos?: number;
  /** Name of a shared bus trunk. Connectors with the same name are merged onto
   *  one trunk with short spurs (see `src/routing/bus.ts`). */
  bus?: string;
  styleKey?: string;
  style?: EdgeStyle;
  locked?: boolean;
  hidden?: boolean;
  layer?: ID;
  z?: number;
  meta?: Record<string, unknown>;
}

export interface Layer {
  id: ID;
  name: string;
  visible: boolean;
  locked: boolean;
}

/** How a document is rendered on export. Persisted with the document. */
export interface ExportOptions {
  /** draw the gradient title bar (kicker + title + badge) */
  includeHeader: boolean;
  /** draw the rule + footnote under the diagram */
  includeFooter: boolean;
  /** draw the faded reference watermark behind the diagram.
   *  Off by default — forcing it is what washed out earlier exports. */
  includeReference: boolean;
  /** text of the faded overlay when includeReference is on */
  referenceText?: string;
  /** 0..1, only used when includeReference is on */
  referenceOpacity?: number;
  /** transparent background instead of the canvas colour */
  transparent?: boolean;
  /** px padding around the content bounding box; undefined = full page */
  padding?: number;
  /** PNG scale factor */
  scale?: number;
  /**
   * Route connectors around shapes when exporting, matching what Smart Route
   * draws on the canvas. Defaults to on — an export that differs from the
   * screen is a bug, not a feature.
   */
  smartRoute?: boolean;
  /**
   * Draw a hop where two connectors cross, matching the canvas's `edgeJumps`.
   * Defaults to on, for the same reason `smartRoute` does.
   */
  edgeJumps?: boolean;
}

export const DEFAULT_EXPORT: ExportOptions = {
  includeHeader: true,
  includeFooter: true,
  includeReference: false,
  smartRoute: true,
  referenceText: '',
  referenceOpacity: 0.06,
  transparent: false,
  scale: 3,
};

export interface Doc {
  id: ID;
  /** schema version for migrations */
  version: 1;
  title: string;
  /** shown as the banner kicker */
  kicker?: string;
  /** footnote under the diagram */
  note?: string;
  /** what the presenter says on this page: shown only in presentation mode, never drawn */
  speakerNotes?: string;
  /**
   * How this page behaves as a slide (presenter, HTML deck, .pptx): its
   * transition in, its timing, how its flow plays and its guided tour.
   * **Absent means the deck's defaults.** See `present/motion/`.
   */
  present?: PagePresent;
  badge?: string;
  /** draw the gradient title bar */
  banner?: boolean;
  width: number;
  height: number;
  nodes: Record<ID, DNode>;
  edges: Record<ID, DEdge>;
  /** paint order, front last */
  order: ID[];
  layers: Layer[];
  theme: Theme;
  /** persisted export metadata + toggles */
  exportOptions?: ExportOptions;
  /**
   * The canvas ground this document opens on — see `view/canvasBackground.ts`.
   * A view-only setting that travels with the document so a diagram looks the
   * same on the machine it is reopened on; it is never drawn into an export,
   * exactly like the grid it replaces.
   */
  canvasBackground?: 'dots' | 'lines' | 'plain';
  /**
   * Paint every connector line above every shape, instead of letting each
   * edge's `z` decide. **Absent means off** — the per-edge behaviour every
   * saved document already has — so turning it on is the only thing that
   * changes a diagram's appearance. It is drawn into exports as well as the
   * canvas; see `view/edgeLayers.ts`, which both renderers call.
   */
  edgesOnTop?: boolean;
  /**
   * Animated data/signal flow across connectors (`'comet' | 'dash' | 'pulse' | 'packets'`).
   * **Absent means off**; per-edge `style.flow` overrides this (`'off'` suppresses).
   */
  flow?: Exclude<EdgeFlow, 'off'>;
  /** How animated flow plays: `'sequential'` (causal step-by-step wave, default) or `'simultaneous'`. */
  flowMode?: 'sequential' | 'simultaneous';
  /** Comet colours: `'spectrum'` (a vivid hue per step, default) or each connector's own `'edge'` colour. */
  flowPalette?: 'spectrum' | 'edge';
  /**
   * Colour of the gradient title bar (both the page chrome and a `figBanner`
   * node). Absent means the house navy every renderer hard-codes, so an old
   * document is byte-identical to what it was. See `branding/titleBar.ts`.
   */
  titleBar?: TitleBarPaint;
  /**
   * Page auto-sizing. **Absent means off**: a document that was imported, or
   * built from the figure library, keeps the exact page its author declared.
   * See `AutoPage` and `io/pageFit.ts`.
   */
  autoPage?: AutoPage;
  /**
   * Detailed notes and badges (NOTES-BADGES-2, `notes/model.ts`): each one is
   * anchored to a shape, a connector, a frame or the page, carries a kind, a
   * title, a rich multi-line body and an optional short badge, and is drawn as
   * a numbered marker on its anchor plus an entry in the side-notes panel.
   * **Absent means none**, so a document saved before notes draws unchanged.
   */
  notes?: DNote[];
  /** how the side-notes panel is drawn; absent = automatic (`notes/layout.ts`) */
  notesPanel?: NotesPanelOptions;
  meta?: Record<string, unknown>;
}

/** How a slide arrives: `morph` moves the shapes it shares with the slide before (PowerPoint Morph). */
export type SlideTransition = 'none' | 'fade' | 'push' | 'morph';

/** One stop of a guided tour: what to frame and light, and what to say. */
export interface TourStop {
  /** shape ids or labels to frame and light (empty: the whole page) */
  focus: string[];
  title?: string;
  caption?: string;
  /** dwell in ms on Auto (default from the caption's length) */
  ms?: number;
}

/** How a built element arrives (PowerPoint's entrance effects): at once, fading in, flying up, zooming in. */
export type BuildEffect = 'appear' | 'fade' | 'fly' | 'zoom';

/**
 * A slide's builds (`Doc.present.build`): its content arrives one group per →
 * (bullets one by one, cards one by one, table rows, a chart's series through
 * its story), or all at once (`by: "all"`), before the flow steps. See
 * `present/motion/build.ts`.
 */
export interface SlideBuild { effect?: BuildEffect; by?: 'item' | 'all' }

/** A page as a slide (`Doc.present`). */
export interface PagePresent {
  /** click builds: the content arrives group by group (`present/motion/build.ts`) */
  build?: SlideBuild;
  transition?: SlideTransition;
  /** seconds on screen before auto-play moves on (kiosk, rehearsed timings, .pptx advance) */
  advance?: number;
  /** the flow in the presenter: `click` (→ plays it step by step before the next slide) or `auto` (it loops on its own) */
  flow?: 'click' | 'auto';
  /** the guided tour: on (`{}`), its own stops, the dwell per stop, whether it starts on its own */
  tour?: { stops?: TourStop[]; ms?: number; autoplay?: boolean };
}

/** What a note is about; picks its colour, its glyph and its tag in the panel. */
export type NoteKind =
  | 'info' | 'warning' | 'risk' | 'security' | 'cost'
  | 'sla' | 'owner' | 'version' | 'todo' | 'decision';

/** What a note is attached to. `group` is a frame (a node of a container kind). */
export interface NoteAnchor {
  type: 'node' | 'edge' | 'group' | 'page';
  /** the node / edge / frame id; absent for `page` */
  id?: ID;
}

export interface DNote {
  id: ID;
  anchor: NoteAnchor;
  kind: NoteKind;
  /** one-line heading; absent = the anchor's own label is used */
  title?: string;
  /**
   * Multi-line rich text: `**bold**`, `*italic*`, `` `code` ``, `[text](url)`;
   * a line starting `- ` or `* ` is a bullet, `1. ` a numbered item.
   */
  body?: string;
  /** a short chip drawn beside the marker on the anchor, e.g. "$1.2k/mo", "99.95 %" */
  badge?: string;
  /** a glyph name (`NOTE_GLYPHS`) or one or two characters; absent = the kind's glyph */
  icon?: string;
  /** the marker's number; absent = the next free number in document order */
  number?: number;
  /**
   * `shape`: the note is drawn by its anchor, a note shape in the drawing (a
   * Mermaid sequence `Note`, a class-diagram `note for`), so it gets no marker
   * and no panel entry — it is still listed and edited as a note. Absent =
   * marker plus panel entry.
   */
  display?: 'marker' | 'shape';
  /** preferred corner on a node/frame anchor for the numbered marker */
  markerCorner?: 'auto' | 'tr' | 'tl' | 'br' | 'bl';
}

export interface NotesPanelOptions {
  /** where the panel goes: beside/above/under the drawing, custom (dragged), or auto */
  side?: 'auto' | 'right' | 'left' | 'top' | 'bottom' | 'custom';
  /** alignment of the panel along the chosen margin */
  align?: 'start' | 'center' | 'end';
  /** custom canvas x/y when `side === 'custom'` */
  x?: number;
  y?: number;
  /** leader lines from marker to entry: only where clean (default), all, or none */
  leaders?: 'auto' | 'all' | 'none';
  /** markers only — no panel (the notes stay in the document and the editor) */
  hidden?: boolean;
}

/**
 * Auto page-sizing state, stored on the document because the size it returns
 * to has to survive a save.
 *
 * `base` is the page the user last chose by hand (the document's "natural"
 * size). The page grows past it to keep content on the sheet and shrinks back
 * to it — never below it, and never below the content.
 */
export interface AutoPage {
  on: boolean;
  baseW: number;
  baseH: number;
}

/**
 * A title bar's colour: a gradient with an optional middle stop, plus an
 * optional explicit title ink (omitted = derived from the gradient by
 * `branding/titleBar.ts`, which is also where every rule about it lives).
 */
export interface TitleBarPaint {
  from: string;
  to: string;
  /** the 46% stop; omitted means "blend `from` into `to`" */
  mid?: string;
  /** explicit title colour; omitted means "derive a readable one" */
  ink?: string;
}

/**
 * A named style in the document's style library. The style itself lives in
 * `Doc.theme.node` / `Doc.theme.edge` under `key`; this only carries the
 * human-facing name and which table it belongs to. Stored in `Doc.meta.namedStyles`.
 */
export interface NamedStyleEntry {
  key: string;
  name: string;
  target: 'node' | 'edge';
}

export interface PageEntry {
  id: ID;
  name: string;
  doc: Doc;
}

export interface DiagramFile {
  id: ID;
  version: 2;
  title: string;
  pages: PageEntry[];
  activePageId?: ID;
  meta?: Record<string, unknown>;
}

// ───────────────────────────────────────────────────────── editor state
export type Tool =
  | 'select' | 'pan' | 'connect' | 'text'
  | 'shape'                       // place the shape in pendingShape
  | 'freehand' | 'eraser';

export interface Selection { nodes: ID[]; edges: ID[] }

export interface Viewport { x: number; y: number; zoom: number }

/** live drag feedback */
export interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number; kind: 'align' | 'spacing' | 'grid'; label?: string }

/** A live drag of an existing edge endpoint onto a new target. */
export interface EndpointDraft {
  edge: ID;
  end: 'from' | 'to';
  to: Vec;
  overNode?: ID;
  overPort?: PortSide;
}

/** One draggable straight run of an orthogonal route. */
export interface Segment {
  /** index of the first of the two points bounding this run */
  index: number;
  axis: 'h' | 'v';
  a: Vec;
  b: Vec;
  mid: Vec;
  /** false when moving it would detach a node anchor */
  movable: boolean;
}

export interface ConnectDraft {
  fromNode: ID;
  fromPort: PortSide;
  to: Vec;
  /** node currently hovered as a drop target */
  overNode?: ID;
  overPort?: PortSide;
}

export interface Suggestion {
  id: string;
  kind: 'connect' | 'node' | 'relabel' | 'layout' | 'issue';
  title: string;
  detail?: string;
  score: number;
  apply: () => void;
}

// ───────────────────────────────────────────────────────── helpers
export const rectOf = (n: DNode): Rect => ({ x: n.x, y: n.y, w: n.w, h: n.h });
export const centerOf = (n: DNode): Vec => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });

/**
 * Absolute coordinates of a port on a node — on the shape's **real outline**,
 * not its bounding box. See `engine/anchors.ts`: a diamond's `ne` port sits on
 * the middle of its north-east face, a triangle's `e` port on the hypotenuse.
 * Rotation is applied, so this is a document-space point.
 */
export function portPoint(n: DNode, side: PortSide): Vec {
  return anchorAt(n, side).p;
}

/**
 * Port point *and* the outline's outward normal there, in one call — the
 * normal is diagonal on a diamond's faces, so nothing that needs a take-off
 * direction should be deriving it from the side name alone.
 */
export function portAnchor(n: DNode, side: PortSide, t = 0): Anchor {
  return anchorAt(n, side, t);
}

/**
 * Outward normal for a port on an axis-aligned box.
 *
 * Kept because the orthogonal router needs an axis-aligned take-off; for the
 * shape's true normal use `portAnchor()` / `anchorNormal()`.
 */
export function portNormal(side: PortSide): Vec {
  switch (side) {
    case 'n':  return { x: 0, y: -1 };
    case 's':  return { x: 0, y: 1 };
    case 'w':  return { x: -1, y: 0 };
    case 'e':  return { x: 1, y: 0 };
    case 'nw': return { x: -0.7071, y: -0.7071 };
    case 'ne': return { x: 0.7071, y: -0.7071 };
    case 'sw': return { x: -0.7071, y: 0.7071 };
    case 'se': return { x: 0.7071, y: 0.7071 };
  }
}

/** Which side of `a` best faces `b`. Used for floating edge ends. */
export function bestSide(a: Rect | DNode, b: Vec): PortSide {
  return bestSideOf(a as DNode, b);
}

/**
 * A new id.
 *
 * With `scope` — the document the element will live in — the id is
 * deterministic and unique in that document (`engine/ids.ts`): this is how
 * every shape, connector, group and layer must be named, because layout and
 * routing break ties by id and a random name made the same edits lay out
 * differently run to run. Without a scope the id is random; that is only for
 * identities that must be unique *across* documents (document, file and page
 * ids), never for elements inside one.
 */
export const uid = (p = 'n', scope?: IdScope | null): ID =>
  scope ? mintId(scope, p) : p + '_' + Math.random().toString(36).slice(2, 9);

// ───────────────────────────────────────────── transforms & grouping (additive)

/**
 * What happens to a container's children when the container is deleted.
 *   promote — children survive, their `parent` is cleared (default)
 *   subtree — the container and everything under it goes
 */
export type DeleteContainerMode = 'promote' | 'subtree';

/** Live feedback while a rotate gesture is running. */
export interface RotateDraft {
  /** nodes being rotated */
  nodes: ID[];
  /** pivot in document coordinates */
  centre: Vec;
  /** current absolute angle of the handle, degrees */
  angle: number;
  /** change applied so far, degrees */
  delta: number;
  snapped: boolean;
}
