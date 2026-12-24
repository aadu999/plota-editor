export interface ExportRect { x: number; y: number; w: number; h: number }

export function iconLabelClipId(nodeId: string): string {
  let hash = 2166136261;
  for (let index = 0; index < nodeId.length; index += 1) {
    hash ^= nodeId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const readable = nodeId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24);
  return `icon-label-${readable}-${(hash >>> 0).toString(36)}`;
}

export function iconExportLayout(rect: ExportRect, fontSize: number): { graphic: ExportRect; label: ExportRect } {
  const width = Math.max(0, rect.w);
  const height = Math.max(0, rect.h);
  const inset = Math.min(4, width / 8, height / 8);
  const available = Math.max(0, height - inset);
  const gap = Math.min(4, available * 0.08);
  const minimumGraphic = Math.min(4, available * 0.45);
  const desiredLabel = Math.max(16, Math.min(height * 0.38, Math.round(fontSize * 2.55)));
  const labelHeight = Math.min(desiredLabel, Math.max(0, available - minimumGraphic - gap));
  const graphicHeight = Math.max(0, available - labelHeight - gap);
  const graphic = {
    x: rect.x + inset,
    y: rect.y + inset,
    w: Math.max(0, width - inset * 2),
    h: graphicHeight,
  };
  const label = {
    x: rect.x,
    y: graphic.y + graphic.h + gap,
    w: width,
    h: Math.max(0, Math.min(labelHeight, rect.y + height - (graphic.y + graphic.h + gap))),
  };
  return { graphic, label };
}