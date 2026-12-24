/**
 * The typed document-operation vocabulary the AI layer speaks.
 *
 * These are deliberately the *same* operations the MCP server
 * (`mcp-diagram-server`, `apply_batch`) exposes to other agents: same names,
 * same argument shapes. A plan produced here can be replayed there and vice
 * versa. Nothing in this file imports React, zustand or the editor store —
 * it is pure data in, pure data out, so it unit-tests from `node:test`.
 *
 * A *plan* is an ordered list of ops. Ops may forward-declare ids: an
 * `add_node` / `connect` / `group_nodes` may carry an `id` alias ("n1"), and
 * later ops in the same plan may reference it. `applyPlan` rewrites aliases to
 * real document ids at apply time.
 */
import { SAMPLE_CHART, chartFromCsv, normalizeChartSpec } from '../chart/data.ts';
import { chartTypeOf } from '../chart/format.ts';
import { chartNode, chartSize } from '../chart/doc.ts';
import type { ChartSpec } from '../chart/types.ts';
import type {
  BadgePosition, BadgeShape, BadgeStyle, Doc, DEdge, DNode, DNote, EdgeRouting, EdgeStyle, ID, NodeStyle, PortSide, ShapeKind, Vec,
} from '../engine/types';
import { defaultSize, SHAPES } from '../engine/shapes.ts';
import { EDGE_KEYS } from '../engine/theme.ts';
import { resolveIcon } from '../dsl/icons.ts';
import { findIconsOffline } from './iconSearch.ts';
import { serviceTileKind } from './services.ts';
import { builderPlan, docToOps, clearOffset } from './builders.ts';
import type { DslMode } from '../dsl/vocab.ts';
import { mermaidToDoc } from '../io/mermaid.ts';
import { critiqueDoc, allFixOps } from './critique.ts';
import {
  erdEntitySize, erdEntityStyle,
} from '../stencils/erd.ts';
import { CARDINALITIES, cardinalityById, cardinalityPatch } from '../stencils/erdRelations.ts';
import { tableFromRows, tableSize, readTable, withCell, TABLE_META } from '../stencils/table.ts';
import { readData, setProp, deleteProp, setBadge, toMeta, badgeText, guessType } from '../data/props.ts';
import { cleanNote, isFrameNode } from '../notes/model.ts';
import { idMinter } from '../engine/ids.ts';
import {
  readRules, applyRules, nextRuleId, RULE_OPS, RULES_META, type FormatRule, type RuleOp,
} from '../data/rules.ts';

// ───────────────────────────────────────────────── op types
export interface AddNodeArgs {
  /** plan-local alias later ops can reference */
  id?: string;
  kind: ShapeKind;
  text: string;
  body?: string;
  x?: number; y?: number; w?: number; h?: number;
  styleKey?: string;
  badge?: string;
  parent?: string;
  /**
   * An icon word from the bundled catalogue ("aws-lambda", "postgres", …),
   * resolved to an inline SVG at apply time. This is what lets the rule-based
   * cloud builder produce a diagram that actually looks like the platform it
   * describes, rather than a wall of identical boxes.
   */
  icon?: string;
  /**
   * A full style patch applied at creation (merged over the kind's default).
   * Internal ops that assemble a node family in one call — `build_erd`'s
   * entities need `bodyColor:'none'` so the shared label renderer hands the
   * attribute list to the stencil instead of double-drawing it — set this
   * instead of a second `update_node` round trip.
   */
  style?: NodeStyle;
}
export interface UpdateNodeArgs {
  id: string;
  kind?: ShapeKind;
  text?: string;
  body?: string;
  x?: number; y?: number; w?: number; h?: number;
  styleKey?: string;
  badge?: string | null;
  badgeStyle?: BadgeStyle;
  style?: NodeStyle;
  /**
   * Swap the picture on a node that already exists — the same icon word
   * `add_node` takes. Without this an agent can only ever draw the right icon
   * at creation time: asked to correct one, its only move is delete-and-re-add,
   * which drops the node's connectors, position, size and group. (The person
   * doing it by hand had the same problem; the icon panel's replace banner is
   * the other half of the fix.)
   */
  icon?: string;
  /** chart nodes: a patch over the node's chart spec (`data` replaces, the rest merges) */
  chart?: Partial<ChartSpec>;
}
export interface ConnectArgs {
  id?: string;
  from: string;
  to: string;
  fromPort?: PortSide;
  toPort?: PortSide;
  label?: string;
  styleKey?: string;
  routing?: EdgeRouting;
  /**
   * Points the connector passes through. A sequence message is the case that
   * needs them: its two points ARE its row on the lifelines, and without them
   * every message is drawn at the lifelines' mid-height — all on one line.
   */
  waypoints?: Vec[];
}
export interface UpdateEdgeArgs {
  id: string;
  label?: string;
  styleKey?: string;
  routing?: EdgeRouting;
  from?: string;
  to?: string;
  style?: EdgeStyle;
}
/**
 * Arguments for `auto_layout`.
 *
 * Every field is optional and an empty `{}` still means "tidy the whole
 * diagram, you choose how" - the call shape the copilot, the critique pass and
 * the MCP server have always used stays valid. What is new is that a caller who
 * *does* know what it wants can say so.
 */
export interface AutoLayoutArgs {
  /** 'auto' (default) picks from the graph's shape */
  algorithm?: LayoutAlgorithmName;
  direction?: LayoutDirection;
  /** gap between two shapes in the same rank */
  nodeGap?: number;
  /** gap between two ranks */
  rankGap?: number;
  /** keep the alignment, flow and spacing the drawing already has */
  preserveIntent?: boolean;
  /** locked shapes stay exactly where they are */
  respectLocks?: boolean;
  /** lay each container's contents out on its own, then fit the container */
  containerAware?: boolean;
  /** limit the run to these shapes (and their container contents) */
  ids?: string[];
}

export type LayoutAlgorithmName =
  | 'auto' | 'layered' | 'tree' | 'force' | 'radial'
  | 'circular' | 'grid' | 'orthogonal' | 'swimlane' | 'timeline';
export type LayoutDirection = 'down' | 'up' | 'right' | 'left';

export const LAYOUT_ALGORITHM_NAMES: LayoutAlgorithmName[] = [
  'auto', 'layered', 'tree', 'force', 'radial', 'circular', 'grid', 'orthogonal', 'swimlane', 'timeline',
];
export const LAYOUT_DIRECTIONS: LayoutDirection[] = ['down', 'up', 'right', 'left'];

export type AlignMode = 'left' | 'right' | 'top' | 'bottom' | 'centerH' | 'centerV';
export type ContainerKind = 'group' | 'lane' | 'plane' | 'fragment';

/**
 * One whole diagram family, drawn with no model: the same deterministic
 * pipeline `builders.ts` has always used as the copilot's text-box fallback
 * (`classifyInstruction` → DSL → `codeToDoc` → ops), now callable as an
 * explicit intent a connected model can choose mid-plan rather than only
 * reaching it when its own raw `add_node`/`connect` attempt fails. Covers
 * cloud architecture (real vendor icon tiles via the same `cloudTile` stencil),
 * architecture prose ("the API calls DynamoDB and publishes to SNS"), a
 * described ERD, a flowchart or a sequence diagram.
 */
export interface DiagramFromTextArgs {
  text: string;
  /** force a family instead of letting the sentence classify itself */
  mode?: DslMode;
}

/** One ERD entity, as `build_erd` takes it. */
export interface ErdEntitySpec {
  /** plan-local alias relationships below reference; defaults to the name */
  id?: string;
  name: string;
  weak?: boolean;
  /** attribute lines, e.g. "PK id: uuid", "FK order_id: uuid", "email: text" */
  attributes?: string[];
}
/** One relationship, crow's-foot cardinality at both ends in one preset. */
export interface ErdRelationshipSpec {
  from: string;
  to: string;
  /** one of the six presets in `stencils/erdRelations.ts`; default "1-n" */
  cardinality?: string;
  label?: string;
}
export interface BuildErdArgs {
  entities: ErdEntitySpec[];
  relationships?: ErdRelationshipSpec[];
}

export interface BuildTableArgs {
  id?: string;
  rows: string[][];
  header?: boolean;
  text?: string;
  x?: number; y?: number;
  parent?: string;
}
/** A data chart (`src/chart`): one node drawn by ECharts. */
export interface AddChartArgs {
  id?: string;
  /** the chart spec: type, data, title, palette, toggles */
  chart: ChartSpec;
  x?: number; y?: number; w?: number; h?: number;
  parent?: string;
}
export interface SetTableCellArgs {
  id: string;
  row: number;
  col: number;
  value: string;
}

export interface SetNodeDataArgs {
  id: string;
  /** property name → value; type is guessed the same way the CSV importer guesses it */
  data?: Record<string, string | number | boolean>;
  /** property names to remove */
  clear?: string[];
  /** which property (already set) draws as the shape's badge chip; null turns it off */
  badge?: string | null;
}

/** A format rule as `apply_format_rules` takes it — `FormatRule` minus the id, which is generated. */
export type FormatRuleSpec = Omit<FormatRule, 'id'> & { id?: string };
export interface ApplyFormatRulesArgs {
  /** replaces the document's rule set; omitted re-applies whatever is already stored */
  rules?: FormatRuleSpec[];
}

export interface ImportMermaidArgs {
  text: string;
  /** lay the parsed flowchart out this way regardless of what it declares */
  direction?: 'LR' | 'TD';
}

export interface ApplyCritiqueFixArgs {
  /** apply only the findings for this rule id (see `critique.ts`); omit with `all` */
  rule?: string;
  /** apply every fixable finding — the default when neither field is given */
  all?: boolean;
}

export type Op =
  | { op: 'add_node'; args: AddNodeArgs }
  | { op: 'update_node'; args: UpdateNodeArgs }
  | { op: 'delete_nodes'; args: { ids: string[] } }
  | { op: 'morph_node'; args: { id: string; kind: ShapeKind } }
  | { op: 'connect'; args: ConnectArgs }
  | { op: 'update_edge'; args: UpdateEdgeArgs }
  | { op: 'delete_edges'; args: { ids: string[] } }
  | { op: 'set_parent'; args: { ids: string[]; parent: string | null } }
  | { op: 'group_nodes'; args: { id?: string; ids: string[]; kind?: ContainerKind; text?: string; padding?: number } }
  | { op: 'align_nodes'; args: { ids: string[]; mode: AlignMode } }
  | { op: 'distribute_nodes'; args: { ids: string[]; axis: 'x' | 'y' } }
  | { op: 'style_nodes'; args: { ids: string[]; styleKey?: string; style?: NodeStyle } }
  | { op: 'style_edges'; args: { ids: string[]; styleKey?: string; style?: EdgeStyle } }
  | { op: 'auto_layout'; args: AutoLayoutArgs }
  | { op: 'diagram_from_text'; args: DiagramFromTextArgs }
  | { op: 'build_erd'; args: BuildErdArgs }
  | { op: 'build_table'; args: BuildTableArgs }
  | { op: 'add_chart'; args: AddChartArgs }
  | { op: 'set_table_cell'; args: SetTableCellArgs }
  | { op: 'set_node_data'; args: SetNodeDataArgs }
  | { op: 'apply_format_rules'; args: ApplyFormatRulesArgs }
  | { op: 'import_mermaid'; args: ImportMermaidArgs }
  | { op: 'apply_critique_fix'; args: ApplyCritiqueFixArgs }
  | { op: 'add_notes'; args: AddNotesArgs }
  | { op: 'set_flow'; args: SetFlowArgs }
  | { op: 'set_document_info'; args: SetDocumentInfoArgs };

/** Detailed notes and badges, anchored to a shape, a connector or the page (`Doc.notes`). */
export interface AddNotesArgs {
  notes: { anchor: { type: 'node' | 'edge' | 'page'; id?: string }; kind?: string; title?: string; body?: string; badge?: string }[];
}
/**
 * The order a request travels: what the animated flow, the interactive tour
 * and the exported walkthrough follow. Each step is an edge id, "A->B" (the
 * connector from A to B), or a node id (the connector from the previous step's
 * node). Steps share a stage when given as one "A->B|A->C" string.
 */
export interface SetFlowArgs { steps: string[]; mode?: 'sequential' | 'simultaneous'; style?: 'comet' | 'dash' | 'pulse' | 'packets' }
export interface SetDocumentInfoArgs { title?: string; kicker?: string; badge?: string; note?: string; banner?: boolean }

export type OpName = Op['op'];

export const OP_NAMES: OpName[] = [
  'add_node', 'update_node', 'delete_nodes', 'morph_node',
  'connect', 'update_edge', 'delete_edges',
  'set_parent', 'group_nodes', 'align_nodes', 'distribute_nodes',
  'style_nodes', 'style_edges', 'auto_layout',
  'diagram_from_text', 'build_erd', 'build_table', 'add_chart', 'set_table_cell',
  'set_node_data', 'apply_format_rules', 'import_mermaid', 'apply_critique_fix',
  'add_notes', 'set_flow', 'set_document_info',
];

/**
 * Op names as models actually write them.
 *
 * Measured against a 23-reply corpus (`tests/planCorpus.mjs`): before this
 * table, 10 of the 20 replies that deserved to be accepted were thrown out
 * whole, and five of those failures were nothing but the name — `addNode`,
 * `create_node`, `add_edge`, `link`, `delete_node`, `group`. A model that
 * knows exactly which operation it wants and spells it in its own dialect was
 * being told "unknown op" and sent to the rule-based planner.
 *
 * Keys are the *canonical* form: lower-cased with every non-alphanumeric
 * character removed, so `add_node`, `addNode`, `Add-Node` and `ADDNODE` all
 * arrive here as `addnode`. The value is the one real op name.
 *
 * This is forgiveness about *spelling only*. Nothing here maps a name onto an
 * op with different consequences: there is no entry turning a vague word into
 * `delete_nodes`, because guessing a delete is how a model's typo eats
 * someone's diagram.
 */
const OP_ALIASES: Record<string, OpName> = {
  // add_node
  addnode: 'add_node', createnode: 'add_node', newnode: 'add_node',
  addshape: 'add_node', createshape: 'add_node', newshape: 'add_node',
  addbox: 'add_node', addnodes: 'add_node', node: 'add_node', insertnode: 'add_node',
  // update_node
  updatenode: 'update_node', editnode: 'update_node', setnode: 'update_node',
  modifynode: 'update_node', changenode: 'update_node', updateshape: 'update_node',
  renamenode: 'update_node', updatenodes: 'update_node',
  // delete_nodes — only exact synonyms of "delete", never an inferred one
  deletenodes: 'delete_nodes', deletenode: 'delete_nodes',
  removenode: 'delete_nodes', removenodes: 'delete_nodes',
  deleteshape: 'delete_nodes', removeshape: 'delete_nodes',
  // morph_node
  morphnode: 'morph_node', changekind: 'morph_node', changeshape: 'morph_node',
  setkind: 'morph_node', morphshape: 'morph_node',
  // connect
  connect: 'connect', connectnodes: 'connect', addedge: 'connect', createedge: 'connect',
  newedge: 'connect', edge: 'connect', link: 'connect', linknodes: 'connect',
  addlink: 'connect', addconnector: 'connect', addconnection: 'connect',
  connectshapes: 'connect', addarrow: 'connect', arrow: 'connect', addedges: 'connect',
  // update_edge
  updateedge: 'update_edge', editedge: 'update_edge', setedge: 'update_edge',
  updateconnector: 'update_edge', updatelink: 'update_edge', labeledge: 'update_edge',
  // delete_edges
  deleteedges: 'delete_edges', deleteedge: 'delete_edges',
  removeedge: 'delete_edges', removeedges: 'delete_edges',
  deleteconnector: 'delete_edges', deletelink: 'delete_edges',
  // set_parent
  setparent: 'set_parent', reparent: 'set_parent', moveinto: 'set_parent',
  addtogroup: 'set_parent', setcontainer: 'set_parent',
  // group_nodes
  groupnodes: 'group_nodes', group: 'group_nodes', addgroup: 'group_nodes',
  creategroup: 'group_nodes', creategroupnodes: 'group_nodes', addcontainer: 'group_nodes',
  createcontainer: 'group_nodes', addlane: 'group_nodes', addswimlane: 'group_nodes',
  // align / distribute
  alignnodes: 'align_nodes', align: 'align_nodes', alignshapes: 'align_nodes',
  distributenodes: 'distribute_nodes', distribute: 'distribute_nodes',
  spacenodes: 'distribute_nodes', spaceevenly: 'distribute_nodes',
  // style
  stylenodes: 'style_nodes', stylenode: 'style_nodes', setstyle: 'style_nodes',
  formatnodes: 'style_nodes', stylesShapes: 'style_nodes', styleshapes: 'style_nodes',
  styleedges: 'style_edges', styleedge: 'style_edges', formatedges: 'style_edges',
  // auto_layout
  autolayout: 'auto_layout', layout: 'auto_layout', arrange: 'auto_layout',
  tidy: 'auto_layout', relayout: 'auto_layout', autoarrange: 'auto_layout',
  applylayout: 'auto_layout', layoutnodes: 'auto_layout',
  // diagram_from_text
  diagramfromtext: 'diagram_from_text', drawdiagram: 'diagram_from_text',
  builddiagram: 'diagram_from_text', buildcloudarchitecture: 'diagram_from_text',
  buildarchitecture: 'diagram_from_text', drawarchitecture: 'diagram_from_text',
  architecturefromprose: 'diagram_from_text', drawfromtext: 'diagram_from_text',
  // build_erd
  builderd: 'build_erd', createerd: 'build_erd', adderdentity: 'build_erd',
  builddatamodel: 'build_erd',
  // build_table / set_table_cell
  buildtable: 'build_table', addtable: 'build_table', createtable: 'build_table',
  settablecell: 'set_table_cell', updatetablecell: 'set_table_cell',
  // add_chart
  addchart: 'add_chart', createchart: 'add_chart', buildchart: 'add_chart', chart: 'add_chart',
  addgraph: 'add_chart', plot: 'add_chart', addplot: 'add_chart', newchart: 'add_chart',
  // add_notes / set_flow / set_document_info
  addnote: 'add_notes', addnotes: 'add_notes', note: 'add_notes', notes: 'add_notes', annotate: 'add_notes',
  setflow: 'set_flow', flow: 'set_flow', animateflow: 'set_flow', story: 'set_flow', setstory: 'set_flow',
  setdocumentinfo: 'set_document_info', settitle: 'set_document_info', title: 'set_document_info', setdocinfo: 'set_document_info',
  // set_node_data
  setnodedata: 'set_node_data', setshapedata: 'set_node_data', setdata: 'set_node_data',
  // apply_format_rules
  applyformatrules: 'apply_format_rules', addformatrule: 'apply_format_rules',
  formatrules: 'apply_format_rules',
  // import_mermaid
  importmermaid: 'import_mermaid', mermaidimport: 'import_mermaid', pastemermaid: 'import_mermaid',
  // apply_critique_fix
  applycritiquefix: 'apply_critique_fix', fixcritique: 'apply_critique_fix',
  applyfixes: 'apply_critique_fix', fixissues: 'apply_critique_fix',
};

/** `Add-Node` / `addNode` / `ADD_NODE` → `addnode`. */
const canonical = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Resolve a model's op name to one of `OP_NAMES`, or undefined if we genuinely
 * do not know what it meant. Returns the alias it went through so the caller
 * can say so in a warning — a silently renamed op is a lie about what ran.
 */
export function resolveOpName(raw: string): { name: OpName; renamed: boolean } | undefined {
  const key = canonical(raw);
  const exact = (OP_NAMES as string[]).find((n) => canonical(n) === key);
  if (exact) return { name: exact as OpName, renamed: exact !== raw };
  const alias = OP_ALIASES[key];
  return alias ? { name: alias, renamed: true } : undefined;
}

/**
 * Everyday shape words → the kinds this editor actually draws.
 *
 * Models write flowchart English ("rectangle", "diamond", "cylinder"), not the
 * schema's vocabulary. Measured: `kind:"oval"` alone failed a seven-op Gemini
 * plan outright. Only unambiguous pairs are listed — "terminator" is absent
 * because it means `start` at the top of a chart and `end` at the bottom, and
 * a guess there draws the wrong thing. Anything unlisted falls back to
 * `process` with a warning, which is a box the user can see and correct,
 * rather than a rejected plan they cannot.
 */
const KIND_ALIASES: Record<string, ShapeKind> = {
  rectangle: 'process', box: 'process', square: 'process', task: 'process',
  step: 'process', activity: 'process', action: 'process', operation: 'process',
  subprocess: 'process', predefinedprocess: 'process', service: 'process',
  diamond: 'decision', condition: 'decision', conditional: 'decision',
  choice: 'decision', branch: 'decision', ifelse: 'decision', rhombus: 'decision',
  cylinder: 'database', db: 'database', datastore: 'database', datebase: 'database',
  disk: 'database', storage: 'store', bucket: 'store',
  oval: 'ellipse', circle: 'ellipse', round: 'ellipse', rounded: 'ellipse',
  stadium: 'ellipse', pill: 'ellipse',
  parallelogram: 'data', input: 'data', output: 'data', inputoutput: 'data', io: 'data',
  comment: 'note', annotation: 'note', callout: 'note',
  user: 'person', customer: 'person', client: 'person',
  container: 'group', boundary: 'group', frame: 'group', box3d: 'group',
  swimlane: 'lane', pool: 'lane',
  topic: 'queue', stream: 'queue', channel: 'queue',
  api: 'component', module: 'component', microservice: 'component',
  begin: 'start', entry: 'start', finish: 'end', exit: 'end',
};

/** A shape kind, or a best-effort alias for one. */
export function resolveKind(v: unknown): ShapeKind | undefined {
  if (typeof v !== 'string') return undefined;
  const raw = v.trim();
  if (!raw) return undefined;
  if (isKind(raw)) return raw;
  const key = canonical(raw);
  const exactCase = (Object.keys(SHAPES) as ShapeKind[]).find((k) => canonical(k) === key);
  if (exactCase) return exactCase;
  return KIND_ALIASES[key];
}

/**
 * Find the operation list anywhere a model plausibly put it.
 *
 * Measured: two of the twenty-three corpus replies were rejected before a
 * single op was read, because the array sat under `"plan"` or `"actions"`
 * rather than `"ops"`. The reply was perfect JSON describing a perfect plan.
 */
const LIST_KEYS = ['ops', 'operations', 'actions', 'edits', 'commands', 'steps', 'changes', 'plan', 'result', 'diagram', 'data'];

export function planList(raw: unknown, depth = 0): unknown[] | undefined {
  if (Array.isArray(raw)) return raw;
  if (!isRec(raw) || depth > 3) return undefined;
  // a single op sent without an array around it
  if (typeof raw.op === 'string' || typeof raw.operation === 'string') return [raw];
  for (const key of LIST_KEYS) {
    const v = raw[key];
    if (v === undefined) continue;
    const got = planList(v, depth + 1);
    if (got?.length) return got;
  }
  return undefined;
}

const ALIGN_MODES: AlignMode[] = ['left', 'right', 'top', 'bottom', 'centerH', 'centerV'];

/** `centerh`, `center_h`, `horizontal-center`, `middle` → an AlignMode. */
const ALIGN_ALIASES: Record<string, AlignMode> = {
  centerh: 'centerH', horizontalcenter: 'centerH', centerhorizontal: 'centerH',
  centerx: 'centerH', hcenter: 'centerH', center: 'centerH', middle: 'centerH',
  centerv: 'centerV', verticalcenter: 'centerV', centervertical: 'centerV',
  centery: 'centerV', vcenter: 'centerV',
  start: 'left', end: 'right', begin: 'left',
};
const alignMode = (v: unknown): AlignMode | undefined => {
  if (typeof v !== 'string') return undefined;
  const key = v.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const exact = ALIGN_MODES.find((m) => m.toLowerCase() === key);
  return exact ?? ALIGN_ALIASES[key];
};
const CONTAINER_KINDS: ContainerKind[] = ['group', 'lane', 'plane', 'fragment'];
const ROUTINGS: EdgeRouting[] = ['orthogonal', 'straight', 'curved', 'elbow'];
const PORTS: PortSide[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

const BADGE_POSITIONS: BadgePosition[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const BADGE_SHAPES: BadgeShape[] = ['auto', 'circle', 'pill'];

/** The op schema, rendered for a model prompt. Kept next to the types on purpose. */
export const OPS_SCHEMA_PROMPT = `Each operation is {"op":<name>,"args":{...}}. Allowed ops:
add_node       {id?, kind, text, body?, x?, y?, w?, h?, styleKey?, badge?, parent?, icon?}
               "icon" is the picture on the shape ("aws-s3", "azure-functions", "postgres", "kubernetes").
               "styleKey" is NOT for icons: it names a theme style and a service name there is not one.
update_node    {id, kind?, text?, body?, x?, y?, w?, h?, styleKey?, badge?: string|null, badgeStyle?: {color?, textColor?, position?, shape?, scale?}}
delete_nodes   {ids:[...]}
morph_node     {id, kind}
connect        {id?, from, to, label?, styleKey?, routing?, fromPort?, toPort?}
update_edge    {id, label?, styleKey?, routing?, from?, to?}
delete_edges   {ids:[...]}
set_parent     {ids:[...], parent}
group_nodes    {id?, ids:[...], kind?, text?, padding?}
align_nodes    {ids:[...], mode:"left|right|top|bottom|centerH|centerV"}
distribute_nodes {ids:[...], axis:"x|y"}
style_nodes    {ids:[...], styleKey?}
style_edges    {ids:[...], styleKey?}
auto_layout    {algorithm?:"auto|layered|tree|force|radial|circular|grid|orthogonal|swimlane|timeline", direction?:"down|up|right|left", nodeGap?, rankGap?, preserveIntent?, respectLocks?, containerAware?, ids?:[...]}
               every field is optional; {} means "tidy the whole diagram, you choose how"
diagram_from_text {text, mode?:"cloud|erd|flowchart|sequence"}
               draws a whole family with no further ops of your own: a cloud architecture with
               real vendor icon tiles, an ERD, a flowchart or a sequence diagram, from a sentence
               or a short brief. "text" can also state how named services talk to each other
               ("the API calls DynamoDB and publishes to SNS") and that is drawn as stated. Omit
               "mode" to let the sentence classify itself; give it to force a family.
build_erd      {entities:[{id?, name, weak?, attributes?:["PK id: uuid","email: text",...]}],
                relationships?:[{from, to, cardinality?:"1-1|1-n|n-m|0-1|0-n|1-1n", label?}]}
               a whole entity-relationship diagram from named entities and their relationships.
               "from"/"to" reference an entity's "id" (or its "name" when no id was given).
build_table    {id?, rows:[["Col A","Col B"],["1","2"]], header?, text?, x?, y?, parent?}
set_table_cell {id, row, col, value} — id must already be a table (from build_table)
add_chart      {id?, chart:{type?:"bar|line|area|pie|donut|scatter|radar|funnel|gauge|heatmap|treemap|sankey|sunburst|candlestick|waterfall|combo|lollipop|slope|bullet|kpi",
                data:{categories:[...], series:[{name, values:[...]}]} | {rows:[["Month","Sales"],["Jan",12]]} | {links:[{source,target,value}]} | {tree:[...]} | {value, min, max, target},
                title?, unit?, preset?:"clean|bold|editorial|minimal", palette?:"theme|brand|vivid|spectrum|cool|warm|mono", stacked?:true|"percent", horizontal?, legend?, labels?,
                annotations?:[{kind:"target|average|max|min|point|band|callout", value?, at?, label?}],
                animation?:{entry?:"grow|draw|sweep|fade|rise", duration?:"fast|normal|slow", easing?, stagger?:"points|series|none", story?:"series|points", captions?}|false}, x?, y?, w?, h?, parent?}
               a data chart drawn by ECharts. update_node {id, chart:{...}} changes one (data replaces, the rest merges).
set_node_data  {id, data?:{Owner:"Ops", Cost:42}, clear?:["Owner"], badge?:"Owner"|null}
               typed facts on a shape ("shape data"); "badge" names which one draws as the chip.
apply_format_rules {rules?:[{prop, op:"eq|ne|gt|gte|lt|lte|contains|startsWith|endsWith|empty|notEmpty|isTrue|isFalse|before|after", value?, style:{fill?,stroke?,...}, kind?, name?, enabled?}]}
               colours shapes by their set_node_data facts. Omit "rules" to re-apply whatever the
               document already has stored; give it to replace the document's rule set.
import_mermaid {text, direction?:"LR|TD"}
               parses Mermaid source and merges it into the current diagram as new shapes.
add_notes      {notes:[{id?:"<node or edge id>", kind?:"info|security|cost|risk|decision|todo", title?, body?, badge?}]}
               detailed notes: a numbered marker on the shape plus an entry in the side panel; "badge"
               is a short chip (≤14 chars) like "99.95%" or "$1.2k/mo". No id = a note about the page.
set_flow       {steps:["client->api","api->db"], mode?:"sequential|simultaneous", style?:"comet|pulse|dash|packets"}
               the order a request travels, for the animated flow and the step-by-step tour. A step
               is an edge id, "A->B", or a node id (continues from the previous step's node);
               "A->B|A->C" puts two connectors on the same step.
set_document_info {title?, kicker?, badge?, note?, banner?}
               the page header: title, the small line above it, a classification chip, a footnote.
apply_critique_fix {rule?, all?}
               runs the rule-based quality checks and applies their mechanical fixes: "all" (the
               default when neither field is given) applies every fixable finding, "rule" applies
               only the findings for that rule id.
"id" on add_node/connect/group_nodes/build_table declares a NEW plan-local id later ops may reference.
Every other id must already exist in the document, or be declared earlier in the same plan.`;

/**
 * The score below which an offline icon hit is *not* trusted to stand for a
 * word the model wrote in some other field.
 *
 * `findIconsOffline` scores its tiers: a genuine vendor mark fetched this
 * session is 1000, a bundled AWS/Azure/GCP service mark 950 (800 for a vendor
 * badge tile), a curated alias 900, and a loose keyword match over the
 * catalogue is at most a few hundred. 800 is therefore exactly the line
 * between "this word *names* an icon in our vocabulary" and "some glyph
 * happened to share a term with it".
 *
 * Measured over the words this matters for. Above the line: `aws-s3`,
 * `aws-lambda`, `aws-dynamodb`, `aws-api-gateway`, `aws-sns`, `aws-sqs`,
 * `aws-kinesis`, `aws-eks`, `aws-rds` all score 950, and so do their bare
 * captions `S3`, `Lambda`, `DynamoDB`, `API Gateway`, `SNS`, `SQS`,
 * `Kinesis`, `EKS`, `RDS`. Below it: `Store` (40), `Store Data` (90),
 * `warning` (100), `box` (40), `process` (18) — every one a word that belongs
 * on an ordinary flowchart box and must never drag a logo onto it. Plain
 * style words (`primary`, `accent`, `rounded-blue`, `danger`, `muted`,
 * `default`) score nothing at all.
 */
export const ICON_WORD_MIN_SCORE = 800;

/**
 * "Is this string the name of an icon we actually hold?" — and if so, the word
 * to store in `add_node.args.icon`.
 *
 * Deliberately `findIconsOffline` and not `resolveIcon`. `resolveIcon` is the
 * *drawing* path and answers for anything vendor-shaped: measured,
 * `resolveIcon('aws-flow-arrow')` returns a confident `cloud:aws-flow-arrow`
 * tile for a word that names no service at all, and `resolveIcon('Store')`
 * returns a database glyph. `findIconsOffline` returns **no hit** for
 * `aws-flow-arrow` and only a score-40 hit for `Store`, so it is the honest
 * gate. The result is checked back through `resolveIcon` because that is what
 * `applyPlan` will call, and an icon word that cannot be drawn is worse than
 * none.
 */
export function iconWordFor(query: string, minScore = ICON_WORD_MIN_SCORE): string | undefined {
  const q = query.trim();
  if (!q) return undefined;
  const hit = findIconsOffline(q, 1)[0];
  if (!hit || hit.score < minScore) return undefined;
  // Prefer the *word* over the catalogue id once the gate has passed. The id
  // draws the same glyph, but `copilotStore`'s mark upgrade and
  // `warmVendorMarks` both key off the vendor word, and a stored
  // `cloud:aws-lambda` is opaque to them: measured, priming a genuine
  // `logos:aws-lambda` changed the applied node's image for the icon word
  // `aws-lambda` and not for `cloud:aws-lambda`.
  if (resolveIcon(q)) return q;
  return resolveIcon(hit.id) ? hit.id : undefined;
}

// ───────────────────────────────────────────────── validation
export interface PlanIssue { path: string; message: string }
export type PlanValidation =
  | { ok: true; ops: Op[]; warnings: PlanIssue[] }
  | { ok: false; errors: PlanIssue[]; warnings: PlanIssue[] };

/** Kinds drawn with no caption: an empty one is not a cut-off reply. */
const CAPTIONLESS = new Set<ShapeKind>(['lifeline', 'activation']);

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

/** A list of `{x, y}` points, or undefined when it is not one. */
const pointList = (v: unknown): Vec[] | undefined => {
  if (!Array.isArray(v) || !v.length) return undefined;
  const out: Vec[] = [];
  for (const p of v) {
    const x = isRec(p) ? num(p.x) : undefined;
    const y = isRec(p) ? num(p.y) : undefined;
    if (x === undefined || y === undefined) return undefined;
    out.push({ x, y });
  }
  return out;
};

const strList = (v: unknown): string[] | undefined => {
  if (typeof v === 'string') return v.split(/[\s,]+/).filter(Boolean);
  if (!Array.isArray(v)) return undefined;
  const out = v.map(str).filter((s): s is string => !!s);
  return out.length ? out : undefined;
};

const isKind = (v: unknown): v is ShapeKind =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(SHAPES, v);

/**
 * Validate a loosely-typed plan (typically parsed model JSON) against a
 * document. Every reference is checked; anything unrecognised is an error, not
 * a silent drop, so the caller can hand the messages back to the model and
 * retry.
 */
export function validatePlan(doc: Doc, raw: unknown): PlanValidation {
  const errors: PlanIssue[] = [];
  const warnings: PlanIssue[] = [];

  const list = planList(raw);
  if (!list) {
    return { ok: false, warnings, errors: [{ path: 'ops', message: 'expected an array of operations, or {"ops":[...]}' }] };
  }
  if (!list.length) {
    return { ok: false, warnings, errors: [{ path: 'ops', message: 'the plan is empty' }] };
  }

  const nodeIds = new Set<string>(Object.keys(doc.nodes));
  const edgeIds = new Set<string>(Object.keys(doc.edges));
  /** ids this document already had — a plan may never re-declare one of these */
  const existingNodeIds = new Set(nodeIds);
  const existingEdgeIds = new Set(edgeIds);

  /**
   * A plan is a batch, not a script.
   *
   * Measured: a seven-op DeepSeek plan that wrote its four `connect`s before
   * its four `add_node`s failed on every single connect — "unknown node id" —
   * even though every id it named was declared three lines further down. Edges
   * first is a completely ordinary way to write a graph. So aliases are
   * collected from the whole list up front, and `nodeRef` accepts an id that is
   * declared *anywhere* in the same plan rather than only above. `applyPlan`
   * already resolves aliases in one pass over the finished op list, so nothing
   * downstream cares about the order they arrived in.
   */
  /** plan-local ids an add_chart declares, so an update_node may set "chart" on them */
  const declaredChart = new Set<string>();
  list.forEach((rawOp) => {
    if (!isRec(rawOp)) return;
    const rawName = str(rawOp.op) ?? str(rawOp.name) ?? str(rawOp.type) ?? str(rawOp.operation);
    const resolved = rawName ? resolveOpName(rawName) : undefined;
    if (!resolved) return;
    const a = isRec(rawOp.args) ? rawOp.args : isRec(rawOp.arguments) ? rawOp.arguments : rawOp;
    const id = str(a.id);
    if (!id) return;
    if (resolved.name === 'add_node' || resolved.name === 'group_nodes' || resolved.name === 'add_chart') {
      if (!existingNodeIds.has(id)) nodeIds.add(id);
      if (resolved.name === 'add_chart') declaredChart.add(id);
    } else if (resolved.name === 'connect') {
      if (!existingEdgeIds.has(id)) edgeIds.add(id);
    }
  });

  const declaredHere = new Set<string>();
  const ops: Op[] = [];

  list.forEach((rawOp, i) => {
    const p = `ops[${i}]`;
    if (!isRec(rawOp)) { errors.push({ path: p, message: 'not an object' }); return; }
    const rawName = str(rawOp.op) ?? str(rawOp.name) ?? str(rawOp.type) ?? str(rawOp.operation);
    if (!rawName) { errors.push({ path: p, message: 'missing "op"' }); return; }
    const resolved = resolveOpName(rawName);
    if (!resolved) {
      errors.push({ path: `${p}.op`, message: `unknown op "${rawName}" — allowed: ${OP_NAMES.join(', ')}` });
      return;
    }
    const name = resolved.name;
    const args = isRec(rawOp.args) ? rawOp.args : isRec(rawOp.arguments) ? rawOp.arguments : rawOp;
    const err = (path: string, message: string): void => { errors.push({ path: `${p}.${path}`, message }); };
    /** a problem the op can recover from: the value is dropped, not the op */
    const warn = (path: string, message: string): void => { warnings.push({ path: `${p}.${path}`, message }); };
    /** the whole op is dropped, but the rest of the plan stands */
    const drop = (path: string, message: string): void => { warnings.push({ path: `${p}.${path}`, message: `${message} — this operation was skipped` }); };
    // A renamed op is never silent: the user is told which of their model's
    // words was read as which real operation.
    if (resolved.renamed) warn('op', `read "${rawName}" as "${name}"`);

    /** an id that must already exist (in the doc or declared earlier) */
    const nodeRef = (v: unknown, path: string): string | undefined => {
      const id = str(v);
      if (!id) { err(path, 'missing node id'); return undefined; }
      if (!nodeIds.has(id)) { err(path, `unknown node id "${id}"`); return undefined; }
      return id;
    };
    const edgeRef = (v: unknown, path: string): string | undefined => {
      const id = str(v);
      if (!id) { err(path, 'missing edge id'); return undefined; }
      if (!edgeIds.has(id)) { err(path, `unknown edge id "${id}"`); return undefined; }
      return id;
    };
    /**
     * A list of node ids.
     *
     * `soft` marks the ops where an id nobody recognises costs nothing: an
     * align, a style, a group. Dropping that one id and doing the rest is what
     * a person would do. `soft:false` is kept for `delete_nodes`, where an
     * unrecognised id means the model is naming something it invented, and the
     * only safe answer is to refuse the whole plan.
     */
    const nodeRefs = (v: unknown, path: string, soft = false): string[] => {
      const ids = strList(v);
      if (!ids) {
        if (soft) drop(path, 'expected a non-empty array of node ids');
        else err(path, 'expected a non-empty array of node ids');
        return [];
      }
      return ids.filter((id) => {
        if (nodeIds.has(id)) return true;
        if (soft) warn(path, `unknown node id "${id}" — dropped from this operation`);
        else err(path, `unknown node id "${id}"`);
        return false;
      });
    };
    /** a freshly declared id */
    const declare = (v: unknown, path: string, prefix: 'n' | 'e'): string | undefined => {
      const id = str(v);
      if (!id) return undefined;
      // Collision with something the *document* already holds is still an
      // error: reusing a live id would silently overwrite a real shape. A
      // second declaration of the same plan-local alias is an error too — the
      // plan would be ambiguous about which object later ops meant.
      const taken = prefix === 'e' ? existingEdgeIds.has(id) : existingNodeIds.has(id);
      if (taken) { err(path, `id "${id}" already exists — omit "id" to create a new object`); return undefined; }
      if (declaredHere.has(`${prefix}:${id}`)) { err(path, `id "${id}" is declared twice in this plan`); return undefined; }
      declaredHere.add(`${prefix}:${id}`);
      (prefix === 'e' ? edgeIds : nodeIds).add(id);
      return id;
    };
    const knownStyleKey = (key: string, table: 'node' | 'edge'): boolean => (table === 'node'
      ? Object.prototype.hasOwnProperty.call(doc.theme.node, key) || isKind(key)
      : EDGE_KEYS.includes(key) || Object.prototype.hasOwnProperty.call(doc.theme.edge, key));
    const styleKeyOf = (v: unknown, path: string, table: 'node' | 'edge'): string | undefined => {
      const key = str(v);
      if (!key) return undefined;
      if (!knownStyleKey(key, table)) {
        // An edge carries no picture, so unlike a node's styleKey (see
        // `add_node`) there is nothing useful to route an icon word to here.
        // Naming the keys that do exist is the most the message can do: the
        // captured report shows a model inventing `aws-flow-arrow` eight times
        // in one plan, with no hint anywhere of what it should have written.
        warnings.push({
          path: `${p}.${path}`,
          message: `unknown ${table} style key "${key}" — ignored`
            + (table === 'edge' ? ` (edge styles are: ${EDGE_KEYS.join(', ')})` : ''),
        });
        return undefined;
      }
      return key;
    };

    switch (name) {
      case 'add_node': {
        const text = typeof args.text === 'string' ? args.text : str(args.label) ?? str(args.name) ?? str(args.title) ?? '';
        const rawKind = args.kind ?? args.shape ?? args.nodeType;
        let kind = resolveKind(rawKind) ?? 'process';
        // A shape word we do not draw is a warning, not a rejection: measured,
        // `kind:"oval"` alone was killing whole seven-op plans. A box the user
        // can see and re-shape beats a plan they never get.
        if (rawKind !== undefined && !resolveKind(rawKind)) {
          warn('kind', `no shape called "${String(rawKind)}" — drawn as a process box`);
        }
        // A node with no caption at all is what a reply cut off mid-object
        // leaves behind. Adding it would put an empty box on the canvas that
        // the model never asked for, so the truncated tail is dropped and the
        // ops before it are kept.
        // A sequence's lifelines and activation bars are drawn without one.
        if (!text.trim() && !str(args.body) && !str(args.icon) && !CAPTIONLESS.has(kind)) {
          drop('text', 'an add_node with no text (the reply looks cut off)');
          return;
        }
        const id = declare(args.id, 'id', 'n');
        const parentRaw = str(args.parent);
        const parent = parentRaw ? nodeRef(parentRaw, 'parent') : undefined;
        const rawIcon = str(args.icon);
        // An icon nobody recognises is a warning, never an error: the shape is
        // still worth adding without a picture on it.
        const resolvedIcon = rawIcon ? resolveIcon(rawIcon) : undefined;
        let iconWord = rawIcon && resolvedIcon ? rawIcon : undefined;
        if (rawIcon && !iconWord) warnings.push({ path: `${p}.icon`, message: `no icon matches "${rawIcon}" — ignored` });
        // A trademarked service mark we could not fetch is drawn as a neutral
        // glyph. Say so: a bolt silently standing in for Lambda is a lie about
        // the diagram.
        else if (resolvedIcon?.fallback) warnings.push({ path: `${p}.icon`, message: resolvedIcon.note ?? `"${rawIcon}" is a stand-in glyph` });

        // ── where the icon comes from when the model did not use `icon`
        //
        // The reported defect, from a captured qwen2.5-coder stream: nine
        // `add_node`s, every one `kind:"icon"`, every one naming its AWS
        // service in `styleKey` ("aws-s3", "aws-lambda", …) because that is
        // the field it reached for. Measured on that exact plan before this
        // block existed: **17 warnings, 0 of 9 nodes with an icon** — while
        // `findIconsOffline("aws-s3")` answers with the real Amazon S3 mark,
        // bundled, at score 950. The model said what it wanted; the app threw
        // the field away. The user's words were "the copilot is telling all the
        // icons are missed where as all of it is available", and they were right.
        const rawStyle = str(args.styleKey);
        const styleKey = rawStyle && knownStyleKey(rawStyle, 'node') ? rawStyle : undefined;
        if (rawStyle && !styleKey) {
          const fromStyle = iconWord ? undefined : iconWordFor(rawStyle);
          if (fromStyle) {
            iconWord = fromStyle;
            // Still said out loud. The styleKey *was* dropped; what replaced it
            // is an interpretation, and an interpretation the user cannot see
            // is how the icons went missing in the first place.
            warn('styleKey', `"${rawStyle}" is not a style key — read as the icon instead`);
          } else {
            warn('styleKey', `unknown node style key "${rawStyle}" — ignored`);
          }
        }
        // Last resort: the node's own caption. Gated on `kind:"icon"` on
        // purpose — that shape is a bare 92×92 glyph plate with the caption in
        // a band underneath (see `engine/shapes.ts`), so with no image it draws
        // an empty square and is the one kind that is *useless* without one.
        // Every other kind keeps its box: a `process` called "DynamoDB" is a
        // step in a flowchart, not a logo, and `iconWordFor`'s 800 floor
        // additionally refuses "Store" (40) and "Store Data" (90) even here.
        if (!iconWord && kind === 'icon' && text.trim()) iconWord = iconWordFor(text);
        // A service mark makes a service tile — the large mark with its caption
        // beneath, connectors meeting the glyph — unless the shape asked for
        // means something else (`services.ts`). Reported from MCP: an AWS
        // service drawn as a regular box carrying a small mark.
        const tiled = serviceTileKind(resolveKind(rawKind), iconWord, args.tile === false || args.keepShape === true);
        if (iconWord && tiled === 'cloudTile' && kind !== 'cloudTile') {
          if (rawKind !== undefined) warn('kind', `"${kind}" carrying a service mark is drawn as a service tile (tile:false keeps the box)`);
          kind = 'cloudTile';
        }
        ops.push({
          op: 'add_node',
          args: {
            ...(id ? { id } : {}), kind, text,
            ...(str(args.body) ? { body: str(args.body) } : {}),
            ...(num(args.x) !== undefined ? { x: num(args.x) } : {}),
            ...(num(args.y) !== undefined ? { y: num(args.y) } : {}),
            ...(num(args.w) !== undefined ? { w: num(args.w) } : {}),
            ...(num(args.h) !== undefined ? { h: num(args.h) } : {}),
            ...(styleKey ? { styleKey } : {}),
            ...(str(args.badge) ? { badge: str(args.badge) } : {}),
            ...(parent ? { parent } : {}),
            ...(iconWord ? { icon: iconWord } : {}),
          },
        });
        return;
      }
      case 'update_node': {
        const id = nodeRef(args.id, 'id');
        if (!id) return;
        const a: UpdateNodeArgs = { id };
        if (args.kind !== undefined) {
          const k = resolveKind(args.kind);
          if (k) a.kind = k;
          else warn('kind', `no shape called "${String(args.kind)}" — the kind was left alone`);
        }
        if (typeof args.text === 'string') a.text = args.text;
        else if (str(args.label)) a.text = str(args.label);
        if (typeof args.body === 'string') a.body = args.body;
        for (const k of ['x', 'y', 'w', 'h'] as const) {
          const v = num(args[k]);
          if (v !== undefined) a[k] = v;
        }
        const sk = styleKeyOf(args.styleKey, 'styleKey', 'node');
        if (sk) a.styleKey = sk;
        if (args.badge === null) {
          a.badge = null;
        } else if (typeof args.badge === 'string') {
          const trimmed = args.badge.trim();
          a.badge = trimmed || null;
        }
        if (isRec(args.badgeStyle)) {
          const rawBs = args.badgeStyle;
          const bs: BadgeStyle = {};
          const color = str(rawBs.color);
          if (color) bs.color = color;
          const textColor = str(rawBs.textColor);
          if (textColor) bs.textColor = textColor;
          if (rawBs.position !== undefined) {
            if (BADGE_POSITIONS.includes(rawBs.position as BadgePosition)) {
              bs.position = rawBs.position as BadgePosition;
            } else {
              warn('badgeStyle.position', `unknown badge position "${String(rawBs.position)}"`);
            }
          }
          if (rawBs.shape !== undefined) {
            if (BADGE_SHAPES.includes(rawBs.shape as BadgeShape)) {
              bs.shape = rawBs.shape as BadgeShape;
            } else {
              warn('badgeStyle.shape', `unknown badge shape "${String(rawBs.shape)}"`);
            }
          }
          const scale = num(rawBs.scale);
          if (scale !== undefined) bs.scale = Math.max(0.7, Math.min(1.6, scale));
          if (Object.keys(bs).length) a.badgeStyle = bs;
        }
        if (isRec(args.style)) a.style = args.style as NodeStyle;
        if (isRec(args.chart)) {
          const isChartNode = doc.nodes[id]?.kind === 'chart' || a.kind === 'chart';
          if (!isChartNode && !declaredChart.has(id)) warn('chart', `"${id}" is not a chart node — "chart" was ignored`);
          else {
            const c = normalizeChartSpec({ data: {}, ...args.chart });
            if (c) {
              const out: Partial<ChartSpec> = { ...c };
              if (!('data' in args.chart)) delete out.data;
              a.chart = out;
            }
          }
        }
        // an icon word is validated exactly as `add_node` validates it: a word
        // nothing matches is a warning and is dropped, never a failed plan
        const rawSwap = str(args.icon);
        if (rawSwap) {
          const hit = resolveIcon(rawSwap);
          if (!hit) warn('icon', `no icon matches "${rawSwap}" — the picture was left alone`);
          else {
            a.icon = rawSwap;
            if (hit.fallback) warnings.push({ path: `${p}.icon`, message: hit.note ?? `"${rawSwap}" is a stand-in glyph` });
          }
        }
        if (Object.keys(a).length === 1) { drop('args', 'an update_node with nothing to change'); return; }
        ops.push({ op: 'update_node', args: a });
        return;
      }
      case 'delete_nodes': {
        const ids = nodeRefs(args.ids ?? args.id, 'ids');
        if (ids.length) ops.push({ op: 'delete_nodes', args: { ids } });
        return;
      }
      case 'morph_node': {
        const id = nodeRef(args.id, 'id');
        if (!id) return;
        // morph_node is *only* a kind change, so an unresolvable kind leaves
        // nothing to do. It is dropped rather than failing the plan.
        const mk = resolveKind(args.kind ?? args.shape);
        if (!mk) { drop('kind', `no shape called "${String(args.kind)}"`); return; }
        ops.push({ op: 'morph_node', args: { id, kind: mk } });
        return;
      }
      case 'connect': {
        const from = nodeRef(args.from ?? args.source, 'from');
        const to = nodeRef(args.to ?? args.target, 'to');
        if (!from || !to) return;
        const waypoints = args.waypoints === undefined ? undefined : pointList(args.waypoints);
        if (args.waypoints !== undefined && !waypoints) warn('waypoints', 'not a list of {x, y} points — routed the drawing\'s usual way');
        // a self-message loops out through its waypoints; without them it has no drawing
        if (from === to && !waypoints) { err('to', 'an edge cannot start and end on the same node'); return; }
        const id = declare(args.id, 'id', 'e');
        // Routing and ports are how an edge is drawn, not what it means. An
        // unrecognised value is dropped so the connection still happens.
        let routing = str(args.routing);
        if (routing && !(ROUTINGS as string[]).includes(routing)) {
          warn('routing', `unknown routing "${routing}" — routed the drawing's usual way`);
          routing = undefined;
        }
        const ports: Partial<Record<'fromPort' | 'toPort', PortSide>> = {};
        for (const port of ['fromPort', 'toPort'] as const) {
          const v = str(args[port]);
          if (!v) continue;
          if ((PORTS as string[]).includes(v)) ports[port] = v as PortSide;
          else warn(port, `unknown port "${v}" — the side was chosen automatically`);
        }
        ops.push({
          op: 'connect',
          args: {
            ...(id ? { id } : {}), from, to,
            ...(typeof args.label === 'string' ? { label: args.label }
              : typeof args.text === 'string' ? { label: args.text } : {}),
            ...(styleKeyOf(args.styleKey, 'styleKey', 'edge') ? { styleKey: styleKeyOf(args.styleKey, 'styleKey', 'edge') } : {}),
            ...(routing ? { routing: routing as EdgeRouting } : {}),
            ...ports,
            ...(waypoints ? { waypoints } : {}),
          },
        });
        return;
      }
      case 'update_edge': {
        const id = edgeRef(args.id, 'id');
        if (!id) return;
        const a: UpdateEdgeArgs = { id };
        if (typeof args.label === 'string') a.label = args.label;
        const sk = styleKeyOf(args.styleKey, 'styleKey', 'edge');
        if (sk) a.styleKey = sk;
        const routing = str(args.routing);
        if (routing) {
          if ((ROUTINGS as string[]).includes(routing)) a.routing = routing as EdgeRouting;
          else warn('routing', `unknown routing "${routing}" — the routing was left alone`);
        }
        if (args.from !== undefined) { const f = nodeRef(args.from, 'from'); if (!f) return; a.from = f; }
        if (args.to !== undefined) { const t = nodeRef(args.to, 'to'); if (!t) return; a.to = t; }
        if (isRec(args.style)) a.style = args.style as EdgeStyle;
        if (Object.keys(a).length === 1) { drop('args', 'an update_edge with nothing to change'); return; }
        ops.push({ op: 'update_edge', args: a });
        return;
      }
      case 'delete_edges': {
        const ids = strList(args.ids ?? args.id) ?? [];
        const good = ids.filter((id) => {
          if (edgeIds.has(id)) return true;
          err('ids', `unknown edge id "${id}"`);
          return false;
        });
        if (!ids.length) err('ids', 'expected a non-empty array of edge ids');
        if (good.length) ops.push({ op: 'delete_edges', args: { ids: good } });
        return;
      }
      case 'set_parent': {
        const ids = nodeRefs(args.ids ?? args.id, 'ids', true);
        const parentRaw = args.parent;
        const parent = parentRaw === null || parentRaw === '' || parentRaw === undefined
          ? null
          : nodeRef(parentRaw, 'parent');
        if (parentRaw !== null && parentRaw !== undefined && parentRaw !== '' && !parent) return;
        if (ids.length) ops.push({ op: 'set_parent', args: { ids, parent: parent ?? null } });
        return;
      }
      case 'group_nodes': {
        const ids = nodeRefs(args.ids ?? args.nodes, 'ids', true);
        if (ids.length < 1) return;
        const rawContainer = str(args.kind);
        const mapped = rawContainer ? resolveKind(rawContainer) : undefined;
        const kind = rawContainer && (CONTAINER_KINDS as string[]).includes(rawContainer)
          ? rawContainer
          : mapped && (CONTAINER_KINDS as string[]).includes(mapped)
            ? mapped
            : 'group';
        if (rawContainer && kind !== rawContainer) warn('kind', `read container kind "${rawContainer}" as "${kind}"`);
        const id = declare(args.id, 'id', 'n');
        ops.push({
          op: 'group_nodes',
          args: {
            ...(id ? { id } : {}), ids, kind: kind as ContainerKind,
            ...(str(args.text) ? { text: str(args.text) } : {}),
            ...(num(args.padding) !== undefined ? { padding: num(args.padding) } : {}),
          },
        });
        return;
      }
      case 'align_nodes': {
        const ids = nodeRefs(args.ids, 'ids', true);
        const mode = alignMode(args.mode ?? args.axis ?? args.direction);
        if (!mode) { drop('mode', `expected one of ${ALIGN_MODES.join(', ')}`); return; }
        if (ids.length >= 2) ops.push({ op: 'align_nodes', args: { ids, mode } });
        else if (ids.length) drop('ids', 'aligning needs at least two nodes');
        return;
      }
      case 'distribute_nodes': {
        const ids = nodeRefs(args.ids, 'ids', true);
        const raw = (str(args.axis) ?? str(args.direction) ?? 'x').toLowerCase();
        const axis = raw === 'y' || raw === 'vertical' || raw === 'v' ? 'y'
          : raw === 'x' || raw === 'horizontal' || raw === 'h' ? 'x'
            : undefined;
        if (!axis) { drop('axis', `expected "x" or "y", got "${raw}"`); return; }
        if (ids.length >= 3) ops.push({ op: 'distribute_nodes', args: { ids, axis } });
        else if (ids.length) drop('ids', 'distributing needs at least three nodes');
        return;
      }
      case 'style_nodes': {
        const ids = nodeRefs(args.ids, 'ids', true);
        const sk = styleKeyOf(args.styleKey, 'styleKey', 'node');
        const style = isRec(args.style) ? (args.style as NodeStyle) : undefined;
        // Styling is decoration. A style nobody recognises drops the op, never
        // the plan: the shapes and connections around it are the real answer.
        if (!sk && !style) { drop('args', 'a style_nodes with no style this editor knows'); return; }
        if (ids.length) ops.push({ op: 'style_nodes', args: { ids, ...(sk ? { styleKey: sk } : {}), ...(style ? { style } : {}) } });
        return;
      }
      case 'style_edges': {
        const ids = strList(args.ids) ?? [];
        const good = ids.filter((id) => {
          if (edgeIds.has(id)) return true;
          warn('ids', `unknown edge id "${id}" — dropped from this operation`);
          return false;
        });
        const sk = styleKeyOf(args.styleKey, 'styleKey', 'edge');
        const style = isRec(args.style) ? (args.style as EdgeStyle) : undefined;
        if (!sk && !style) { drop('args', 'a style_edges with no style this editor knows'); return; }
        if (good.length) ops.push({ op: 'style_edges', args: { ids: good, ...(sk ? { styleKey: sk } : {}), ...(style ? { style } : {}) } });
        return;
      }
      case 'auto_layout': {
        const out: AutoLayoutArgs = {};
        const algo = typeof args.algorithm === 'string' ? args.algorithm.toLowerCase() : undefined;
        if (algo !== undefined) {
          if ((LAYOUT_ALGORITHM_NAMES as string[]).includes(algo)) out.algorithm = algo as LayoutAlgorithmName;
          else warn('algorithm', `unknown layout "${args.algorithm}" - choosing automatically`);
        }
        const dir = typeof args.direction === 'string' ? args.direction.toLowerCase() : undefined;
        if (dir !== undefined) {
          if ((LAYOUT_DIRECTIONS as string[]).includes(dir)) out.direction = dir as LayoutDirection;
          else warn('direction', `unknown direction "${args.direction}" - using the drawing's own`);
        }
        for (const key of ['nodeGap', 'rankGap'] as const) {
          const v = args[key];
          if (v === undefined) continue;
          const num = typeof v === 'number' ? v : Number(v);
          if (Number.isFinite(num) && num >= 0 && num <= 600) out[key] = Math.round(num);
          else warn(key, `${key} must be 0..600`);
        }
        for (const key of ['preserveIntent', 'respectLocks', 'containerAware'] as const) {
          const v = args[key];
          if (typeof v === 'boolean') out[key] = v;
          else if (v !== undefined) warn(key, `${key} must be true or false`);
        }
        const only = strList(args.ids);
        if (only?.length) {
          const good = only.filter((id) => nodeIds.has(id));
          for (const id of only) if (!nodeIds.has(id)) warn('ids', `unknown shape id "${id}"`);
          if (good.length) out.ids = good;
        }
        ops.push({ op: 'auto_layout', args: out });
        return;
      }
      case 'diagram_from_text': {
        const text = str(args.text) ?? str(args.prompt) ?? str(args.instruction) ?? str(args.brief) ?? str(args.description);
        if (!text?.trim()) { drop('text', 'a diagram_from_text with no text'); return; }
        const rawMode = str(args.mode);
        let mode: DslMode | undefined;
        if (rawMode !== undefined) {
          if ((['cloud', 'erd', 'flowchart', 'sequence'] as const).includes(rawMode as DslMode)) mode = rawMode as DslMode;
          else warn('mode', `unknown mode "${rawMode}" — letting the text classify itself`);
        }
        ops.push({ op: 'diagram_from_text', args: { text, ...(mode ? { mode } : {}) } });
        return;
      }
      case 'build_erd': {
        const rawEntities = Array.isArray(args.entities) ? args.entities : undefined;
        if (!rawEntities?.length) { drop('entities', 'a build_erd with no entities'); return; }
        const seen = new Set<string>();
        const entities: ErdEntitySpec[] = [];
        rawEntities.forEach((raw, i) => {
          if (!isRec(raw)) { warn(`entities[${i}]`, 'not an object — skipped'); return; }
          const entName = str(raw.name) ?? str(raw.text) ?? str(raw.id);
          if (!entName?.trim()) { warn(`entities[${i}]`, 'missing "name" — skipped'); return; }
          const id = str(raw.id) ?? entName;
          if (seen.has(id)) { warn(`entities[${i}]`, `duplicate entity id/name "${id}" — skipped`); return; }
          seen.add(id);
          const attrs = strList(raw.attributes)?.filter((a) => a.trim()) ?? [];
          entities.push({ id, name: entName, ...(raw.weak === true ? { weak: true } : {}), ...(attrs.length ? { attributes: attrs } : {}) });
        });
        if (!entities.length) { drop('entities', 'no usable entity in a build_erd'); return; }
        const rawRels = Array.isArray(args.relationships) ? args.relationships : [];
        const relationships: ErdRelationshipSpec[] = [];
        rawRels.forEach((raw, i) => {
          if (!isRec(raw)) { warn(`relationships[${i}]`, 'not an object — skipped'); return; }
          const from = str(raw.from);
          const to = str(raw.to);
          if (!from || !to) { warn(`relationships[${i}]`, 'needs "from" and "to"'); return; }
          if (!seen.has(from) || !seen.has(to)) { warn(`relationships[${i}]`, `"from"/"to" must name an entity declared in this op — dropped`); return; }
          const rawCard = str(raw.cardinality);
          const card = rawCard && cardinalityById(rawCard) ? rawCard : undefined;
          if (rawCard && !card) warn(`relationships[${i}].cardinality`, `unknown cardinality "${rawCard}" — using "1-n"`);
          relationships.push({ from, to, ...(card ? { cardinality: card } : {}), ...(str(raw.label) ? { label: str(raw.label) } : {}) });
        });
        ops.push({ op: 'build_erd', args: { entities, ...(relationships.length ? { relationships } : {}) } });
        return;
      }
      case 'build_table': {
        const rawRows = Array.isArray(args.rows) ? args.rows : undefined;
        if (!rawRows?.length) { drop('rows', 'a build_table with no rows'); return; }
        const rows = rawRows.map((r) => (Array.isArray(r) ? r.map((c) => (c === null || c === undefined ? '' : String(c))) : []));
        const id = declare(args.id, 'id', 'n');
        const parentRaw = str(args.parent);
        const parent = parentRaw ? nodeRef(parentRaw, 'parent') : undefined;
        ops.push({
          op: 'build_table',
          args: {
            ...(id ? { id } : {}), rows, header: args.header !== false,
            ...(str(args.text) ? { text: str(args.text) } : {}),
            ...(num(args.x) !== undefined ? { x: num(args.x) } : {}),
            ...(num(args.y) !== undefined ? { y: num(args.y) } : {}),
            ...(parent ? { parent } : {}),
          },
        });
        return;
      }
      case 'add_chart': {
        // the spec may sit under "chart", or be the args themselves ({type, data, title})
        const raw = isRec(args.chart) ? args.chart : args;
        let spec = normalizeChartSpec(raw);
        const csv = str(raw.csv) ?? str(args.csv);
        if (csv && (!spec || !hasChartData(spec))) spec = { ...chartFromCsv(csv), ...(spec ? { ...spec, data: chartFromCsv(csv).data } : {}) };
        if (!spec || !hasChartData(spec)) { drop('chart.data', 'an add_chart with no data (give categories + series, rows, links, tree or value)'); return; }
        if (typeof raw.type === 'string' && !spec.type) warn('chart.type', `no chart type "${raw.type}" — picked one from the data`);
        const id = declare(args.id, 'id', 'n');
        if (id) declaredChart.add(id);
        const parentRaw = str(args.parent);
        const parent = parentRaw ? nodeRef(parentRaw, 'parent') : undefined;
        const geo: Partial<Record<'x' | 'y' | 'w' | 'h', number>> = {};
        for (const k of ['x', 'y', 'w', 'h'] as const) { const v = num(args[k]); if (v !== undefined) geo[k] = v; }
        ops.push({ op: 'add_chart', args: { ...(id ? { id } : {}), chart: spec, ...geo, ...(parent ? { parent } : {}) } });
        return;
      }
      case 'set_table_cell': {
        const id = nodeRef(args.id, 'id');
        if (!id) return;
        const row = num(args.row);
        const col = num(args.col);
        if (row === undefined || col === undefined || row < 0 || col < 0) { drop('row', 'set_table_cell needs row and col as numbers ≥ 0'); return; }
        const value = typeof args.value === 'string' ? args.value : String(args.value ?? '');
        ops.push({ op: 'set_table_cell', args: { id, row: Math.round(row), col: Math.round(col), value } });
        return;
      }
      case 'set_node_data': {
        const id = nodeRef(args.id, 'id');
        if (!id) return;
        const data: Record<string, string | number | boolean> = {};
        if (isRec(args.data)) {
          for (const [k, v] of Object.entries(args.data)) {
            if (!k.trim()) continue;
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') data[k] = v;
            else warn(`data.${k}`, 'value must be a string, number or boolean — skipped');
          }
        }
        const clear = strList(args.clear) ?? [];
        const badge = args.badge === null ? null : str(args.badge);
        if (!Object.keys(data).length && !clear.length && badge === undefined) {
          drop('data', 'a set_node_data with nothing to set, clear or badge');
          return;
        }
        ops.push({
          op: 'set_node_data',
          args: { id, ...(Object.keys(data).length ? { data } : {}), ...(clear.length ? { clear } : {}), ...(badge !== undefined ? { badge } : {}) },
        });
        return;
      }
      case 'apply_format_rules': {
        if (args.rules === undefined) { ops.push({ op: 'apply_format_rules', args: {} }); return; }
        const rawRules = Array.isArray(args.rules) ? args.rules : undefined;
        if (!rawRules) { drop('rules', 'apply_format_rules.rules must be an array'); return; }
        const rules: FormatRuleSpec[] = [];
        rawRules.forEach((raw, i) => {
          if (!isRec(raw)) { warn(`rules[${i}]`, 'not an object — skipped'); return; }
          const prop = str(raw.prop);
          const op = str(raw.op);
          const ruleOp = (RULE_OPS as { id: RuleOp }[]).find((o) => o.id === op);
          const style = isRec(raw.style) ? raw.style as NodeStyle : undefined;
          if (!prop || !ruleOp || !style) { warn(`rules[${i}]`, 'needs "prop", a known "op" and a "style" object — skipped'); return; }
          const rawValue = raw.value;
          const value = rawValue === undefined || rawValue === null ? undefined : String(rawValue);
          rules.push({
            prop, op: ruleOp.id, style,
            ...(value !== undefined ? { value } : {}),
            ...(str(raw.kind) ? { kind: str(raw.kind) } : {}),
            ...(str(raw.name) ? { name: str(raw.name) } : {}),
            enabled: raw.enabled !== false,
          });
        });
        if (!rules.length && rawRules.length) { drop('rules', 'no usable rule in apply_format_rules'); return; }
        ops.push({ op: 'apply_format_rules', args: { rules } });
        return;
      }
      case 'import_mermaid': {
        const text = str(args.text) ?? str(args.source) ?? str(args.mermaid);
        if (!text?.trim()) { drop('text', 'an import_mermaid with no text'); return; }
        const dir = str(args.direction);
        const direction = dir === 'LR' || dir === 'TD' ? dir : undefined;
        if (dir && !direction) warn('direction', `unknown direction "${dir}" — using the source's own`);
        ops.push({ op: 'import_mermaid', args: { text, ...(direction ? { direction } : {}) } });
        return;
      }
      case 'add_notes': {
        const raw = Array.isArray(args.notes) ? args.notes : isRec(args) && (args.title || args.body || args.badge) ? [args] : undefined;
        if (!raw?.length) { drop('notes', 'add_notes needs a non-empty "notes" array'); return; }
        const notes: AddNotesArgs['notes'] = [];
        raw.forEach((r, i) => {
          if (!isRec(r)) { warn(`notes[${i}]`, 'a note must be an object — skipped'); return; }
          const a = isRec(r.anchor) ? r.anchor : {};
          const id = str(r.id) ?? str(r.node) ?? str(r.edge) ?? str(a.id);
          let anchor: AddNotesArgs['notes'][number]['anchor'] = { type: 'page' };
          if (id) {
            if (nodeIds.has(id)) anchor = { type: 'node', id };
            else if (edgeIds.has(id)) anchor = { type: 'edge', id };
            else { warn(`notes[${i}].id`, `unknown shape or connector "${id}" — the note was skipped`); return; }
          }
          const title = str(r.title), body = str(r.body) ?? str(r.text), badge = str(r.badge);
          if (!title && !body && !badge) { warn(`notes[${i}]`, 'a note with no title, body or badge — skipped'); return; }
          notes.push({ anchor, ...(str(r.kind) ? { kind: str(r.kind) } : {}), ...(title ? { title } : {}), ...(body ? { body } : {}), ...(badge ? { badge } : {}) });
        });
        if (notes.length) ops.push({ op: 'add_notes', args: { notes } });
        return;
      }
      case 'set_flow': {
        const steps = strList(args.steps ?? args.order ?? args.path ?? args.edges);
        if (!steps?.length) { drop('steps', 'set_flow needs a non-empty "steps" array'); return; }
        const rawMode = str(args.mode);
        const mode = rawMode === 'sequential' || rawMode === 'simultaneous' ? rawMode : undefined;
        if (rawMode && !mode) warn('mode', `unknown mode "${rawMode}" — sequential is used`);
        const rawStyle = str(args.style);
        const style = rawStyle === 'comet' || rawStyle === 'dash' || rawStyle === 'pulse' || rawStyle === 'packets' ? rawStyle : undefined;
        if (rawStyle && !style) warn('style', `unknown style "${rawStyle}" — comet is used`);
        ops.push({ op: 'set_flow', args: { steps, ...(mode ? { mode } : {}), ...(style ? { style } : {}) } });
        return;
      }
      case 'set_document_info': {
        const a: SetDocumentInfoArgs = {};
        for (const k of ['title', 'kicker', 'badge', 'note'] as const) { const v = str(args[k]); if (v !== undefined) a[k] = v; }
        if (typeof args.banner === 'boolean') a.banner = args.banner;
        if (!Object.keys(a).length) { drop('title', 'set_document_info with nothing to set'); return; }
        ops.push({ op: 'set_document_info', args: a });
        return;
      }
      case 'apply_critique_fix': {
        const rule = str(args.rule);
        const all = typeof args.all === 'boolean' ? args.all : undefined;
        ops.push({ op: 'apply_critique_fix', args: { ...(rule ? { rule } : {}), all: all ?? !rule } });
        return;
      }
      default:
        err('op', `unhandled op "${name}"`);
    }
  });

  if (errors.length) return { ok: false, errors, warnings };
  if (!ops.length) return { ok: false, errors: [{ path: 'ops', message: 'nothing usable in the plan' }], warnings };
  return { ok: true, ops: orderPlan(ops, doc), warnings };
}

/** Does a chart spec carry anything to draw? */
function hasChartData(c: ChartSpec): boolean {
  const d = c.data ?? {};
  return !!(d.series?.length || d.values?.length || d.rows?.length || d.points?.length || d.tree?.length || d.links?.length || d.value !== undefined);
}

/** The ids an op brings into existence. */
function declaredBy(o: Op): string[] {
  switch (o.op) {
    case 'add_node': case 'group_nodes': case 'connect': case 'add_chart':
      return o.args.id ? [o.args.id] : [];
    default: return [];
  }
}

/** The ids an op needs to already exist. */
function referencedBy(o: Op): string[] {
  switch (o.op) {
    case 'add_node': case 'add_chart': return o.args.parent ? [o.args.parent] : [];
    case 'update_node': case 'morph_node': return [o.args.id];
    case 'update_edge': return [o.args.id, ...(o.args.from ? [o.args.from] : []), ...(o.args.to ? [o.args.to] : [])];
    case 'connect': return [o.args.from, o.args.to];
    case 'set_parent': return [...o.args.ids, ...(o.args.parent ? [o.args.parent] : [])];
    case 'delete_nodes': case 'delete_edges': case 'group_nodes':
    case 'align_nodes': case 'distribute_nodes': case 'style_nodes': case 'style_edges':
      return o.args.ids;
    case 'auto_layout': return o.args.ids ?? [];
    default: return [];
  }
}

/**
 * Put declarations in front of the ops that use them.
 *
 * `validatePlan` accepts an alias declared anywhere in the plan, because a plan
 * is a batch. `applyPlan` is a single forward pass, though, so a plan that
 * wrote its four `connect`s before its four `add_node`s validated cleanly and
 * then applied to nothing — measured on the DeepSeek corpus entry: four edges
 * accepted, zero edges drawn. This is a stable topological sort: an op moves
 * only when it genuinely waits on a declaration further down, so a plan that
 * was already in order comes back byte-for-byte identical.
 */
export function orderPlan(ops: Op[], doc: Doc): Op[] {
  const known = new Set<string>([...Object.keys(doc.nodes), ...Object.keys(doc.edges)]);
  const waiting = ops.some((o) => referencedBy(o).some((id) => !known.has(id)));
  if (!waiting) return ops;

  const out: Op[] = [];
  const left = ops.slice();
  const seen = new Set(known);
  while (left.length) {
    const i = left.findIndex((o) => referencedBy(o).every((id) => seen.has(id)));
    // A cycle, or a reference nothing declares, cannot be untangled: take the
    // next op as written rather than dropping it, and let apply do what it can.
    const pick = i === -1 ? 0 : i;
    const [o] = left.splice(pick, 1);
    for (const id of declaredBy(o)) seen.add(id);
    out.push(o);
  }
  return out;
}

/** One line per validation problem, in the form a model can act on. */
export const issueLines = (issues: PlanIssue[]): string[] =>
  issues.map((e) => `${e.path}: ${e.message}`);

// ───────────────────────────────────────────────── apply
export interface ApplyOptions {
  /** id factory; default: deterministic ids unique in the document (`engine/ids.ts`) */
  newId?: (prefix: 'n' | 'e') => string;
  /**
   * Layout provider for the `auto_layout` op.
   *
   * The editor injects `src/layout`'s engine here. `args` carries whatever the
   * caller asked for; a provider written against the old no-argument signature
   * still type-checks and still works, because `args` is simply ignored by it.
   * A returned entry may carry `w`/`h`, which is how a container that was
   * repacked gets resized in the same undo step.
   */
  layout?: (doc: Doc, args?: AutoLayoutArgs) =>
  (Map<ID, { x: number; y: number; w?: number; h?: number }> & { refusal?: string }) | null;
}

export interface ApplyResult {
  addedNodes: ID[];
  addedEdges: ID[];
  removedNodes: ID[];
  removedEdges: ID[];
  changedNodes: ID[];
  changedEdges: ID[];
  /** alias declared in the plan → real document id */
  idMap: Record<string, ID>;
  /** one human line per op, in order */
  log: string[];
}


/** Place a new node in the first slot clear of everything already there. */
export function freeSpot(doc: Doc, w: number, h: number): { x: number; y: number } {
  const gap = 28;
  const boxes = Object.values(doc.nodes).filter((n) => !n.hidden);
  const hits = (x: number, y: number): boolean =>
    boxes.some((b) => x < b.x + b.w + gap && x + w + gap > b.x && y < b.y + b.h + gap && y + h + gap > b.y);
  const maxX = Math.max(320, doc.width || 1400);
  for (let y = 80; y < 6000; y += 40) {
    for (let x = 60; x < maxX - w; x += 40) {
      if (!hits(x, y)) return { x, y };
    }
  }
  return { x: 60, y: 80 };
}

/**
 * Apply a validated plan to a document **in place** (call it on an immer draft
 * inside `mutate`, or on a clone). Returns what changed.
 */
export function applyPlanTo(doc: Doc, ops: Op[], opts: ApplyOptions = {}): ApplyResult {
  // ids minted against the document being edited, so the same plan on the
  // same document names its new shapes the same way every time — layout and
  // routing break ties by id (`engine/ids.ts`). The plan's own aliases are
  // reserved too, so a minted id never reads as one of them.
  const aliases = ops.flatMap((o) => {
    const id = (o as { args?: { id?: unknown } }).args?.id;
    return typeof id === 'string' ? [id] : [];
  });
  const newId = opts.newId ?? idMinter(doc, aliases);
  const res: ApplyResult = {
    addedNodes: [], addedEdges: [], removedNodes: [], removedEdges: [],
    changedNodes: [], changedEdges: [], idMap: {}, log: [],
  };
  const alias = (id: string): ID => res.idMap[id] ?? id;
  const touchNode = (id: ID): void => { if (!res.addedNodes.includes(id) && !res.changedNodes.includes(id)) res.changedNodes.push(id); };
  const touchEdge = (id: ID): void => { if (!res.addedEdges.includes(id) && !res.changedEdges.includes(id)) res.changedEdges.push(id); };

  for (const o of ops) {
    switch (o.op) {
      case 'add_node': {
        const a = o.args;
        const [dw, dh] = defaultSize(a.kind);
        const w = a.w ?? dw;
        const h = a.h ?? dh;
        const spot = a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : freeSpot(doc, w, h);
        const icon = a.icon ? resolveIcon(a.icon) : undefined;
        const id = newId('n');
        if (a.id) res.idMap[a.id] = id;
        const node: DNode = {
          id, kind: a.kind,
          x: Math.round(a.x ?? spot.x), y: Math.round(a.y ?? spot.y), w, h,
          text: a.text,
          ...(a.body ? { body: a.body } : {}),
          ...(a.badge ? { badge: a.badge } : {}),
          ...(a.parent ? { parent: alias(a.parent) } : {}),
          ...(icon ? { image: { src: icon.src, fit: 'contain' as const, alt: icon.name, naturalW: 24, naturalH: 24 } } : {}),
          styleKey: a.styleKey ?? a.kind,
          layer: 'base',
          // `iconWord` is what the DSL generator reads (`generate.ts`'s
          // `nodeAttrs`) to print `[icon: …]` back out. Without it here the
          // Code pane's canvas→code pass had nothing to emit for an
          // AI-placed service mark, so the next code edit's apply — a full
          // node replacement from the freshly parsed source — silently
          // dropped the picture for good ("the cloud icons go empty and
          // never come back").
          meta: { source: 'ai', ...(icon ? { iconWord: a.icon } : {}) },
        };
        if (a.style) node.style = { ...(node.style ?? {}), ...a.style };
        doc.nodes[id] = node;
        doc.order.push(id);
        res.addedNodes.push(id);
        res.log.push(`add ${a.kind} "${a.text}"`);
        break;
      }
      case 'update_node': {
        const id = alias(o.args.id);
        const n = doc.nodes[id];
        if (!n) break;
        const { id: _drop, style, badge, badgeStyle, icon: iconWord, chart, ...patch } = o.args;
        Object.assign(n, patch);
        if (chart && n.kind === 'chart') {
          const base = n.chart ?? SAMPLE_CHART;
          n.chart = { ...base, ...chart, data: chart.data ?? base.data };
          if (chart.title !== undefined && !patch.text) n.text = chart.title;
        }
        if (badge === null || badge === '') {
          delete n.badge;
          if (!badgeStyle) delete n.badgeStyle;
        } else if (badge !== undefined) {
          n.badge = badge;
        }
        if (badgeStyle) {
          const next: BadgeStyle = { ...(n.badgeStyle ?? {}), ...badgeStyle };
          n.badgeStyle = Object.keys(next).length ? next : undefined;
        }
        if (style) n.style = { ...(n.style ?? {}), ...style };
        // `icon` is a word, not a node field: it becomes the picture, and only
        // when it resolves — an unresolvable one was already warned about and
        // must not blank the picture the node already has
        if (iconWord) {
          const swap = resolveIcon(iconWord);
          if (swap) {
            n.image = { src: swap.src, fit: 'contain', alt: swap.name, naturalW: 24, naturalH: 24 };
            // see the matching comment in `add_node`: keep `meta.iconWord` in
            // step with the picture so the Code pane can describe it.
            n.meta = { ...(n.meta ?? {}), iconWord };
          }
        }
        touchNode(id);
        res.log.push(`update "${n.text ?? id}"`);
        break;
      }
      case 'delete_nodes': {
        for (const raw of o.args.ids) {
          const id = alias(raw);
          if (!doc.nodes[id]) continue;
          res.log.push(`delete "${doc.nodes[id].text ?? id}"`);
          delete doc.nodes[id];
          doc.order = doc.order.filter((x) => x !== id);
          res.removedNodes.push(id);
          for (const e of Object.values(doc.edges)) {
            if (e.from.node === id || e.to.node === id) {
              delete doc.edges[e.id];
              res.removedEdges.push(e.id);
            }
          }
          for (const child of Object.values(doc.nodes)) {
            if (child.parent === id) { delete child.parent; touchNode(child.id); }
          }
        }
        break;
      }
      case 'morph_node': {
        const id = alias(o.args.id);
        const n = doc.nodes[id];
        if (!n) break;
        n.kind = o.args.kind;
        if (n.styleKey && Object.prototype.hasOwnProperty.call(SHAPES, n.styleKey)) n.styleKey = o.args.kind;
        touchNode(id);
        res.log.push(`morph "${n.text ?? id}" to ${o.args.kind}`);
        break;
      }
      case 'connect': {
        const a = o.args;
        const from = alias(a.from);
        const to = alias(a.to);
        if (!doc.nodes[from] || !doc.nodes[to]) break;
        const id = newId('e');
        if (a.id) res.idMap[a.id] = id;
        const edge: DEdge = {
          id,
          from: { node: from, ...(a.fromPort ? { port: a.fromPort } : {}) },
          to: { node: to, ...(a.toPort ? { port: a.toPort } : {}) },
          routing: a.routing ?? 'orthogonal',
          ...(a.waypoints?.length ? { waypoints: a.waypoints.map((p) => ({ x: p.x, y: p.y })) } : {}),
          ...(a.label ? { label: a.label } : {}),
          styleKey: a.styleKey ?? 'default',
          layer: 'base',
          meta: { source: 'ai' },
        };
        doc.edges[id] = edge;
        res.addedEdges.push(id);
        res.log.push(`connect "${doc.nodes[from].text ?? from}" → "${doc.nodes[to].text ?? to}"${a.label ? ` (${a.label})` : ''}`);
        break;
      }
      case 'update_edge': {
        const id = alias(o.args.id);
        const e = doc.edges[id];
        if (!e) break;
        const a = o.args;
        if (a.label !== undefined) e.label = a.label;
        if (a.styleKey) e.styleKey = a.styleKey;
        if (a.routing) e.routing = a.routing;
        if (a.from) e.from = { ...e.from, node: alias(a.from) };
        if (a.to) e.to = { ...e.to, node: alias(a.to) };
        if (a.style) e.style = { ...(e.style ?? {}), ...a.style };
        touchEdge(id);
        res.log.push(`update connector${a.label !== undefined ? ` label "${a.label}"` : ''}`);
        break;
      }
      case 'delete_edges': {
        for (const raw of o.args.ids) {
          const id = alias(raw);
          if (!doc.edges[id]) continue;
          delete doc.edges[id];
          res.removedEdges.push(id);
          res.log.push('delete connector');
        }
        break;
      }
      case 'set_parent': {
        const parent = o.args.parent ? alias(o.args.parent) : null;
        for (const raw of o.args.ids) {
          const id = alias(raw);
          const n = doc.nodes[id];
          if (!n || id === parent) continue;
          if (parent && isAncestor(doc, id, parent)) continue;   // never build a cycle
          if (parent) n.parent = parent; else delete n.parent;
          touchNode(id);
        }
        res.log.push(parent ? `re-parent ${o.args.ids.length} shape(s)` : `release ${o.args.ids.length} shape(s)`);
        break;
      }
      case 'group_nodes': {
        const ids = o.args.ids.map(alias).filter((id) => doc.nodes[id]);
        if (!ids.length) break;
        const pad = o.args.padding ?? 24;
        const xs = ids.map((id) => doc.nodes[id].x);
        const ys = ids.map((id) => doc.nodes[id].y);
        const x2 = Math.max(...ids.map((id) => doc.nodes[id].x + doc.nodes[id].w));
        const y2 = Math.max(...ids.map((id) => doc.nodes[id].y + doc.nodes[id].h));
        const id = newId('n');
        if (o.args.id) res.idMap[o.args.id] = id;
        const kind = o.args.kind ?? 'group';
        doc.nodes[id] = {
          id, kind,
          x: Math.min(...xs) - pad, y: Math.min(...ys) - pad - (o.args.text ? 14 : 0),
          w: x2 - Math.min(...xs) + pad * 2,
          h: y2 - Math.min(...ys) + pad * 2 + (o.args.text ? 14 : 0),
          text: o.args.text ?? '',
          styleKey: kind, layer: 'base', meta: { source: 'ai' },
        };
        doc.order.unshift(id);
        res.addedNodes.push(id);
        for (const child of ids) { doc.nodes[child].parent = id; touchNode(child); }
        res.log.push(`group ${ids.length} shape(s)${o.args.text ? ` as "${o.args.text}"` : ''}`);
        break;
      }
      case 'align_nodes': {
        const ns = o.args.ids.map(alias).map((id) => doc.nodes[id]).filter(Boolean);
        if (ns.length < 2) break;
        const left = Math.min(...ns.map((n) => n.x));
        const right = Math.max(...ns.map((n) => n.x + n.w));
        const top = Math.min(...ns.map((n) => n.y));
        const bottom = Math.max(...ns.map((n) => n.y + n.h));
        for (const n of ns) {
          switch (o.args.mode) {
            case 'left': n.x = left; break;
            case 'right': n.x = right - n.w; break;
            case 'top': n.y = top; break;
            case 'bottom': n.y = bottom - n.h; break;
            case 'centerH': n.x = Math.round((left + right) / 2 - n.w / 2); break;
            case 'centerV': n.y = Math.round((top + bottom) / 2 - n.h / 2); break;
          }
          touchNode(n.id);
        }
        res.log.push(`align ${ns.length} shape(s) ${o.args.mode}`);
        break;
      }
      case 'distribute_nodes': {
        const ns = o.args.ids.map(alias).map((id) => doc.nodes[id]).filter(Boolean);
        if (ns.length < 3) break;
        const horiz = o.args.axis === 'x';
        ns.sort((a, b) => (horiz ? a.x - b.x : a.y - b.y));
        const first = ns[0];
        const last = ns[ns.length - 1];
        const span = horiz
          ? (last.x + last.w / 2) - (first.x + first.w / 2)
          : (last.y + last.h / 2) - (first.y + first.h / 2);
        const step = span / (ns.length - 1);
        ns.forEach((n, i) => {
          if (i === 0 || i === ns.length - 1) return;
          const centre = (horiz ? first.x + first.w / 2 : first.y + first.h / 2) + step * i;
          if (horiz) n.x = Math.round(centre - n.w / 2);
          else n.y = Math.round(centre - n.h / 2);
          touchNode(n.id);
        });
        res.log.push(`distribute ${ns.length} shape(s) along ${o.args.axis}`);
        break;
      }
      case 'style_nodes': {
        for (const raw of o.args.ids) {
          const n = doc.nodes[alias(raw)];
          if (!n) continue;
          if (o.args.styleKey) n.styleKey = o.args.styleKey;
          if (o.args.style) n.style = { ...(n.style ?? {}), ...o.args.style };
          touchNode(n.id);
        }
        res.log.push(`restyle ${o.args.ids.length} shape(s)`);
        break;
      }
      case 'style_edges': {
        for (const raw of o.args.ids) {
          const e = doc.edges[alias(raw)];
          if (!e) continue;
          if (o.args.styleKey) e.styleKey = o.args.styleKey;
          if (o.args.style) e.style = { ...(e.style ?? {}), ...o.args.style };
          touchEdge(e.id);
        }
        res.log.push(`restyle ${o.args.ids.length} connector(s)`);
        break;
      }
      case 'auto_layout': {
        const pos = opts.layout?.(doc, o.args ?? {});
        if (!pos) { res.log.push('tidy layout (skipped — no layout provider)'); break; }
        if (pos.refusal) { res.log.push(`tidy layout (refused — ${pos.refusal})`); break; }
        let moved = 0;
        let resized = 0;
        const movedIds = new Set<ID>();
        pos.forEach((p, id) => {
          const n = doc.nodes[id];
          if (!n || n.locked) return;
          const grew = (p.w !== undefined && p.w !== n.w) || (p.h !== undefined && p.h !== n.h);
          if (n.x === p.x && n.y === p.y && !grew) return;
          n.x = p.x; n.y = p.y;
          if (grew) {
            if (p.w !== undefined) n.w = p.w;
            if (p.h !== undefined) n.h = p.h;
            resized++;
          }
          touchNode(id);
          movedIds.add(id);
          moved++;
        });
        // bends drawn for the old arrangement would hold every connector of a
        // moved shape where the shape used to be (CONFORMANCE-1); the router
        // takes them now, as the canvas's Tidy does (`applyTidyPlan`)
        for (const e of Object.values(doc.edges)) {
          if (!e.waypoints?.length || e.locked) continue;
          if (!(e.from.node && movedIds.has(e.from.node)) && !(e.to.node && movedIds.has(e.to.node))) continue;
          delete e.waypoints;
          touchEdge(e.id);
        }
        res.log.push(`tidy layout (${moved} shape(s) moved${resized ? `, ${resized} container(s) refitted` : ''})`);
        break;
      }
      // ── the deterministic builders, callable as an intent instead of only
      // as the text-box's silent last resort (see builders.ts / critique.ts /
      // io/mermaid.ts — nothing below reimplements their logic, it only
      // expands into the SAME `add_node`/`connect`/`update_edge` ops those
      // modules already produce, applied by a nested call to this function).
      case 'diagram_from_text': {
        const built = builderPlan(doc, o.args.text, o.args.mode);
        if (!built?.ops.length) { res.log.push('diagram_from_text: nothing was drawn from that text'); break; }
        const sub = applyPlanTo(doc, built.ops, opts);
        res.addedNodes.push(...sub.addedNodes); res.addedEdges.push(...sub.addedEdges);
        res.changedNodes.push(...sub.changedNodes); res.changedEdges.push(...sub.changedEdges);
        res.removedNodes.push(...sub.removedNodes); res.removedEdges.push(...sub.removedEdges);
        res.log.push(`diagram_from_text (${built.mode}): ${built.notes.join(' ')}`);
        break;
      }
      case 'build_erd': {
        const a = o.args;
        const subOps: Op[] = [];
        for (const ent of a.entities) {
          const body = (ent.attributes ?? []).join('\n');
          const kind: ShapeKind = ent.weak ? 'erdWeakEntity' : 'erdEntity';
          const style = erdEntityStyle(undefined);
          const [w, h] = erdEntitySize({ text: ent.name, body, style });
          subOps.push({
            op: 'add_node',
            args: { id: ent.id ?? ent.name, kind, text: ent.name, style, w, h, ...(body ? { body } : {}) },
          });
        }
        (a.relationships ?? []).forEach((rel, i) => {
          const card = (rel.cardinality && cardinalityById(rel.cardinality)) || CARDINALITIES[1];
          const eid = `erd_rel_${i}`;
          subOps.push({ op: 'connect', args: { id: eid, from: rel.from, to: rel.to, ...(rel.label ? { label: rel.label } : {}) } });
          subOps.push({ op: 'update_edge', args: { id: eid, style: cardinalityPatch(undefined, card) } });
        });
        const sub = applyPlanTo(doc, subOps, opts);
        res.addedNodes.push(...sub.addedNodes); res.addedEdges.push(...sub.addedEdges);
        res.changedEdges.push(...sub.changedEdges);
        res.log.push(`build_erd: ${a.entities.length} entit${a.entities.length === 1 ? 'y' : 'ies'}, ${(a.relationships ?? []).length} relationship(s)`);
        break;
      }
      case 'build_table': {
        const a = o.args;
        const model = tableFromRows(a.rows, a.header !== false);
        const [w, h] = tableSize(model);
        const spot = a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : freeSpot(doc, w, h);
        const id = newId('n');
        if (a.id) res.idMap[a.id] = id;
        const node: DNode = {
          id, kind: 'table',
          x: Math.round(a.x ?? spot.x), y: Math.round(a.y ?? spot.y), w, h,
          ...(a.text ? { text: a.text } : {}),
          ...(a.parent ? { parent: alias(a.parent) } : {}),
          styleKey: 'table',
          layer: 'base',
          meta: { source: 'ai', [TABLE_META]: model },
        };
        doc.nodes[id] = node;
        doc.order.push(id);
        res.addedNodes.push(id);
        res.log.push(`build_table (${model.rows}×${model.cols})`);
        break;
      }
      case 'add_chart': {
        const a = o.args;
        const [dw, dh] = chartSize(a.chart);
        const w = a.w ?? dw;
        const h = a.h ?? dh;
        const spot = a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : freeSpot(doc, w, h);
        const id = newId('n');
        if (a.id) res.idMap[a.id] = id;
        const node = chartNode(id, a.chart, { x: a.x ?? spot.x, y: a.y ?? spot.y, w, h });
        if (a.parent) node.parent = alias(a.parent);
        node.meta = { source: 'ai' };
        doc.nodes[id] = node;
        doc.order.push(id);
        res.addedNodes.push(id);
        res.log.push(`add_chart (${chartTypeOf(a.chart)}${a.chart.title ? ` "${a.chart.title}"` : ''})`);
        break;
      }
      case 'set_table_cell': {
        const a = o.args;
        const id = alias(a.id);
        const n = doc.nodes[id];
        if (!n || n.kind !== 'table') { res.log.push(`set_table_cell: "${id}" is not a table`); break; }
        const model = readTable(n);
        const next = withCell(model, a.row, a.col, a.value);
        n.meta = { ...(n.meta ?? {}), [TABLE_META]: next };
        touchNode(id);
        res.log.push(`set cell [${a.row},${a.col}] on "${n.text ?? id}"`);
        break;
      }
      case 'set_node_data': {
        const a = o.args;
        const id = alias(a.id);
        const n = doc.nodes[id];
        if (!n) break;
        let data = readData(n);
        for (const [k, v] of Object.entries(a.data ?? {})) {
          const type = typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : guessType(String(v));
          data = setProp(data, k, type, v);
        }
        for (const k of a.clear ?? []) data = deleteProp(data, k);
        if (a.badge !== undefined) data = setBadge(data, a.badge === null ? undefined : a.badge);
        const meta = { ...(n.meta ?? {}) } as Record<string, unknown>;
        const payload = toMeta(data);
        if (payload) meta.data = payload; else delete meta.data;
        n.meta = Object.keys(meta).length ? meta : undefined;
        const badge = badgeText(data);
        if (badge) n.badge = badge; else if (n.badge !== undefined) delete n.badge;
        applyRules(doc);
        touchNode(id);
        res.log.push(`set data on "${n.text ?? id}"`);
        break;
      }
      case 'apply_format_rules': {
        const a = o.args;
        let rules: FormatRule[];
        if (a.rules) {
          const taken: string[] = a.rules.flatMap((r) => (r.id ? [r.id] : []));
          rules = a.rules.map((r) => {
            if (r.id) return { ...r, id: r.id };
            const id = nextRuleId(taken);
            taken.push(id);
            return { ...r, id };
          });
          const meta = { ...(doc.meta ?? {}) } as Record<string, unknown>;
          if (rules.length) meta[RULES_META] = rules; else delete meta[RULES_META];
          doc.meta = Object.keys(meta).length ? meta : undefined;
        } else {
          rules = readRules(doc);
        }
        const changed = applyRules(doc, rules);
        res.log.push(`apply_format_rules: ${rules.length} rule(s), ${changed} shape(s) changed`);
        break;
      }
      case 'import_mermaid': {
        const a = o.args;
        const parsed = mermaidToDoc(a.text, a.direction ? { direction: a.direction } : {});
        if (!parsed.ok) { res.log.push(`import_mermaid: ${parsed.error}`); break; }
        const subOps = docToOps(doc, parsed.doc, clearOffset(doc));
        if (!subOps.length) { res.log.push('import_mermaid: nothing to import'); break; }
        const sub = applyPlanTo(doc, subOps, opts);
        // a git graph's lanes carry what makes it one (`detectStructure`):
        // the op vocabulary has no node meta, so the mark is put back here
        const lanes = new Set(Object.values(parsed.doc.nodes).filter((n) => n.meta?.gitLane).map((n) => n.text));
        for (const id of lanes.size ? sub.addedNodes : []) {
          const n = doc.nodes[id];
          if (n && n.kind === 'group' && lanes.has(n.text)) n.meta = { ...(n.meta ?? {}), gitLane: true };
        }
        res.addedNodes.push(...sub.addedNodes); res.addedEdges.push(...sub.addedEdges);
        res.log.push(`import_mermaid: ${sub.addedNodes.length} shape(s), ${sub.addedEdges.length} connector(s)`
          + (parsed.warnings.length ? `, ${parsed.warnings.length} warning(s)` : ''));
        break;
      }
      case 'add_notes': {
        const have = new Set((doc.notes ?? []).map((n) => n.id));
        let k = (doc.notes?.length ?? 0) + 1;
        const added: DNote[] = [];
        for (const raw of o.args.notes) {
          const anchorId = raw.anchor.id ? (raw.anchor.type === 'node' ? alias(raw.anchor.id) : alias(raw.anchor.id)) : undefined;
          let type: 'node' | 'edge' | 'page' | 'group' = raw.anchor.type;
          if (type === 'node' && anchorId && isFrameNode(doc.nodes[anchorId])) type = 'group';
          while (have.has(`note_${k}`)) k++;
          const note = cleanNote({ ...raw, anchor: { type, id: anchorId } }, `note_${k}`);
          if (!note) continue;
          have.add(note.id);
          added.push(note);
        }
        if (added.length) doc.notes = [...(doc.notes ?? []), ...added];
        res.log.push(`added ${added.length} note(s)`);
        break;
      }
      case 'set_flow': {
        const edges = Object.values(doc.edges);
        const between = (a: string, b: string) => edges.find((e) => e.from.node === alias(a) && e.to.node === alias(b))
          ?? edges.find((e) => e.from.node === alias(b) && e.to.node === alias(a));
        // a bare node id continues from wherever the previous step arrived
        let prev: string[] = [];
        let stage = 0;
        const staged: string[] = [];
        for (const step of o.args.steps) {
          const found: string[] = [];
          const reached: string[] = [];
          for (const part of step.split('|').map((x) => x.trim()).filter(Boolean)) {
            const pair = part.split(/\s*-+>\s*/);
            let e: DEdge | undefined;
            if (pair.length === 2) e = between(pair[0], pair[1]);
            else if (doc.edges[alias(part)]) e = doc.edges[alias(part)];
            else if (doc.nodes[alias(part)]) {
              for (const from of prev) { e = between(from, part); if (e) break; }
              if (!e) reached.push(alias(part));
            }
            if (e) { found.push(e.id); if (e.to.node) reached.push(e.to.node); }
          }
          if (reached.length) prev = reached;
          if (!found.length) { if (!doc.nodes[alias(step)]) res.log.push(`set_flow: no connector for "${step}"`); continue; }
          for (const id of found) {
            const e = doc.edges[id];
            e.style = { ...(e.style ?? {}), flowStage: stage };
            touchEdge(id);
            staged.push(id);
          }
          stage++;
        }
        if (!staged.length) { res.log.push('set_flow: none of the steps named a connector'); break; }
        doc.flow = o.args.style ?? doc.flow ?? 'comet';
        doc.flowMode = o.args.mode ?? 'sequential';
        res.log.push(`flow order set: ${stage} step(s), ${staged.length} connector(s)`);
        break;
      }
      case 'set_document_info': {
        const a = o.args;
        if (a.title !== undefined) doc.title = a.title;
        if (a.kicker !== undefined) doc.kicker = a.kicker;
        if (a.badge !== undefined) doc.badge = a.badge;
        if (a.note !== undefined) doc.note = a.note;
        if (a.banner !== undefined) doc.banner = a.banner;
        else if (a.title || a.kicker) doc.banner = doc.banner ?? true;
        res.log.push('updated the page header');
        break;
      }
      case 'apply_critique_fix': {
        const a = o.args;
        const findings = critiqueDoc(doc);
        const matched = a.rule ? findings.filter((f) => f.rule === a.rule) : (a.all !== false ? findings : []);
        const subOps = allFixOps(matched);
        if (!subOps.length) { res.log.push(a.rule ? `apply_critique_fix: no fixable "${a.rule}" findings` : 'apply_critique_fix: nothing to fix'); break; }
        const sub = applyPlanTo(doc, subOps, opts);
        res.addedNodes.push(...sub.addedNodes); res.addedEdges.push(...sub.addedEdges);
        res.changedNodes.push(...sub.changedNodes); res.changedEdges.push(...sub.changedEdges);
        res.removedNodes.push(...sub.removedNodes); res.removedEdges.push(...sub.removedEdges);
        res.log.push(`apply_critique_fix: ${matched.length} finding(s) fixed`);
        break;
      }
    }
  }
  return res;
}

/** Non-mutating variant: deep-clones the document first. */
export function applyPlan(doc: Doc, ops: Op[], opts: ApplyOptions = {}): { doc: Doc; result: ApplyResult } {
  const next = structuredClone(doc) as Doc;
  const result = applyPlanTo(next, ops, opts);
  return { doc: next, result };
}

function isAncestor(doc: Doc, maybeAncestor: ID, of: ID): boolean {
  let cur: ID | undefined = of;
  const seen = new Set<ID>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (cur === maybeAncestor) return true;
    cur = doc.nodes[cur]?.parent;
  }
  return false;
}

// ───────────────────────────────────────────────── preview
export interface PlanDiff {
  added: DNode[];
  removed: DNode[];
  moved: { before: DNode; after: DNode }[];
  relabelled: { before: DNode; after: DNode }[];
  addedEdges: DEdge[];
  removedEdges: DEdge[];
  changedEdges: DEdge[];
}

/** Structural diff of two documents, matched on id — drives the ghost preview. */
export function planDiff(before: Doc, after: Doc): PlanDiff {
  const d: PlanDiff = { added: [], removed: [], moved: [], relabelled: [], addedEdges: [], removedEdges: [], changedEdges: [] };
  for (const n of Object.values(after.nodes)) {
    const b = before.nodes[n.id];
    if (!b) { d.added.push(n); continue; }
    if (b.x !== n.x || b.y !== n.y || b.w !== n.w || b.h !== n.h) d.moved.push({ before: b, after: n });
    if (b.text !== n.text || b.body !== n.body || b.kind !== n.kind) d.relabelled.push({ before: b, after: n });
  }
  for (const n of Object.values(before.nodes)) if (!after.nodes[n.id]) d.removed.push(n);
  for (const e of Object.values(after.edges)) {
    const b = before.edges[e.id];
    if (!b) d.addedEdges.push(e);
    else if (b.label !== e.label || b.styleKey !== e.styleKey || b.from.node !== e.from.node || b.to.node !== e.to.node) d.changedEdges.push(e);
  }
  for (const e of Object.values(before.edges)) if (!after.edges[e.id]) d.removedEdges.push(e);
  return d;
}

/**
 * A readable, one-line-per-op description of a plan (used in the preview list).
 * Ids declared earlier in the same plan resolve to the label they will carry,
 * so the preview never shows raw aliases.
 */
export function summarizePlan(doc: Doc, ops: Op[]): string[] {
  const pending = new Map<string, string>();
  for (const o of ops) {
    if (o.op === 'add_node' && o.args.id) pending.set(o.args.id, o.args.text || o.args.kind);
    if (o.op === 'group_nodes' && o.args.id) pending.set(o.args.id, o.args.text || o.args.kind || 'group');
  }
  const name = (id: string): string => doc.nodes[id]?.text || pending.get(id) || doc.nodes[id]?.kind || id;
  return ops.map((o) => {
    switch (o.op) {
      case 'add_node': return `Add ${o.args.kind} “${o.args.text}”`;
      case 'update_node': return `Update “${name(o.args.id)}”${o.args.text !== undefined ? ` → “${o.args.text}”` : ''}`;
      case 'delete_nodes': return `Delete ${o.args.ids.length} shape(s): ${o.args.ids.map(name).join(', ')}`;
      case 'morph_node': return `Turn “${name(o.args.id)}” into a ${o.args.kind}`;
      case 'connect': return `Connect “${name(o.args.from)}” → “${name(o.args.to)}”${o.args.label ? ` labelled “${o.args.label}”` : ''}`;
      case 'update_edge': return `Update connector${o.args.label !== undefined ? ` label → “${o.args.label}”` : ''}`;
      case 'delete_edges': return `Delete ${o.args.ids.length} connector(s)`;
      case 'set_parent': return o.args.parent ? `Move ${o.args.ids.length} shape(s) into “${name(o.args.parent)}”` : `Release ${o.args.ids.length} shape(s)`;
      case 'group_nodes': return `Group ${o.args.ids.length} shape(s)${o.args.text ? ` as “${o.args.text}”` : ''}`;
      case 'align_nodes': return `Align ${o.args.ids.length} shape(s) ${o.args.mode}`;
      case 'distribute_nodes': return `Distribute ${o.args.ids.length} shape(s) along ${o.args.axis}`;
      case 'style_nodes': return `Restyle ${o.args.ids.length} shape(s)${o.args.styleKey ? ` as ${o.args.styleKey}` : ''}`;
      case 'style_edges': return `Restyle ${o.args.ids.length} connector(s)${o.args.styleKey ? ` as ${o.args.styleKey}` : ''}`;
      case 'auto_layout': {
        const a = o.args ?? {};
        const how = a.algorithm && a.algorithm !== 'auto' ? `${a.algorithm} layout` : 'the best-fitting layout';
        const where = a.ids?.length ? ` for ${a.ids.length} shape(s)` : '';
        return `Tidy${where} with ${how}${a.direction ? `, ${a.direction}` : ''}`;
      }
      case 'diagram_from_text': return `Draw${o.args.mode ? ` a ${o.args.mode}` : ''} diagram from text`;
      case 'build_erd': return `Build an ERD: ${o.args.entities.length} entit${o.args.entities.length === 1 ? 'y' : 'ies'}`;
      case 'build_table': return `Add a ${o.args.rows.length}-row table`;
      case 'add_chart': return `Add a ${chartTypeOf(o.args.chart)} chart${o.args.chart.title ? ` “${o.args.chart.title}”` : ''}`;
      case 'set_table_cell': return `Set table cell [${o.args.row},${o.args.col}]`;
      case 'set_node_data': return `Set data on “${name(o.args.id)}”`;
      case 'apply_format_rules': return o.args.rules ? `Set ${o.args.rules.length} format rule(s)` : 'Re-apply format rules';
      case 'import_mermaid': return 'Import Mermaid diagram';
      case 'apply_critique_fix': return o.args.rule ? `Apply the "${o.args.rule}" fix` : 'Apply all critique fixes';
      case 'add_notes': return `Add ${o.args.notes.length} note(s)`;
      case 'set_flow': return `Set the flow order: ${o.args.steps.length} step(s)`;
      case 'set_document_info': return `Set the page header${o.args.title ? `: “${o.args.title}”` : ''}`;
    }
  });
}
