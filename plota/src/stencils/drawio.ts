/**
 * draw.io / mxGraph style strings for the stencil libraries and the additive
 * arrow heads. Kept here so `src/io/exportDrawio.ts` only has to spread three
 * maps rather than grow forty entries.
 */
import type { ArrowHead } from '../engine/types.ts';

/** the heads this module adds to the built-in set */
export type StencilArrowHead = Exclude<ArrowHead,
  'none' | 'arrow' | 'open' | 'triangle' | 'diamond' | 'circle' | 'bar'>;
import type { StencilKind } from './catalog.ts';

const mx = (s: string): string => s;

export const STENCIL_DRAWIO: Record<StencilKind, string> = {
  bpmnStart: mx('shape=mxgraph.bpmn.shape;html=1;verticalLabelPosition=bottom;verticalAlign=top;perimeter=ellipsePerimeter;outlineConnect=0;outline=standard;symbol=general'),
  bpmnIntermediate: mx('shape=mxgraph.bpmn.shape;html=1;verticalLabelPosition=bottom;verticalAlign=top;perimeter=ellipsePerimeter;outlineConnect=0;outline=throwing;symbol=general'),
  bpmnEnd: mx('shape=mxgraph.bpmn.shape;html=1;verticalLabelPosition=bottom;verticalAlign=top;perimeter=ellipsePerimeter;outlineConnect=0;outline=end;symbol=general'),
  bpmnTask: mx('rounded=1;whiteSpace=wrap;html=1;arcSize=12'),
  bpmnSubprocess: mx('rounded=1;whiteSpace=wrap;html=1;arcSize=12;verticalAlign=top'),
  bpmnGatewayExclusive: mx('shape=mxgraph.bpmn.shape;html=1;verticalLabelPosition=bottom;verticalAlign=top;perimeter=rhombusPerimeter;outline=none;symbol=exclusiveGw'),
  bpmnGatewayParallel: mx('shape=mxgraph.bpmn.shape;html=1;verticalLabelPosition=bottom;verticalAlign=top;perimeter=rhombusPerimeter;outline=none;symbol=parallelGw'),
  bpmnGatewayInclusive: mx('shape=mxgraph.bpmn.shape;html=1;verticalLabelPosition=bottom;verticalAlign=top;perimeter=rhombusPerimeter;outline=none;symbol=inclusiveGw'),
  bpmnGatewayEvent: mx('shape=mxgraph.bpmn.shape;html=1;verticalLabelPosition=bottom;verticalAlign=top;perimeter=rhombusPerimeter;outline=none;symbol=multiple'),
  bpmnDataObject: mx('shape=note;whiteSpace=wrap;html=1;size=14'),
  bpmnDataStore: mx('shape=datastore;whiteSpace=wrap;html=1'),
  bpmnPool: mx('swimlane;html=1;horizontal=0;startSize=30;whiteSpace=wrap'),
  bpmnLane: mx('swimlane;html=1;horizontal=0;startSize=24;whiteSpace=wrap'),
  bpmnAnnotation: mx('shape=mxgraph.bpmn.shape;html=1;whiteSpace=wrap;align=left;verticalAlign=top;outline=none;symbol=annotation1'),
  umlClass: mx('swimlane;html=1;fontStyle=1;childLayout=stackLayout;horizontal=1;startSize=26;horizontalStack=0;whiteSpace=wrap'),
  umlInterface: mx('swimlane;html=1;fontStyle=2;childLayout=stackLayout;horizontal=1;startSize=26;horizontalStack=0;whiteSpace=wrap'),
  umlPackage: mx('shape=folder;fontStyle=1;tabWidth=80;tabHeight=22;tabPosition=left;html=1;whiteSpace=wrap;verticalAlign=top'),
  umlComponent: mx('html=1;whiteSpace=wrap;shape=module;jettyWidth=14;jettyHeight=6'),
  umlActor: mx('shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0'),
  umlUseCase: mx('ellipse;whiteSpace=wrap;html=1'),
  umlNote: mx('shape=note;whiteSpace=wrap;html=1;size=16;align=left;verticalAlign=top'),
  erdEntity: mx('swimlane;html=1;fontStyle=1;childLayout=stackLayout;horizontal=1;startSize=26;horizontalStack=0;whiteSpace=wrap'),
  erdWeakEntity: mx('swimlane;html=1;fontStyle=1;childLayout=stackLayout;horizontal=1;startSize=26;horizontalStack=0;whiteSpace=wrap;double=1'),
  erdRelationship: mx('rhombus;whiteSpace=wrap;html=1'),
  netServer: mx('shape=mxgraph.networks.server;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netRack: mx('shape=mxgraph.rack.general.1u_rack_server;html=1;verticalLabelPosition=bottom;verticalAlign=top'),
  netRouter: mx('shape=mxgraph.networks.router;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netSwitch: mx('shape=mxgraph.networks.switch;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netFirewall: mx('shape=mxgraph.networks.firewall;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netLoadBalancer: mx('shape=mxgraph.networks.load_balancer;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netStorage: mx('shape=mxgraph.networks.storage;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netVm: mx('shape=mxgraph.networks.virtual_machine;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netContainer: mx('rounded=1;whiteSpace=wrap;html=1;arcSize=8;verticalLabelPosition=bottom;verticalAlign=top'),
  netCluster: mx('shape=mxgraph.networks.rack;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netCloud: mx('ellipse;shape=cloud;whiteSpace=wrap;html=1'),
  netMobile: mx('shape=mxgraph.networks.mobile;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netLaptop: mx('shape=mxgraph.networks.laptop;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  netPrinter: mx('shape=mxgraph.networks.printer;html=1;verticalLabelPosition=bottom;verticalAlign=top;outlineConnect=0'),
  // draw.io draws an image node with the caption below it — the same reading
  // order the tile has here, so a round-trip keeps the glyph big and the label
  // underneath rather than collapsing to a captioned box.
  cloudTile: mx('image;html=1;labelPosition=center;verticalLabelPosition=bottom;verticalAlign=top;imageAspect=1;aspect=fixed'),
  table: mx('shape=table;startSize=0;container=0;collapsible=0;childLayout=tableLayout;html=1;whiteSpace=wrap'),
};

/** draw.io arrow names for the additive heads. */
export const STENCIL_ARROW: Record<StencilArrowHead, string> = {
  generalization: 'block',
  aggregation: 'diamond',
  composition: 'diamond',
  crowOne: 'ERone',
  crowMany: 'ERmany',
  crowZeroOne: 'ERzeroToOne',
  crowOneMany: 'ERoneToMany',
  crowZeroMany: 'ERmandOne',
};

export const STENCIL_ARROW_FILL: Record<StencilArrowHead, number> = {
  generalization: 0, aggregation: 0, composition: 1,
  crowOne: 0, crowMany: 0, crowZeroOne: 0, crowOneMany: 0, crowZeroMany: 0,
};
