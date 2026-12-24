/**
 * Vision-based Diagram Import Engine for Plota
 * Parses architecture diagrams, flowcharts, and whiteboard sketches from bitmap images
 * (PNG, JPG, WebP) into fully editable, grouped Plota documents with real cloud tiles and preserved layout.
 *
 * Uses offline YOLO11n object detection + RapidOCR text extraction to recover:
 * - Nested hierarchical containers (kind: 'group')
 * - Cloud service tiles and vendor marks (kind: 'cloudTile', image: { src })
 * - Child-parent containment tree (node.parent = container.id)
 * - Directed architectural flow connectors (edges)
 */

import type { DEdge, DNode, ID, PortSide, ShapeKind } from '../engine/types.ts';
import type { ImportedDiagram } from './importedDiagram.ts';
import type { AssetTable } from '../assets/images.ts';
import { fitDiagram } from './importedDiagram.ts';
import { resolveIcon } from '../dsl/icons.ts';
import { classifyRegionRole, inferDiagramTypeAndLegend, normalizeVisionText, resolveVisionServiceIcon } from './visionKnowledgeBase.ts';
import { solvePostAutoFitLayout } from './visionLayoutSolver.ts';

const UNKNOWN_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect x="4" y="4" width="56" height="56" rx="12" fill="#F1F5F9" stroke="#94A3B8" stroke-width="2.5" stroke-dasharray="5 4"/><text x="32" y="42" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="30" font-weight="700" fill="#475569">?</text></svg>`;
const UNKNOWN_ICON_DATA_URL = toBase64SvgDataUrl(`data:image/svg+xml;utf8,${encodeURIComponent(UNKNOWN_ICON_SVG)}`);

export interface VisionImportOptions {
  modelPath?: string;
  pythonPath?: string;
  confidence?: number;
}

export type VisionNodeShape = ShapeKind | 'box' | 'diamond' | 'pill' | 'roundRect';

export interface VisionNodeStyle {
  stroke?: string;
  strokeWidth?: number;
  fill?: string;
  fillOpacity?: number;
}

export interface RawVisionSpec {
  title: string;
  kicker?: string;
  width?: number;
  height?: number;
  diagramType?: string;
  legend?: Array<[string, string]>;
  containers: Array<{
    id: string;
    text: string;
    parent?: string;
    icon?: string;
    box?: [number, number, number, number];
    style?: {
      stroke?: string;
      strokeWidth?: number;
      strokeStyle?: 'solid' | 'dashed';
      fill?: string;
      fillOpacity?: number;
    };
  }>;
  nodes: Array<{
    id: string;
    text: string;
    parent?: string;
    icon?: string;
    shape?: VisionNodeShape;
    style?: VisionNodeStyle;
    box?: [number, number, number, number];
  }>;
  edges: Array<{
    from: string;
    to: string;
    label?: string;
    style?: {
      stroke?: string;
      strokeWidth?: number;
      strokeStyle?: 'solid' | 'dashed';
    };
  }>;
}

function normalizeVisionShape(shape: VisionNodeShape): ShapeKind {
  switch (shape) {
    case 'diamond':
      return 'decision';
    case 'pill':
      return 'start';
    case 'box':
    case 'roundRect':
      return 'process';
    default:
      return shape;
  }
}

function isLightHex(hex?: string): boolean {
  if (!hex || !hex.startsWith('#') || (hex.length !== 7 && hex.length !== 4)) return false;
  const full = hex.length === 4
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const r = parseInt(full.slice(1, 3), 16);
  const g = parseInt(full.slice(3, 5), 16);
  const b = parseInt(full.slice(5, 7), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  return 0.299 * r + 0.587 * g + 0.114 * b > 165;
}

export function toBase64SvgDataUrl(src: string): string {
  if (src.startsWith('data:image/svg+xml;') && !src.startsWith('data:image/svg+xml;base64,')) {
    const comma = src.indexOf(',');
    if (comma > 0) {
      try {
        const decoded = decodeURIComponent(src.slice(comma + 1));
        const g = globalThis as { btoa?: (s: string) => string; Buffer?: { from(s: string, e: string): { toString(e: string): string } } };
        const b64 = g.Buffer
          ? g.Buffer.from(decoded, 'utf8').toString('base64')
          : g.btoa
            ? g.btoa(unescape(encodeURIComponent(decoded)))
            : null;
        if (b64) return `data:image/svg+xml;base64,${b64}`;
      } catch {
        /* keep original */
      }
    }
  }
  return src;
}

/**
 * Convert raw vision spec into Plota's native ImportedDiagram structure with full grouping,
 * authentic cloud tiles, collision resolution, and container boundary fitting.
 */
export function specToImportedDiagram(spec: RawVisionSpec): ImportedDiagram {
  const nodes: Record<ID, DNode> = {};
  const edges: Record<ID, DEdge> = {};
  const order: ID[] = [];
  const assets: AssetTable = {};

  // 1. Create Container Groups (kind: 'group')
  for (const c of spec.containers) {
    const cId = c.id;
    order.push(cId);
    const box = c.box || [0, 0, 400, 300];
    const badgeResolved = c.icon ? resolveIcon(c.icon) : undefined;
    let badgeImage: DNode['image'];
    if (badgeResolved) {
      const badgeAssetId = `asset_group_${cId}`;
      const badgeSrc = toBase64SvgDataUrl(badgeResolved.src);
      assets[badgeAssetId] = { id: badgeAssetId, src: badgeSrc, w: 24, h: 24, mime: 'image/svg+xml' };
      badgeImage = {
        src: badgeSrc,
        assetId: badgeAssetId,
        fit: 'contain',
        alt: badgeResolved.name,
        naturalW: 24,
        naturalH: 24,
      };
    }
    nodes[cId] = {
      id: cId,
      kind: 'group',
      meta: {
        dsl: cId,
        dslGroup: true,
        ...(c.icon ? { iconWord: c.icon } : {}),
      },
      x: Math.round(box[0]),
      y: Math.round(box[1]),
      w: Math.max(80, Math.round(box[2])),
      h: Math.max(60, Math.round(box[3])),
      text: normalizeVisionText(c.text) || c.text,
      ...(c.parent ? { parent: c.parent } : {}),
      ...(badgeImage ? { image: badgeImage } : {}),
      style: {
        valign: 'top',
        align: 'left',
        strokeStyle: c.style?.strokeStyle ?? 'dashed',
        strokeWidth: c.style?.strokeWidth ?? 1.5,
        ...(c.style?.stroke ? { stroke: c.style.stroke } : {}),
        ...(c.style?.fill ? { fill: c.style.fill } : {}),
        fillOpacity: c.style?.fillOpacity ?? 0.05,
      },
    };
  }

  // 2. Create Service & Flowchart Nodes
  const hasCloudIcons =
    // an untitled region ("Group N") is no evidence of a cloud diagram
    spec.containers.some((c) => !/^Group \d+$/.test(c.text)) ||
    spec.nodes.some((node) => {
      if (node.shape) return false;
      const k = node.icon || resolveVisionServiceIcon(node.text) || '';
      return /^(aws|azure|gcp)-/.test(k);
    });
  const missingIconLabels: string[] = [];
  for (const n of spec.nodes) {
    const nId = n.id;
    const cleanText = normalizeVisionText(n.text) || n.text;
    const box = n.box || [100, 100, 148, 164];
    const cx = box[0] + box[2] / 2;
    const cy = box[1] + box[3] / 2;

    if (n.shape) {
      order.push(nId);
      const kind = normalizeVisionShape(n.shape);
      const shapeW = 156;
      const shapeH = kind === 'decision' ? 92 : 64;
      const needsDarkText = kind === 'start' && isLightHex(n.style?.fill);
      const style = n.style || needsDarkText
        ? {
            ...n.style,
            ...(needsDarkText ? { color: '#1E293B' } : {}),
          }
        : undefined;

      nodes[nId] = {
        id: nId,
        kind,
        styleKey: kind,
        meta: { dsl: nId },
        ...(n.parent ? { parent: n.parent } : {}),
        x: Math.round(cx - shapeW / 2),
        y: Math.round(cy - shapeH / 2),
        w: shapeW,
        h: shapeH,
        text: cleanText,
        ...(style ? { style } : {}),
      };
      continue;
    }

    const iconKey = n.icon || resolveVisionServiceIcon(cleanText);
    const resolved = iconKey ? resolveIcon(iconKey) : undefined;
    const hasExactBox = Boolean(n.box && n.box[2] > 0 && n.box[3] > 0);
    const minTileW = spec.nodes.length <= 24 ? 136 : 64;
    const minTileH = spec.nodes.length <= 24 ? 152 : 72;
    const tileW = hasExactBox ? Math.max(minTileW, Math.round(box[2])) : 148;
    const tileH = hasExactBox ? Math.max(minTileH, Math.round(box[3])) : 164;

    const isTierSubLabel =
      classifyRegionRole(cleanText) === 'container' ||
      /^(?:database|application|analytics|highly\s*available\s*connection)$/i.test(cleanText.trim());
    if (!resolved && n.parent && nodes[n.parent] && isTierSubLabel) {
      const parentNode = nodes[n.parent];
      if (!parentNode.text || /^(Container|Group \d+)$/i.test(parentNode.text.trim())) {
        parentNode.text = cleanText;
      }
      continue;
    }

    order.push(nId);
    if (resolved) {
      const assetId = `asset_${nId}`;
      const safeSrc = toBase64SvgDataUrl(resolved.src);
      assets[assetId] = { id: assetId, src: safeSrc, w: 24, h: 24, mime: 'image/svg+xml' };

      nodes[nId] = {
        id: nId,
        kind: 'cloudTile',
        styleKey: 'cloudTile',
        meta: {
          iconWord: iconKey,
          dsl: nId,
        },
        ...(n.parent ? { parent: n.parent } : {}),
        x: Math.round(cx - tileW / 2),
        y: Math.round(cy - tileH / 2),
        w: tileW,
        h: tileH,
        text: cleanText,
        image: {
          src: safeSrc,
          assetId,
          fit: 'contain',
          alt: resolved.name,
          naturalW: 24,
          naturalH: 24,
        },
      };
    } else if (!hasCloudIcons) {
      const boxW = 156;
      const boxH = 64;
      nodes[nId] = {
        id: nId,
        kind: 'process',
        styleKey: 'process',
        meta: { dsl: nId },
        ...(n.parent ? { parent: n.parent } : {}),
        x: Math.round(cx - boxW / 2),
        y: Math.round(cy - boxH / 2),
        w: boxW,
        h: boxH,
        text: cleanText,
        ...(n.style ? { style: { ...n.style } } : {}),
      };
    } else {
      const assetId = `asset_${nId}_unknown`;
      assets[assetId] = { id: assetId, src: UNKNOWN_ICON_DATA_URL, w: 64, h: 64, mime: 'image/svg+xml' };
      missingIconLabels.push(n.text);

      nodes[nId] = {
        id: nId,
        kind: 'cloudTile',
        styleKey: 'cloudTile',
        meta: {
          dsl: nId,
          missingIcon: true,
        },
        ...(n.parent ? { parent: n.parent } : {}),
        x: Math.round(cx - tileW / 2),
        y: Math.round(cy - tileH / 2),
        w: tileW,
        h: tileH,
        text: `${cleanText} (?)`,
        image: {
          src: UNKNOWN_ICON_DATA_URL,
          assetId,
          fit: 'contain',
          alt: 'Missing icon — select to update',
          naturalW: 64,
          naturalH: 64,
        },
      };
    }
  }

  // 3. Same-parent Collision Resolution Pass on leaf nodes (avoid drifting across containers)
  const leafNodes = Object.values(nodes).filter((n) => n.kind !== 'group');
  const GAP_X = 10;
  const GAP_Y = 10;

  let changed = true;
  let passes = 0;
  while (changed && passes < 30) {
    changed = false;
    passes++;
    for (let i = 0; i < leafNodes.length; i++) {
      for (let j = i + 1; j < leafNodes.length; j++) {
        const a = leafNodes[i];
        const b = leafNodes[j];
        if ((a.parent ?? '') !== (b.parent ?? '')) continue;
        const noOverlap =
          b.x >= a.x + a.w + GAP_X ||
          a.x >= b.x + b.w + GAP_X ||
          b.y >= a.y + a.h + GAP_Y ||
          a.y >= b.y + b.h + GAP_Y;
        if (!noOverlap) {
          changed = true;
          const acx = a.x + a.w / 2;
          const acy = a.y + a.h / 2;
          const bcx = b.x + b.w / 2;
          const bcy = b.y + b.h / 2;
          const dx = bcx - acx;
          const dy = bcy - acy;
          // Prefer vertical separation for vertically stacked siblings
          if (Math.abs(dx) < Math.min(a.w, b.w) * 0.35 && a.y !== b.y) {
            if (dy >= 0) b.y = a.y + a.h + GAP_Y;
            else a.y = b.y + b.h + GAP_Y;
          } else if (Math.abs(dx) >= Math.abs(dy)) {
            if (dx >= 0) b.x = a.x + a.w + GAP_X;
            else a.x = b.x + b.w + GAP_X;
          } else {
            if (dy >= 0) b.y = a.y + a.h + GAP_Y;
            else a.y = b.y + b.h + GAP_Y;
          }
        }
      }
    }
  }

  // 4. Container Auto-Fit Pass (Bottom-up: deepest containers first)
  function depthOf(cId: string): number {
    let d = 0;
    let cur = nodes[cId]?.parent;
    const visited = new Set<string>();
    while (cur && nodes[cur] && !visited.has(cur)) {
      d++;
      visited.add(cur);
      cur = nodes[cur].parent;
    }
    return d;
  }

  const containerIds = Object.keys(nodes).filter((id) => nodes[id].kind === 'group');
  // Ensure paint/hit order has outer containers before inner subgroups before leaf nodes
  const shallowFirst = [...containerIds].sort((a, b) => depthOf(a) - depthOf(b));
  const containerSet = new Set(containerIds);
  const leafOrder = order.filter((id) => !containerSet.has(id));
  order.length = 0;
  order.push(...shallowFirst, ...leafOrder);

  containerIds.sort((a, b) => depthOf(b) - depthOf(a));

  const PAD_X = 14;
  const PAD_Y = 14;
  const HEADER_H = 26;

  for (const cId of containerIds) {
    const c = nodes[cId];
    // direct children includes leaf nodes AND child sub-containers
    const directChildren = Object.values(nodes).filter((n) => n.parent === cId && n.id !== cId);
    if (directChildren.length > 0) {
      const minX = Math.min(...directChildren.map((ch) => ch.x));
      const minY = Math.min(...directChildren.map((ch) => ch.y));
      const maxX = Math.max(...directChildren.map((ch) => ch.x + ch.w));
      const maxY = Math.max(...directChildren.map((ch) => ch.y + ch.h));

      const oldRight = c.x + c.w;
      const oldBottom = c.y + c.h;
      if (minX - PAD_X < c.x) c.x = minX - PAD_X;
      if (minY - PAD_Y - HEADER_H < c.y) c.y = minY - PAD_Y - HEADER_H;
      c.w = Math.max(oldRight, maxX + PAD_X) - c.x;
      c.h = Math.max(oldBottom, maxY + PAD_Y) - c.y;
    }
  }

  // Prevent negative coordinates from pushing containers/nodes into the dark top banner
  const fittedNodes = Object.values(nodes);
  if (fittedNodes.length) {
    const minAllX = Math.min(...fittedNodes.map((n) => n.x));
    const minAllY = Math.min(...fittedNodes.map((n) => n.y));
    const shiftX = minAllX < 0 ? 24 - minAllX : 0;
    const shiftY = minAllY < 0 ? 104 - minAllY : 0;
    if (shiftX !== 0 || shiftY !== 0) {
      for (const n of fittedNodes) {
        n.x += shiftX;
        n.y += shiftY;
      }
    }
  }

  // 4.5. Deterministic post-AutoFit layout solver (overlap resolution, AZ tiers, row/column snap-alignment)
  solvePostAutoFitLayout(nodes, order, { tightenContainers: false, minTopY: 108 });

  // 5. Create Connectors with floating ports (and soft face hints for 3+ bus trunks)
  const validEdges = spec.edges.filter(
    (e) => e.from && e.to && nodes[e.from] && nodes[e.to] && e.from !== e.to,
  );
  const faceCounts = new Map<string, number>();
  const resolvedFaces = validEdges.map((e) => {
    const a = nodes[e.from];
    const b = nodes[e.to];
    const dx = (b.x + b.w / 2) - (a.x + a.w / 2);
    const dy = (b.y + b.h / 2) - (a.y + a.h / 2);
    let fromPort: PortSide;
    let toPort: PortSide;
    if (Math.abs(dx) >= Math.abs(dy)) {
      fromPort = dx >= 0 ? 'e' : 'w';
      toPort = dx >= 0 ? 'w' : 'e';
    } else {
      fromPort = dy >= 0 ? 's' : 'n';
      toPort = dy >= 0 ? 'n' : 's';
    }
    const key = `${e.from}:${fromPort}`;
    faceCounts.set(key, (faceCounts.get(key) ?? 0) + 1);
    return { e, fromPort, toPort, key };
  });

  for (let idx = 0; idx < resolvedFaces.length; idx++) {
    const { e, fromPort, toPort, key } = resolvedFaces[idx];
    const eId = `edge_v_${idx + 1}`;
    const useBus = (faceCounts.get(key) ?? 0) >= 3;
    edges[eId] = {
      id: eId,
      from: useBus ? { node: e.from, port: fromPort, soft: true } : { node: e.from },
      to: useBus ? { node: e.to, port: toPort, soft: true } : { node: e.to },
      routing: 'orthogonal',
      styleKey: 'default',
      style: {
        end: 'arrow',
        ...(e.style?.stroke ? { stroke: e.style.stroke } : {}),
        ...(e.style?.strokeWidth !== undefined ? { strokeWidth: e.style.strokeWidth } : {}),
        ...(e.style?.strokeStyle ? { strokeStyle: e.style.strokeStyle } : {}),
      },
      ...(useBus ? { bus: `bus_${key.replace(':', '_')}` } : {}),
      ...(e.label ? { label: e.label } : {}),
    };
  }

  const allNodes = Object.values(nodes);
  const maxW = allNodes.length ? Math.max(...allNodes.map((n) => n.x + n.w)) + 80 : 1600;
  const maxH = allNodes.length ? Math.max(...allNodes.map((n) => n.y + n.h)) + 80 : 1040;

  const inferredLegend = inferDiagramTypeAndLegend(spec.containers, spec.nodes);
  const diagramType = spec.diagramType ?? inferredLegend.diagramType;

  const isGenericTitle = (t?: string) =>
    !t || !t.trim() || /^(imported\b|untitled\b)/i.test(t.trim());
  const defaultTitleByType: Record<string, string> = {
    flowchart: 'Flowchart Diagram',
    'iot-edge': 'IoT Edge Architecture',
    'aws-architecture': 'AWS Cloud Architecture',
    'azure-architecture': 'Azure Cloud Architecture',
    'gcp-architecture': 'GCP Cloud Architecture',
  };
  const topContainerTitle = spec.containers?.find((c) => !c.parent && c.text?.trim())?.text?.trim();
  const resolvedTitle = !isGenericTitle(spec.title)
    ? spec.title.trim()
    : defaultTitleByType[diagramType] || topContainerTitle || 'Architecture Diagram';
  const resolvedKicker = spec.kicker?.trim() || resolvedTitle;

  const diagram: ImportedDiagram = {
    title: resolvedTitle,
    kicker: resolvedKicker,
    width: Math.max(spec.width || 1600, maxW),
    height: Math.max(spec.height || 1040, maxH),
    diagramType,
    legend: spec.legend?.length ? spec.legend : inferredLegend.legend,
    nodes,
    edges,
    order,
    assets,
    warnings: missingIconLabels.length
      ? [`Icons not matched for: ${missingIconLabels.join(', ')}. Click any '?' tile to assign its icon.`]
      : [],
  };

  return fitDiagram(diagram);
}
