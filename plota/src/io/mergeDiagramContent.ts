import type { DEdge, DNode, Doc, ID, Vec } from '../engine/types.ts';
import { type AssetEntry, mergeAssetTables, remapImage } from './assetStore.ts';

const uniqueId = (used: Set<ID>, prefix: string, original: ID): ID => {
  const base = `${prefix}_${original.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  let id = base;
  let index = 2;
  while (used.has(id)) id = `${base}_${index++}`;
  used.add(id);
  return id;
};

export function mergeDiagramContent(target: Doc, source: Doc, at: Vec): { nodes: ID[]; edges: ID[] } {
  const sourceNodes = Object.values(source.nodes);
  if (!sourceNodes.length) return { nodes: [], edges: [] };

  const minX = Math.min(...sourceNodes.map((node) => node.x));
  const minY = Math.min(...sourceNodes.map((node) => node.y));
  const maxX = Math.max(...sourceNodes.map((node) => node.x + node.w));
  const maxY = Math.max(...sourceNodes.map((node) => node.y + node.h));
  const priorPasteNodes = Object.keys(target.nodes).filter((id) => id.startsWith('paste_')).length;
  const cascade = priorPasteNodes ? Math.ceil(priorPasteNodes / sourceNodes.length) * 48 : 0;
  const baseDx = at.x - (minX + maxX) / 2 + cascade;
  const baseDy = at.y - (minY + maxY) / 2 + cascade;
  const occupied = Object.values(target.nodes);
  const overlaps = (dx: number, dy: number): boolean => sourceNodes.some((node) =>
    occupied.some((other) =>
      node.x + dx < other.x + other.w + 12
      && node.x + dx + node.w + 12 > other.x
      && node.y + dy < other.y + other.h + 12
      && node.y + dy + node.h + 12 > other.y,
    ),
  );
  let dx = baseDx;
  let dy = baseDy;
  for (let attempt = 0; attempt < 20 && overlaps(dx, dy); attempt += 1) {
    dx = baseDx + (attempt + 1) * 32;
    dy = baseDy + (attempt + 1) * 32;
  }

  const usedNodes = new Set(Object.keys(target.nodes));
  const usedEdges = new Set(Object.keys(target.edges));
  const nodeIds = new Map<ID, ID>();
  const addedNodes: ID[] = [];
  const addedEdges: ID[] = [];

  for (const oldId of [...source.order, ...Object.keys(source.nodes)]) {
    if (nodeIds.has(oldId)) continue;
    const node = source.nodes[oldId];
    if (!node) continue;
    const id = uniqueId(usedNodes, 'paste', oldId);
    nodeIds.set(oldId, id);
    addedNodes.push(id);
    target.nodes[id] = {
      ...node,
      id,
      x: Math.round(node.x + dx),
      y: Math.round(node.y + dy),
      parent: node.parent ? nodeIds.get(node.parent) : undefined,
    } as DNode;
    target.order.push(id);
  }

  for (const edge of Object.values(source.edges)) {
    const fromNode = edge.from.node ? nodeIds.get(edge.from.node) : undefined;
    const toNode = edge.to.node ? nodeIds.get(edge.to.node) : undefined;
    if (edge.from.node && !fromNode) continue;
    if (edge.to.node && !toNode) continue;
    const id = uniqueId(usedEdges, 'paste', edge.id);
    const offsetEnd = (end: DEdge['from'], node: ID | undefined): DEdge['from'] => ({
      ...end,
      node,
      point: end.point ? { x: end.point.x + dx, y: end.point.y + dy } : undefined,
    });
    target.edges[id] = {
      ...edge,
      id,
      from: offsetEnd(edge.from, fromNode),
      to: offsetEnd(edge.to, toNode),
      waypoints: edge.waypoints?.map((point) => ({ x: point.x + dx, y: point.y + dy })),
    };
    addedEdges.push(id);
  }

  // pictures merge by content: one the target already holds is reused, and a
  // source id that names a different picture in the target is renamed (it used
  // to overwrite it, or be overwritten — a pasted slide showed the wrong image)
  const sourceAssets = source.meta?.assets;
  if (sourceAssets && typeof sourceAssets === 'object') {
    const table: Record<string, AssetEntry> = { ...((target.meta?.assets as Record<string, AssetEntry> | undefined) ?? {}) };
    const remap = mergeAssetTables(table, sourceAssets as Record<string, AssetEntry>);
    target.meta = { ...(target.meta ?? {}), assets: table };
    if (remap.size) {
      for (const id of addedNodes) {
        const n = target.nodes[id];
        if (n?.image) n.image = remapImage(n.image, remap);
      }
    }
  }
  return { nodes: addedNodes, edges: addedEdges };
}