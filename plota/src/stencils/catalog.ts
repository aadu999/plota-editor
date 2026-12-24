/**
 * The stencil catalogue: every shape the libraries add, its category, its
 * search keywords and the default style it is dropped with.
 *
 * `src/engine/theme.ts` belongs to another module, so none of these kinds have
 * a theme entry. The renderer falls back to the `process` style for an unknown
 * kind (which is legible but wrong), so every stencil carries its own default
 * here and `stencilDefaultStyle()` is applied as a per-node override whenever a
 * stencil node is created. A document that *does* grow theme entries later
 * still wins, because the user's own overrides are the only thing we write.
 */
import type { NodeStyle, ShapeKind } from '../engine/types.ts';
import type { ShapeDef } from '../engine/shapes.ts';
import { clamp, rrPath, safeH, safeW } from './geom.ts';
import { BPMN_SHAPES } from './bpmn.ts';
import { UML_SHAPES } from './uml.ts';
import { ERD_SHAPES, erdEntitySize } from './erd.ts';
import { NETWORK_SHAPES } from './network.ts';
import { CLOUD_SHAPES } from './cloudTile.ts';
import { readTable, tableDecor } from './table.ts';
import { nodeAt } from './nodeContext.ts';

const FONT = "'Inter Display', Inter, -apple-system, system-ui, sans-serif";
const INK = '#0B1F3A';
const SLATE = '#4B5C6E';

const TABLE_SHAPE: ShapeDef = {
  label: 'Table', group: 'basic', size: [440, 150],
  path: (r) => rrPath(r, 2),
  decor: (r) => {
    const node = nodeAt(r);
    return tableDecor(r, readTable(node), node?.style?.color ?? INK);
  },
  // the grid owns the interior, so the node's own label lives above it
  inset: (r) => ({ x: r.x, y: r.y - clamp(safeH(r) * 0.16, 18, 26), w: safeW(r), h: clamp(safeH(r) * 0.16, 18, 24) }),
};

/** Every shape kind these libraries contribute. */
export const STENCIL_SHAPES = {
  ...BPMN_SHAPES, ...UML_SHAPES, ...ERD_SHAPES, ...NETWORK_SHAPES, ...CLOUD_SHAPES,
  table: TABLE_SHAPE,
} as Record<StencilKind, ShapeDef>;

export type StencilKind = Extract<ShapeKind,
  | 'bpmnStart' | 'bpmnIntermediate' | 'bpmnEnd' | 'bpmnTask' | 'bpmnSubprocess'
  | 'bpmnGatewayExclusive' | 'bpmnGatewayParallel' | 'bpmnGatewayInclusive' | 'bpmnGatewayEvent'
  | 'bpmnDataObject' | 'bpmnDataStore' | 'bpmnPool' | 'bpmnLane' | 'bpmnAnnotation'
  | 'umlClass' | 'umlInterface' | 'umlPackage' | 'umlComponent' | 'umlActor' | 'umlUseCase' | 'umlNote'
  | 'erdEntity' | 'erdWeakEntity' | 'erdRelationship'
  | 'netServer' | 'netRack' | 'netRouter' | 'netSwitch' | 'netFirewall' | 'netLoadBalancer'
  | 'netStorage' | 'netVm' | 'netContainer' | 'netCluster' | 'netCloud' | 'netMobile'
  | 'netLaptop' | 'netPrinter'
  | 'table'
  | 'cloudTile'>;

export const STENCIL_KINDS = Object.keys(STENCIL_SHAPES) as StencilKind[];

export const isStencilKind = (k: string): k is StencilKind =>
  Object.prototype.hasOwnProperty.call(STENCIL_SHAPES, k);

// ───────────────────────────────────────────────── categories
export interface StencilCategory { id: string; title: string; kinds: StencilKind[] }

export const STENCIL_CATEGORIES: StencilCategory[] = [
  { id: 'bpmn', title: 'BPMN 2.0', kinds: Object.keys(BPMN_SHAPES) as StencilKind[] },
  { id: 'uml', title: 'UML', kinds: Object.keys(UML_SHAPES) as StencilKind[] },
  { id: 'erd', title: 'ERD', kinds: Object.keys(ERD_SHAPES) as StencilKind[] },
  { id: 'net', title: 'Network & infrastructure', kinds: Object.keys(NETWORK_SHAPES) as StencilKind[] },
  { id: 'data', title: 'Data', kinds: ['table'] },
  { id: 'cloud', title: 'Cloud', kinds: Object.keys(CLOUD_SHAPES) as StencilKind[] },
];

export const STENCIL_KEYWORDS: Partial<Record<StencilKind, string>> = {
  bpmnStart: 'bpmn event trigger begin', bpmnIntermediate: 'bpmn event timer catch throw',
  bpmnEnd: 'bpmn event terminate finish', bpmnTask: 'bpmn activity work step',
  bpmnSubprocess: 'bpmn collapsed activity expanded',
  bpmnGatewayExclusive: 'bpmn xor decision branch gateway',
  bpmnGatewayParallel: 'bpmn and fork join gateway',
  bpmnGatewayInclusive: 'bpmn or gateway',
  bpmnGatewayEvent: 'bpmn event based gateway race',
  bpmnDataObject: 'bpmn artefact artifact document',
  bpmnDataStore: 'bpmn database persistence',
  bpmnPool: 'bpmn participant swimlane container',
  bpmnLane: 'bpmn swimlane role band',
  bpmnAnnotation: 'bpmn comment text note',
  umlClass: 'uml class attributes operations members',
  umlInterface: 'uml interface stereotype contract',
  umlPackage: 'uml package namespace folder',
  umlComponent: 'uml component module',
  umlActor: 'uml actor stick figure user role',
  umlUseCase: 'uml use case oval scenario',
  umlNote: 'uml note comment anchor',
  erdEntity: 'erd entity table relation',
  erdWeakEntity: 'erd weak entity dependent',
  erdRelationship: 'erd relationship diamond join',
  netServer: 'network server host machine',
  netRack: 'network rack cabinet datacenter',
  netRouter: 'network router gateway',
  netSwitch: 'network switch hub',
  netFirewall: 'network firewall security brick',
  netLoadBalancer: 'network load balancer lb traffic',
  netStorage: 'network storage nas san disk',
  netVm: 'network virtual machine hypervisor vm',
  netContainer: 'network container docker pod',
  netCluster: 'network cluster kubernetes nodes',
  netCloud: 'network internet cloud wan',
  netMobile: 'network mobile phone handset device',
  netLaptop: 'network laptop client workstation',
  netPrinter: 'network printer peripheral',
  table: 'table grid rows columns spreadsheet matrix',
  cloudTile: 'cloud service tile icon aws azure gcp big glyph caption',
};

// ───────────────────────────────────────────────── default styles
const base: NodeStyle = {
  strokeWidth: 1.5, shadow: false, color: INK, fontSize: 13.5, fontWeight: 650,
  fontFamily: FONT, align: 'center', valign: 'middle', bodyColor: SLATE, bodySize: 11.5,
};
const glyph: NodeStyle = { ...base, fill: '#FFFFFF', stroke: '#31506E', fontSize: 12, fontWeight: 600, shadow: false };
const bpmn: NodeStyle = { ...base, fill: '#FFFFFF', stroke: '#3A5977' };
const event: NodeStyle = { ...bpmn, fill: '#FFFFFF', fontSize: 12, fontWeight: 600 };
const uml: NodeStyle = { ...base, fill: '#FFFFFF', stroke: '#33465A', align: 'left', valign: 'top', fontSize: 13, bodySize: 11.5 };

const STYLE: Partial<Record<StencilKind, NodeStyle>> = {
  bpmnStart: { ...event, stroke: '#15803D' },
  bpmnIntermediate: { ...event, stroke: '#B45309' },
  bpmnEnd: { ...event, stroke: '#B91C1C' },
  bpmnTask: { ...bpmn, fill: '#F7FAFD', shadow: true },
  bpmnSubprocess: { ...bpmn, fill: '#F7FAFD', shadow: true },
  bpmnGatewayExclusive: { ...bpmn, fill: '#FFFBEB', stroke: '#B45309' },
  bpmnGatewayParallel: { ...bpmn, fill: '#FFFBEB', stroke: '#B45309' },
  bpmnGatewayInclusive: { ...bpmn, fill: '#FFFBEB', stroke: '#B45309' },
  bpmnGatewayEvent: { ...bpmn, fill: '#FFFBEB', stroke: '#B45309' },
  bpmnDataObject: { ...bpmn, fill: '#FFFFFF', fontSize: 11.5 },
  bpmnDataStore: { ...bpmn, fill: '#F5F1FE', stroke: '#6D28D9' },
  bpmnPool: { ...bpmn, fill: 'none', stroke: '#7B8FA3', fontSize: 12, fontWeight: 700 },
  bpmnLane: { ...bpmn, fill: 'none', stroke: '#9DB0C2', fontSize: 11.5, fontWeight: 600 },
  bpmnAnnotation: { ...bpmn, fill: 'none', stroke: '#7B8FA3', align: 'left', valign: 'top', fontWeight: 400, fontSize: 12 },
  umlClass: uml,
  umlInterface: uml,
  umlPackage: { ...uml, fill: '#FBFCFE' },
  umlComponent: uml,
  umlActor: { ...base, fill: 'none', stroke: INK, strokeWidth: 1.8, fontSize: 12 },
  umlUseCase: { ...base, fill: '#FFFFFF', stroke: '#33465A' },
  umlNote: { ...base, fill: '#FFFDF3', stroke: '#E0C87A', align: 'left', valign: 'top', fontWeight: 400, fontSize: 12, color: SLATE },
  // the ERD stencil draws the attribute list itself (see erd.ts), so the
  // shared label renderer must not paint the body a second time
  erdEntity: { ...uml, fill: '#FFFFFF', stroke: '#0E4C6B', bodyColor: 'none' },
  erdWeakEntity: { ...uml, fill: '#FFFFFF', stroke: '#0E4C6B', bodyColor: 'none' },
  erdRelationship: { ...base, fill: '#F2F7FB', stroke: '#0E4C6B', fontSize: 12 },
  table: { ...base, fill: '#FFFFFF', stroke: '#8FA3B6', align: 'left', valign: 'middle', fontSize: 12.5, fontWeight: 700 },
  // the glyph is the node's content, so no plate gets in its way — identical
  // to the `cloudTile` entry in engine/theme.ts, which is what a DSL-built
  // tile resolves against
  cloudTile: { ...base, fill: 'none', stroke: 'none', strokeWidth: 0, shadow: false,
    iconOnly: true, fontSize: 12.5, fontWeight: 600, align: 'center', valign: 'middle' },
};

/**
 * Placeholder text a freshly dropped stencil carries. It matters for the
 * content-driven shapes: a UML class with no name would render its members in
 * the name compartment. Anything not listed drops empty.
 */
const TEXT: Partial<Record<StencilKind, string>> = {
  bpmnTask: 'Task', bpmnSubprocess: 'Sub-process',
  umlClass: 'Class', umlInterface: 'Interface', umlPackage: 'Package',
  umlComponent: 'Component', umlActor: 'Actor', umlUseCase: 'Use case',
  erdEntity: 'Entity', erdWeakEntity: 'Weak entity', erdRelationship: 'relates',
  netServer: 'Server', netRack: 'Rack', netRouter: 'Router', netSwitch: 'Switch',
  netFirewall: 'Firewall', netLoadBalancer: 'Load balancer', netStorage: 'Storage',
  netVm: 'VM', netContainer: 'Container', netCluster: 'Cluster', netCloud: 'Internet',
  netMobile: 'Mobile', netLaptop: 'Laptop', netPrinter: 'Printer',
  cloudTile: 'Service',
};

/** Placeholder attribute list, for the shapes whose body is structured. */
const BODY: Partial<Record<StencilKind, string>> = {
  erdEntity: 'PK id: uuid\nname: text',
  erdWeakEntity: 'PK id: uuid\nFK parent_id: uuid',
};

export const stencilDefaultBody = (kind: string): string | undefined =>
  (isStencilKind(kind) ? BODY[kind] : undefined);

/**
 * Extra node fields a stencil wants when it is dropped — today the ERD
 * entities, which arrive with a starter attribute list and a size that fits it.
 */
export function stencilDropPatch(kind: string): { body?: string; w?: number; h?: number } {
  const body = stencilDefaultBody(kind);
  if (!body || !isStencilKind(kind)) return {};
  const style = stencilDefaultStyle(kind);
  const [w, h] = erdEntitySize({ text: stencilDefaultText(kind), body, style }, kind === 'erdWeakEntity');
  return { body, w, h };
}

export const stencilDefaultText = (kind: string): string | undefined =>
  (isStencilKind(kind) ? TEXT[kind] : undefined);

/** The style a freshly dropped stencil node carries. */
export function stencilDefaultStyle(kind: string): NodeStyle | undefined {
  if (!isStencilKind(kind)) return undefined;
  return { ...(STYLE[kind] ?? glyph) };
}

/** Label shown in the palette and the inspector. */
export const stencilLabel = (kind: string): string =>
  (isStencilKind(kind) ? STENCIL_SHAPES[kind].label : kind);

/** Natural drop size. */
export const stencilSize = (kind: StencilKind): [number, number] =>
  STENCIL_SHAPES[kind].size ?? [160, 90];
