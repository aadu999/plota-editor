/**
 * Image -> diagram pipeline, shared by the browser and the CLI.
 *
 * Everything here is plain TypeScript over an RGBA buffer. The few things that
 * differ between a browser and Node (resampling pixels, running an ONNX model,
 * reading text) come in through a `VisionPlatform` (`importVisionBrowser.ts`,
 * `importVisionNode.ts`), so both runtimes produce the same diagram from the
 * same picture.
 *
 *  1. Structure detection (nodes, containers, arrowheads, edge labels)
 *  2. Text recognition
 *  3. Pixel-level connector and arrowhead tracing
 *  4. `specToImportedDiagram` -> `importedToDoc`
 */

import type { Doc } from '../engine/types.ts';
import { importedToDoc } from './importedDiagram.ts';
import { specToImportedDiagram, type RawVisionSpec, type VisionNodeShape, type VisionNodeStyle } from './importVision.ts';
import {
  classifyRegionRole,
  FLOW_RANK_ORDER,
  inferDiagramTypeAndLegend,
  normalizeVisionText,
  resolveContainerBadgeIcon,
  resolveVisionServiceIcon,
} from './visionKnowledgeBase.ts';
import ICON_CLASSES from './iconClasses.json' with { type: 'json' };
import { DEFAULT_VISION_PRECISION, type VisionModelPrecision, type VisionProgress } from './visionAssets.ts';

export type { VisionModelPrecision, VisionProgress } from './visionAssets.ts';

export const YOLO_INPUT = 1024;
export const DFINE_INPUT = 1024;

/**
 * Cluster Tesseract word bboxes by row + horizontal gap so horizontally
 * aligned diagram labels ("AWS WAF   Amazon CloudFront   Amazon Cognito")
 * stay separate phrases instead of merging across the entire page.
 */
export function flattenTesseractBlocks(
  blocks: ReadonlyArray<{
    paragraphs: ReadonlyArray<{
      lines: ReadonlyArray<OcrLine & { words?: ReadonlyArray<OcrLine> }>;
    }>;
  }> | null | undefined,
): OcrLine[] {
  const words: OcrLine[] = [];
  const fallback: OcrLine[] = [];
  for (const b of blocks ?? []) {
    for (const p of b.paragraphs ?? []) {
      for (const l of p.lines ?? []) {
        if (l.words?.length) {
          for (const w of l.words) {
            const t = w.text.trim().replace(/^\|+|\|+$/g, '');
            if (!t || /^[:;|~_.,\-]+$/.test(t)) continue;
            words.push({ text: t, confidence: w.confidence, bbox: w.bbox });
          }
        } else {
          fallback.push({ text: l.text, confidence: l.confidence, bbox: l.bbox });
        }
      }
    }
  }
  if (!words.length) return fallback;

  words.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const phrases: OcrLine[] = [];
  for (const wd of words) {
    const h = Math.max(12, wd.bbox.y1 - wd.bbox.y0);
    const cy = (wd.bbox.y0 + wd.bbox.y1) / 2;
    let placed = false;
    for (const ph of phrases) {
      const pcy = (ph.bbox.y0 + ph.bbox.y1) / 2;
      if (
        Math.abs(cy - pcy) <= h * 0.7 &&
        wd.bbox.x0 - ph.bbox.x1 <= Math.max(24, h * 1.15) &&
        wd.bbox.x0 >= ph.bbox.x0 - 8
      ) {
        ph.text += ` ${wd.text}`;
        ph.confidence = (ph.confidence + wd.confidence) / 2;
        ph.bbox = {
          x0: Math.min(ph.bbox.x0, wd.bbox.x0),
          y0: Math.min(ph.bbox.y0, wd.bbox.y0),
          x1: Math.max(ph.bbox.x1, wd.bbox.x1),
          y1: Math.max(ph.bbox.y1, wd.bbox.y1),
        };
        placed = true;
        break;
      }
    }
    if (!placed) phrases.push({ text: wd.text, confidence: wd.confidence, bbox: { ...wd.bbox } });
  }
  return [...phrases, ...fallback];
}

/** The name given to a region detected without a readable title. */
export const UNTITLED_GROUP = /^Group \d+$/;

/** Is this detector a DETR-style (D-FINE) model? */
export const isDetr = (p: VisionModelPrecision): boolean => p === 'dfine-int8' || p === 'dfine-fp32';
export const ICON_CLS_INPUT = 128;
const CLASSES = ['node', 'container', 'arrowhead', 'connector_start', 'edge_label'] as const;

/** A decoded picture, already composited over white. `handle` is the platform's own copy (a canvas in the browser). */
export interface VisionImage {
  w: number;
  h: number;
  rgba: Uint8ClampedArray;
  handle?: unknown;
}

/** One loaded model: takes an NCHW float32 input, returns its first output. */
export interface VisionSession {
  run(input: Float32Array, dims: number[]): Promise<{ data: Float32Array; dims: readonly number[] }>;
  /**
   * DETR-style detectors (D-FINE): `images` plus the original `[w, h]` as
   * int64 `orig_target_sizes`; returns labels, boxes (x1 y1 x2 y2 in the
   * original frame) and scores. Only the detector sessions implement it.
   */
  runDetr?(images: Float32Array, size: number, origW: number, origH: number): Promise<{
    labels: ArrayLike<number | bigint>;
    boxes: Float32Array;
    scores: Float32Array;
  }>;
}

/** One recognised line of text, in the coordinates of the image handed to `ocrLines`. */
export interface OcrLine {
  text: string;
  /** 0-100 */
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  /** already filtered by the platform's own reader (PaddleOCR: score >= 0.30) */
  trusted?: boolean;
}

export interface VisionPlatform {
  /**
   * Draw the `src` rectangle of `img` into the `dst` rectangle of an
   * `outW x outH` white canvas, with smooth resampling, and return its RGBA.
   */
  draw(
    img: VisionImage,
    src: [number, number, number, number],
    dst: [number, number, number, number],
    outW: number,
    outH: number,
    quality?: 'high',
  ): Promise<Uint8ClampedArray>;
  /** The structure detector at the chosen precision. Throws when it cannot be loaded. */
  detector(precision: VisionModelPrecision): Promise<VisionSession>;
  /** The service-icon classifier. Throws when it cannot be loaded. */
  iconClassifier(): Promise<VisionSession>;
  /** Text lines of `img` (or `crop`) upscaled by `scale`; boxes are in the upscaled frame. */
  ocrLines(img: VisionImage, scale: number, crop?: [number, number, number, number]): Promise<OcrLine[]>;
}

export interface VisionRunOptions {
  precision?: VisionModelPrecision;
  fileName?: string;
  onProgress?: (p: VisionProgress) => void;
}

/**
 * Tesseract page segmentation for diagrams: "sparse text" (11). The default
 * (automatic page layout) joins labels that share a baseline across wide gaps
 * into one line ("CloudFront Visitors Route 53"), so neighbouring tiles lost
 * their own names.
 */
export const VISION_OCR_PSM = '11';

/** How much a picture is upscaled before reading: small pictures read better at twice the size. */
export function visionUpscale(w: number, h: number): number {
  return Math.max(w, h) < 1100 ? 2 : 1;
}

interface YoloBox {
  cls: (typeof CLASSES)[number];
  conf: number;
  box: [number, number, number, number]; // x, y, w, h in original image pixels
  fromColorHeuristic?: boolean;
}

interface OcrItem {
  text: string;
  box: [number, number, number, number];
  cx: number;
  cy: number;
  conf: number;
}

/** RGBA -> planar RGB float32 in [0, 1], the layout both models take. */
function toPlanarFloat(data: Uint8ClampedArray, size: number): Float32Array {
  const plane = size * size;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    out[i] = data[p] / 255.0;
    out[plane + i] = data[p + 1] / 255.0;
    out[2 * plane + i] = data[p + 2] / 255.0;
  }
  return out;
}

function detectDominantVendor(texts: string[]): 'aws' | 'azure' | 'gcp' | null {
  let aws = 0;
  let azure = 0;
  let gcp = 0;
  for (const raw of texts) {
    const t = raw.toLowerCase();
    if (/\b(aws|amazon|ec2|s3|rds|vpc|route\s*53|cloudwatch|guardduty|inspector|codecommit|waf|alb|nlb|mq|nat\s*gateway|internet\s*gateway|auto\s*scaling|lambda|dynamodb|ecs|eks)\b/.test(t)) aws++;
    if (/\b(azure|microsoft|aks|cosmos\s*db|app\s*service|entra|synapse|key\s*vault|virtual\s*network|vnet)\b/.test(t)) azure++;
    if (/\b(google\s*cloud|gcp|bigquery|cloud\s*run|gke|spanner|cloud\s*sql|pub\/sub|firestore|cloud\s*storage|cloud\s*functions|vertex\s*ai)\b/.test(t)) gcp++;
  }
  if (aws > azure && aws > gcp && aws >= 1) return 'aws';
  if (azure > aws && azure > gcp && azure >= 1) return 'azure';
  if (gcp > aws && gcp > azure && gcp >= 1) return 'gcp';
  return null;
}

const ICON_KEY_ALIASES: Record<string, string> = {
  'aws-opensearch': 'aws-opensearch-service',
  smartphone: 'mobile',
};

async function classifyIconCrop(
  platform: VisionPlatform,
  img: VisionImage,
  box: [number, number, number, number],
  preferredVendor: 'aws' | 'azure' | 'gcp' | null = null,
  isIconOnly = false,
): Promise<string | undefined> {
  const sess = await platform.iconClassifier();

  const [bx, by, bw, bh] = box;
  const gx = Math.max(0, Math.round(bx + bw * (isIconOnly ? 0.04 : 0.1)));
  const gy = Math.max(0, Math.round(by + bh * 0.04));
  const gw = Math.max(16, Math.round(bw * (isIconOnly ? 0.92 : 0.8)));
  const gh = Math.max(16, Math.round(bh * (isIconOnly ? 0.92 : 0.68)));

  const data = await platform.draw(img, [gx, gy, gw, gh], [0, 0, ICON_CLS_INPUT, ICON_CLS_INPUT], ICON_CLS_INPUT, ICON_CLS_INPUT);
  const out = await sess.run(toPlanarFloat(data, ICON_CLS_INPUT), [1, 3, ICON_CLS_INPUT, ICON_CLS_INPUT]);
  const probs = out.data;
  const classes = ICON_CLASSES as string[];
  let bestIdx = -1;
  let bestScore = 0;
  let bestRawProb = 0;
  for (let i = 0; i < probs.length && i < classes.length; i++) {
    const label = classes[i];
    const vendorMatch = !preferredVendor || label.startsWith(`${preferredVendor}__`) || label.startsWith('generic__');
    const score = probs[i] + (vendorMatch ? 0.10 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestRawProb = probs[i];
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return undefined;
  const rawLabel = classes[bestIdx];
  const bestVendorMatch = Boolean(!preferredVendor || rawLabel.startsWith(`${preferredVendor}__`) || rawLabel.startsWith('generic__'));
  const minProb = bestVendorMatch ? (isIconOnly ? 0.22 : 0.25) : 0.65;
  if (bestRawProb < minProb) return undefined;
  const stripped = rawLabel.includes('__') ? rawLabel.split('__', 2)[1] : rawLabel;
  return ICON_KEY_ALIASES[stripped] ?? stripped;
}

function iou(a: [number, number, number, number], b: [number, number, number, number]): number {
  const ax2 = a[0] + a[2], ay2 = a[1] + a[3];
  const bx2 = b[0] + b[2], by2 = b[1] + b[3];
  const ix1 = Math.max(a[0], b[0]), iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(ax2, bx2), iy2 = Math.min(ay2, by2);
  if (ix2 <= ix1 || iy2 <= iy1) return 0;
  const inter = (ix2 - ix1) * (iy2 - iy1);
  return inter / Math.max(1, a[2] * a[3] + b[2] * b[3] - inter);
}

function nms(boxes: YoloBox[], iouThresh = 0.45): YoloBox[] {
  const sorted = [...boxes].sort((a, b) => b.conf - a.conf);
  const kept: YoloBox[] = [];
  for (const b of sorted) {
    if (!kept.some((k) => k.cls === b.cls && iou(k.box, b.box) > iouThresh)) {
      kept.push(b);
    }
  }
  return kept;
}

/**
 * D-FINE (Apache-2.0, NMS-free): the whole picture resized to 1024x1024 (no
 * letterbox), boxes come back in the original frame. Per-class floors, then a
 * light NMS for the few duplicates the model still emits.
 */
async function runDFine(platform: VisionPlatform, img: VisionImage, session: VisionSession): Promise<YoloBox[]> {
  if (!session.runDetr) throw new Error('this detector session cannot run a DETR model');
  const origW = img.w;
  const origH = img.h;
  const extract = (
    out: Awaited<ReturnType<NonNullable<VisionSession['runDetr']>>>,
    tx: number,
    ty: number,
    rw: number,
    rh: number,
    isTile: boolean,
  ): YoloBox[] => {
    const res: YoloBox[] = [];
    for (let i = 0; i < out.scores.length; i++) {
      const cid = Number(out.labels[i]);
      if (cid < 0 || cid >= CLASSES.length) continue;
      const cls = CLASSES[cid];
      if (isTile && cls === 'container') continue;
      const minConf = cls === 'container' ? 0.30 : cls === 'node' ? 0.38 : 0.25;
      const conf = out.scores[i];
      if (conf < minConf) continue;
      const lx1 = Math.max(0, Math.min(rw, out.boxes[i * 4 + 0]));
      const ly1 = Math.max(0, Math.min(rh, out.boxes[i * 4 + 1]));
      const lx2 = Math.max(0, Math.min(rw, out.boxes[i * 4 + 2]));
      const ly2 = Math.max(0, Math.min(rh, out.boxes[i * 4 + 3]));
      if (lx2 - lx1 < 4 || ly2 - ly1 < 4) continue;
      if (isTile) {
        if (tx > 0 && lx1 < 4) continue;
        if (tx + rw < origW && lx2 > rw - 4) continue;
        if (ty > 0 && ly1 < 4) continue;
        if (ty + rh < origH && ly2 > rh - 4) continue;
      }
      res.push({
        cls,
        conf,
        box: [Math.round(tx + lx1), Math.round(ty + ly1), Math.round(lx2 - lx1), Math.round(ly2 - ly1)],
      });
    }
    return res;
  };

  const data = await platform.draw(img, [0, 0, origW, origH], [0, 0, DFINE_INPUT, DFINE_INPUT], DFINE_INPUT, DFINE_INPUT, 'high');
  const globalOut = await session.runDetr(toPlanarFloat(data, DFINE_INPUT), DFINE_INPUT, origW, origH);
  const kept: YoloBox[] = extract(globalOut, 0, 0, origW, origH, false);

  // Hybrid 2x2 overlapping tiles for small icons/arrowheads on dense diagrams
  if (origW >= 700 || origH >= 500) {
    const tw = Math.round(origW * 0.56);
    const th = Math.round(origH * 0.56);
    const tiles: Array<[number, number]> = [
      [0, 0],
      [origW - tw, 0],
      [0, origH - th],
      [origW - tw, origH - th],
    ];
    for (const [tx, ty] of tiles) {
      const tData = await platform.draw(img, [tx, ty, tw, th], [0, 0, DFINE_INPUT, DFINE_INPUT], DFINE_INPUT, DFINE_INPUT, 'high');
      const tOut = await session.runDetr(toPlanarFloat(tData, DFINE_INPUT), DFINE_INPUT, tw, th);
      kept.push(...extract(tOut, tx, ty, tw, th, true));
    }
  }
  return nms(kept, 0.48);
}

async function runYolo(
  platform: VisionPlatform,
  img: VisionImage,
  precision: VisionModelPrecision = DEFAULT_VISION_PRECISION,
): Promise<YoloBox[]> {
  const session = await platform.detector(precision);
  if (isDetr(precision)) return runDFine(platform, img, session);
  const origW = img.w;
  const origH = img.h;

  // Letterbox onto a 1024x1024 white canvas
  const scale = Math.min(YOLO_INPUT / origW, YOLO_INPUT / origH);
  const nw = Math.round(origW * scale);
  const nh = Math.round(origH * scale);
  const padX = Math.floor((YOLO_INPUT - nw) / 2);
  const padY = Math.floor((YOLO_INPUT - nh) / 2);
  const imgData = await platform.draw(img, [0, 0, origW, origH], [padX, padY, nw, nh], YOLO_INPUT, YOLO_INPUT);

  const outTensor = await session.run(toPlanarFloat(imgData, YOLO_INPUT), [1, 3, YOLO_INPUT, YOLO_INPUT]);
  const data = outTensor.data;
  const numPreds = outTensor.dims[2] || 21504;

  const raw: YoloBox[] = [];
  for (let i = 0; i < numPreds; i++) {
    let bestCls = 0;
    let bestScore = 0;
    for (let c = 0; c < CLASSES.length; c++) {
      const s = data[(4 + c) * numPreds + i];
      if (s > bestScore) {
        bestScore = s;
        bestCls = c;
      }
    }
    if (bestScore < 0.28) continue;

    const cx = (data[0 * numPreds + i] - padX) / scale;
    const cy = (data[1 * numPreds + i] - padY) / scale;
    const bw = data[2 * numPreds + i] / scale;
    const bh = data[3 * numPreds + i] / scale;

    raw.push({
      cls: CLASSES[bestCls],
      conf: bestScore,
      box: [
        Math.max(0, Math.round(cx - bw / 2)),
        Math.max(0, Math.round(cy - bh / 2)),
        Math.max(4, Math.round(bw)),
        Math.max(4, Math.round(bh)),
      ],
    });
  }
  return nms(raw, 0.45);
}

function normalizeText(text: string): string {
  return normalizeVisionText(text);
}

function inferIcon(text: string): string | undefined {
  return resolveVisionServiceIcon(text);
}

function mergeMultilineOcr(items: OcrItem[]): OcrItem[] {
  const used = new Array<boolean>(items.length).fill(false);
  const merged: OcrItem[] = [];
  const order = items.map((_, i) => i).sort((a, b) => items[a].box[1] - items[b].box[1] || items[a].box[0] - items[b].box[0]);

  for (const idx of order) {
    if (used[idx]) continue;
    used[idx] = true;
    const base = items[idx];
    if (/^\d{1,2}$/.test(base.text)) {
      merged.push(base);
      continue;
    }
    const group = [base];
    let changed = true;
    while (changed) {
      changed = false;
      const gx1 = Math.min(...group.map((g) => g.box[0]));
      const gx2 = Math.max(...group.map((g) => g.box[0] + g.box[2]));
      const gy2 = Math.max(...group.map((g) => g.box[1] + g.box[3]));
      const gcx = (gx1 + gx2) / 2;
      for (const j of order) {
        if (used[j]) continue;
        const cand = items[j];
        if (/^\d{1,2}$/.test(cand.text)) continue;
        const vgap = cand.box[1] - gy2;
        if (vgap >= -4 && vgap <= 14 && Math.abs(cand.cx - gcx) <= Math.max(base.box[2], cand.box[2]) * 0.65 + 18) {
          group.push(cand);
          used[j] = true;
          changed = true;
          break;
        }
      }
    }
    if (group.length === 1) {
      merged.push(base);
    } else {
      const x1 = Math.min(...group.map((g) => g.box[0]));
      const y1 = Math.min(...group.map((g) => g.box[1]));
      const x2 = Math.max(...group.map((g) => g.box[0] + g.box[2]));
      const y2 = Math.max(...group.map((g) => g.box[1] + g.box[3]));
      merged.push({
        text: normalizeText(group.map((g) => g.text).join(' ')),
        box: [x1, y1, x2 - x1, y2 - y1],
        cx: (x1 + x2) / 2,
        cy: (y1 + y2) / 2,
        conf: Math.min(...group.map((g) => g.conf)),
      });
    }
  }
  return merged;
}

function traceConnectorsBrowser(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  nodes: Array<{ id: string; box: [number, number, number, number]; traceBox?: [number, number, number, number] }>,
  containers: Array<{ id: string; box: [number, number, number, number] }>,
  arrows: YoloBox[],
  connectorStarts: YoloBox[],
  seqBadges: OcrItem[],
  edgeLabels: OcrItem[],
): Array<{ from: string; to: string; label?: string; style?: { stroke?: string; strokeWidth?: number } }> {
  // Build binary stroke mask with hysteresis (core luma < 208, plus anti-aliased edge < 222 touching core)
  const mask = new Uint8Array(w * h);
  const softMask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const luma = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    if (luma < 208) mask[i] = 1;
    else if (luma < 222) softMask[i] = 1;
  }
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (!softMask[i]) continue;
      if (
        mask[i - 1] || mask[i + 1] ||
        mask[i - w] || mask[i + w] ||
        mask[i - w - 1] || mask[i - w + 1] ||
        mask[i + w - 1] || mask[i + w + 1]
      ) {
        mask[i] = 1;
      }
    }
  }

  // Erase tight node boxes (+2px outward) so icon borders & labels never bridge stacked siblings while preserving arrowheads outside
  for (const n of nodes) {
    const [nx, ny, nw, nh] = n.traceBox ?? n.box;
    const x1 = Math.max(0, Math.round(nx) - 2), y1 = Math.max(0, Math.round(ny) - 2);
    const x2 = Math.min(w - 1, Math.round(nx + nw) + 2), y2 = Math.min(h - 1, Math.round(ny + nh) + 2);
    for (let y = y1; y <= y2; y++) {
      mask.fill(0, y * w + x1, y * w + x2 + 1);
    }
  }

  // Erase container borders (±3px band) while preserving perpendicular/diagonal wire crossings (±8px)
  for (const c of containers) {
    const [cx, cy, cw, ch] = c.box;
    for (const bx of [cx, cx + cw]) {
      const x1 = Math.max(0, bx - 3), x2 = Math.min(w - 1, bx + 3);
      for (let y = Math.max(0, cy - 3); y <= Math.min(h - 1, cy + ch + 3); y++) {
        let hasL = false, hasR = false;
        for (let dy = -8; dy <= 8; dy++) {
          const yy = Math.max(0, Math.min(h - 1, y + dy));
          for (let dx = 1; dx <= 6; dx++) {
            if (x1 - dx >= 0 && mask[yy * w + (x1 - dx)]) hasL = true;
            if (x2 + dx < w && mask[yy * w + (x2 + dx)]) hasR = true;
          }
        }
        if (!hasL || !hasR) {
          mask.fill(0, y * w + x1, y * w + x2 + 1);
        }
      }
    }
    for (const by of [cy, cy + ch]) {
      const y1 = Math.max(0, by - 3), y2 = Math.min(h - 1, by + 3);
      for (let x = Math.max(0, cx - 3); x <= Math.min(w - 1, cx + cw + 3); x++) {
        let hasU = false, hasD = false;
        for (let dx = -8; dx <= 8; dx++) {
          const xx = Math.max(0, Math.min(w - 1, x + dx));
          for (let dy = 1; dy <= 6; dy++) {
            if (y1 - dy >= 0 && mask[(y1 - dy) * w + xx]) hasU = true;
            if (y2 + dy < h && mask[(y2 + dy) * w + xx]) hasD = true;
          }
        }
        if (!hasU || !hasD) {
          for (let y = y1; y <= y2; y++) mask[y * w + x] = 0;
        }
      }
    }
  }

  // Erase text boxes of seq badges / edge labels, clearing colored or dark-navy circular badge pixels
  for (const sb of seqBadges) {
    const [bx, by, bw, bh] = sb.box;
    const pad = Math.max(16, Math.round(Math.max(bw, bh) * 0.9));
    const cx = bx + bw / 2, cy = by + bh / 2;
    const rMax2 = (Math.max(bw, bh) / 2 + pad) ** 2;
    const x1 = Math.max(0, Math.floor(bx - pad)), y1 = Math.max(0, Math.floor(by - pad));
    const x2 = Math.min(w - 1, Math.ceil(bx + bw + pad)), y2 = Math.min(h - 1, Math.ceil(by + bh + pad));
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > rMax2) continue;
        const idx = y * w + x;
        const p = idx * 4;
        const maxC = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
        const minC = Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
        const luma = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
        const isBadgeBg = (maxC - minC >= 30 && rgba[p + 2] >= rgba[p] + 15) || luma < 95;
        if (isBadgeBg || (x >= bx - 2 && x <= bx + bw + 2 && y >= by - 2 && y <= by + bh + 2)) {
          mask[idx] = 0;
        }
      }
    }
  }
  for (const sb of edgeLabels) {
    const [bx, by, bw, bh] = sb.box;
    const x1 = Math.max(0, bx - 2), y1 = Math.max(0, by - 2);
    const x2 = Math.min(w - 1, bx + bw + 2), y2 = Math.min(h - 1, by + bh + 2);
    for (let y = y1; y <= y2; y++) mask.fill(0, y * w + x1, y * w + x2 + 1);
  }

  // Directional closing (bridge 2-4px anti-aliasing breaks + badge/label holes)
  const closed = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (mask[idx]) {
        closed[idx] = 1;
        continue;
      }
      const hBridge =
        (x >= 1 && ((x + 1 < w && mask[idx + 1]) || (x + 2 < w && mask[idx + 2])) && mask[idx - 1]) ||
        (x >= 2 && x + 1 < w && mask[idx - 2] && mask[idx + 1]);
      const vBridge =
        (y >= 1 && mask[(y - 1) * w + x] && ((y + 1 < h && mask[(y + 1) * w + x]) || (y + 2 < h && mask[(y + 2) * w + x]))) ||
        (y >= 2 && y + 1 < h && mask[(y - 2) * w + x] && mask[(y + 1) * w + x]);
      const dBridge =
        x >= 1 && y >= 1 && x + 1 < w && y + 1 < h &&
        ((mask[(y - 1) * w + (x - 1)] && mask[(y + 1) * w + (x + 1)]) ||
         (mask[(y - 1) * w + (x + 1)] && mask[(y + 1) * w + (x - 1)]));
      if (hBridge || vBridge || dBridge) closed[idx] = 1;
    }
  }

  // Collinear 3..10px dash bridging: connect aligned horizontal/vertical dash segments without bloating blobs
  const dashBridged = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    let x = 0;
    while (x < w) {
      if (!closed[y * w + x]) { x++; continue; }
      const segStart = x;
      while (x < w && closed[y * w + x]) x++;
      const segLen = x - segStart;
      if (segLen < 4 || segLen > 24) continue;
      // Look ahead 3..10px for next collinear segment
      let gapEnd = -1;
      for (let gx = x + 3; gx <= Math.min(w - 4, x + 10); gx++) {
        if (closed[y * w + gx]) {
          let nextLen = 0;
          while (gx + nextLen < w && closed[y * w + (gx + nextLen)] && nextLen < 8) nextLen++;
          if (nextLen >= 4) { gapEnd = gx; break; }
        }
      }
      if (gapEnd > 0) {
        for (let bx = x; bx < gapEnd; bx++) {
          closed[y * w + bx] = 1;
          dashBridged[y * w + bx] = 1;
        }
      }
    }
  }
  for (let x = 1; x < w - 1; x++) {
    let y = 0;
    while (y < h) {
      if (!closed[y * w + x]) { y++; continue; }
      const segStart = y;
      while (y < h && closed[y * w + x]) y++;
      const segLen = y - segStart;
      if (segLen < 4 || segLen > 24) continue;
      let gapEnd = -1;
      for (let gy = y + 3; gy <= Math.min(h - 4, y + 10); gy++) {
        if (closed[gy * w + x]) {
          let nextLen = 0;
          while (gy + nextLen < h && closed[(gy + nextLen) * w + x] && nextLen < 8) nextLen++;
          if (nextLen >= 4) { gapEnd = gy; break; }
        }
      }
      if (gapEnd > 0) {
        for (let by = y; by < gapEnd; by++) {
          closed[by * w + x] = 1;
          dashBridged[by * w + x] = 1;
        }
      }
    }
  }

  // Merge vertically stacked multiline edge labels (e.g. "S3" + "PUT / GET") before bridging
  const mergedEdgeBoxes: Array<{ box: [number, number, number, number]; text: string }> = [];
  const sortedEdgeLabels = [...edgeLabels].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0] || a.text.localeCompare(b.text));
  for (const el of sortedEdgeLabels) {
    const prev = mergedEdgeBoxes.find((m) => {
      const mcx = m.box[0] + m.box[2] / 2;
      const mBot = m.box[1] + m.box[3];
      return Math.abs(el.cx - mcx) <= 48 && el.box[1] >= m.box[1] - 4 && el.box[1] <= mBot + 24;
    });
    if (prev) {
      const nx1 = Math.min(prev.box[0], el.box[0]);
      const ny1 = Math.min(prev.box[1], el.box[1]);
      const nx2 = Math.max(prev.box[0] + prev.box[2], el.box[0] + el.box[2]);
      const ny2 = Math.max(prev.box[1] + prev.box[3], el.box[1] + el.box[3]);
      prev.box = [nx1, ny1, nx2 - nx1, ny2 - ny1];
      prev.text = `${prev.text} ${el.text}`;
    } else {
      mergedEdgeBoxes.push({ box: [...el.box] as [number, number, number, number], text: el.text });
    }
  }

  // Bridge across sequence badge / edge label boxes (tolerant up to ±6px perpendicular shift)
  for (const sb of [...seqBadges, ...mergedEdgeBoxes]) {
    const [bx, by, bw, bh] = sb.box;
    const isSeq = /^\d{1,2}$/.test(sb.text);
    const bPad = isSeq ? Math.max(20, Math.round(Math.max(bw, bh) * 1.0)) : 16;
    const rx1 = Math.max(2, bx - bPad), ry1 = Math.max(2, by - bPad);
    const rx2 = Math.min(w - 3, bx + bw + bPad), ry2 = Math.min(h - 3, by + bh + bPad);
    let bridgedStraight = false;
    for (let y = ry1; y <= ry2; y++) {
      let hasL = false;
      for (let lx = Math.max(0, rx1 - 10); lx <= Math.min(w - 1, bx - 1); lx++) {
        if (closed[y * w + lx]) { hasL = true; break; }
      }
      if (!hasL) continue;
      for (let dy = -6; dy <= 6; dy++) {
        const yy = y + dy;
        if (yy < ry1 || yy > ry2) continue;
        let hasR = false;
        for (let rx = Math.max(0, bx + bw + 1); rx <= Math.min(w - 1, rx2 + 10); rx++) {
          if (closed[yy * w + rx]) { hasR = true; break; }
        }
        if (hasR) {
          bridgedStraight = true;
          const steps = Math.max(1, rx2 - rx1);
          for (let s = 0; s <= steps; s++) {
            const px = Math.round(rx1 + (rx2 - rx1) * (s / steps));
            const py = Math.round(y + (yy - y) * (s / steps));
            if (py >= 0 && py < h && px >= 0 && px < w) closed[py * w + px] = 1;
          }
          break;
        }
      }
    }
    for (let x = rx1; x <= rx2; x++) {
      let hasT = false;
      for (let ty = Math.max(0, ry1 - 10); ty <= Math.min(h - 1, by - 1); ty++) {
        if (closed[ty * w + x]) { hasT = true; break; }
      }
      if (!hasT) continue;
      for (let dx = -6; dx <= 6; dx++) {
        const xx = x + dx;
        if (xx < rx1 || xx > rx2) continue;
        let hasB = false;
        for (let by2 = Math.max(0, by + bh + 1); by2 <= Math.min(h - 1, ry2 + 10); by2++) {
          if (closed[by2 * w + xx]) { hasB = true; break; }
        }
        if (hasB) {
          bridgedStraight = true;
          const steps = Math.max(1, ry2 - ry1);
          for (let s = 0; s <= steps; s++) {
            const px = Math.round(x + (xx - x) * (s / steps));
            const py = Math.round(ry1 + (ry2 - ry1) * (s / steps));
            if (py >= 0 && py < h && px >= 0 && px < w) closed[py * w + px] = 1;
          }
          break;
        }
      }
    }
    if (isSeq && !bridgedStraight) {
      const mcx = Math.round(bx + bw / 2), mcy = Math.round(by + bh / 2);
      const findSide = (side: 'L' | 'R' | 'T' | 'B'): [number, number] | null => {
        if (side === 'L') {
          for (let x = bx - 1; x >= Math.max(0, rx1 - 10); x--)
            for (let y = ry1; y <= ry2; y++) if (closed[y * w + x]) return [x, y];
        } else if (side === 'R') {
          for (let x = bx + bw + 1; x <= Math.min(w - 1, rx2 + 10); x++)
            for (let y = ry1; y <= ry2; y++) if (closed[y * w + x]) return [x, y];
        } else if (side === 'T') {
          for (let y = by - 1; y >= Math.max(0, ry1 - 10); y--)
            for (let x = rx1; x <= rx2; x++) if (closed[y * w + x]) return [x, y];
        } else {
          for (let y = by + bh + 1; y <= Math.min(h - 1, ry2 + 10); y++)
            for (let x = rx1; x <= rx2; x++) if (closed[y * w + x]) return [x, y];
        }
        return null;
      };
      const pL = findSide('L'), pR = findSide('R'), pT = findSide('T'), pB = findSide('B');
      const drawSeg = (x0: number, y0: number, x1: number, y1: number) => {
        const steps = Math.max(1, Math.abs(x1 - x0), Math.abs(y1 - y0));
        for (let s = 0; s <= steps; s++) {
          const px = Math.round(x0 + (x1 - x0) * (s / steps));
          const py = Math.round(y0 + (y1 - y0) * (s / steps));
          if (py >= 0 && py < h && px >= 0 && px < w) closed[py * w + px] = 1;
        }
      };
      const corners: Array<[typeof pL, typeof pT]> = [[pL, pT], [pL, pB], [pR, pT], [pR, pB]];
      for (const [hPt, vPt] of corners) {
        if (hPt && vPt) {
          drawSeg(hPt[0], hPt[1], mcx, mcy);
          drawSeg(mcx, mcy, vPt[0], vPt[1]);
          break;
        }
      }
    }
  }

  // BFS Connected Components on closed mask
  const ccMap = new Int32Array(w * h);
  const ccAreas: number[] = [0];
  let ccId = 0;
  const queue = new Int32Array(w * h);

  for (let start = 0; start < w * h; start++) {
    if (closed[start] === 0 || ccMap[start] !== 0) continue;
    ccId++;
    let head = 0, tail = 0;
    queue[tail++] = start;
    ccMap[start] = ccId;
    while (head < tail) {
      const cur = queue[head++];
      const cy = Math.floor(cur / w);
      const cx = cur - cy * w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nidx = ny * w + nx;
          if (closed[nidx] === 1 && ccMap[nidx] === 0) {
            ccMap[nidx] = ccId;
            queue[tail++] = nidx;
          }
        }
      }
    }
    ccAreas.push(tail);
  }

  const minArea = Math.max(10, Math.round(0.00004 * w * h));
  const dashedCcSet = new Set<number>();
  const dashCounts = new Map<number, number>();
  for (let i = 0; i < w * h; i++) {
    if (dashBridged[i] && ccMap[i] > 0) dashCounts.set(ccMap[i], (dashCounts.get(ccMap[i]) ?? 0) + 1);
  }
  for (const [cid, cnt] of dashCounts) {
    if (cnt >= 12) dashedCcSet.add(cid);
  }
  const ccToNodes = new Map<number, number[]>();

  // Include titled non-root containers (e.g. Auto Scaling Group, VPC) as connectable endpoints via a tight 10px perimeter band
  const SKIP_CONT_RE = /^(?:group \d+|availability zone|aws cloud|connection|corporate data)$/i;
  const nonRootContainers = containers.filter((c) => {
    const t = ((c as { text?: string }).text || '').trim();
    if (SKIP_CONT_RE.test(t)) return false;
    const area = c.box[2] * c.box[3];
    const hasParent = (c as { parent?: string }).parent !== undefined;
    return hasParent || (containers.length > 1 && area < 0.45 * w * h);
  });
  const endpoints = [...nodes, ...nonRootContainers];
  const epTraceBox = (ni: number): [number, number, number, number] =>
    ni < nodes.length ? (nodes[ni].traceBox ?? nodes[ni].box) : endpoints[ni].box;

  for (let ni = 0; ni < endpoints.length; ni++) {
    const [rawNx, rawNy, rawNw, rawNh] = epTraceBox(ni);
    const nx = Math.round(rawNx), ny = Math.round(rawNy), nw = Math.round(rawNw), nh = Math.round(rawNh);
    const isContainerEndpoint = ni >= nodes.length;
    const pad = isContainerEndpoint ? 10 : 14;
    const hx1 = Math.max(0, nx - pad), hy1 = Math.max(0, ny - pad);
    const hx2 = Math.min(w - 1, nx + nw + pad), hy2 = Math.min(h - 1, ny + nh + pad);
    const ix1 = nx + 8, iy1 = ny + 8, ix2 = nx + nw - 8, iy2 = ny + nh - 8;
    const seen = new Set<number>();
    for (let y = hy1; y <= hy2; y++) {
      for (let x = hx1; x <= hx2; x++) {
        if (isContainerEndpoint && x > ix1 && x < ix2 && y > iy1 && y < iy2) continue;
        const c = ccMap[y * w + x];
        if (c > 0 && ccAreas[c] >= minArea && !seen.has(c)) {
          seen.add(c);
          const list = ccToNodes.get(c) || [];
          list.push(ni);
          ccToNodes.set(c, list);
        }
      }
    }
  }

  // Prune false container endpoints: if a wire component connects to a child node/container inside C,
  // the wire merely crossed C's border.
  for (const [cc, idxs] of ccToNodes.entries()) {
    const realNodes = idxs.filter((i) => i < nodes.length);
    if (realNodes.length === idxs.length) continue;
    const filtered = idxs.filter((i) => {
      if (i < nodes.length) return true;
      const [cx, cy, cw, ch] = endpoints[i].box;
      const touchesChild = idxs.some((ni) => {
        if (ni === i) return false;
        const [nx, ny, nw, nh] = epTraceBox(ni);
        if (ni >= nodes.length && nw * nh >= cw * ch) return false;
        const ncx = nx + nw / 2, ncy = ny + nh / 2;
        return ncx >= cx && ncx <= cx + cw && ncy >= cy && ncy <= cy + ch;
      });
      return !touchesChild;
    });
    ccToNodes.set(cc, filtered);
  }

  // Attach dangling 1-endpoint wire CCs whose arrowhead stops slightly outside the standard 14px halo (up to 26px)
  for (const [cc, idxs] of ccToNodes.entries()) {
    if (idxs.length !== 1 || ccAreas[cc] < minArea * 4) continue;
    const firstNi = idxs[0];
    let bestNi = -1;
    let bestD2 = 26 * 26;
    for (let ni = 0; ni < endpoints.length; ni++) {
      if (ni === firstNi) continue;
      if (ni >= nodes.length && firstNi < nodes.length) {
        const [cx, cy, cw, ch] = endpoints[ni].box;
        const [nx, ny, nw, nh] = endpoints[firstNi].box;
        const ncx = nx + nw / 2, ncy = ny + nh / 2;
        if (ncx >= cx && ncx <= cx + cw && ncy >= cy && ncy <= cy + ch) continue;
      }
      const [rawNx, rawNy, rawNw, rawNh] = epTraceBox(ni);
      const nx = Math.round(rawNx), ny = Math.round(rawNy), nw = Math.round(rawNw), nh = Math.round(rawNh);
      const pad = ni >= nodes.length ? 16 : 26;
      const hx1 = Math.max(0, nx - pad), hy1 = Math.max(0, ny - pad);
      const hx2 = Math.min(w - 1, nx + nw + pad), hy2 = Math.min(h - 1, ny + nh + pad);
      for (let y = hy1; y <= hy2; y++) {
        for (let x = hx1; x <= hx2; x++) {
          if (ccMap[y * w + x] !== cc) continue;
          const qx = Math.max(nx, Math.min(nx + nw, x));
          const qy = Math.max(ny, Math.min(ny + nh, y));
          const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestNi = ni;
          }
        }
      }
    }
    if (bestNi >= 0) {
      idxs.push(bestNi);
    }
  }

  const ccTouchesBox = (cc: number, box: [number, number, number, number]): boolean => {
    const x1 = Math.max(0, Math.floor(box[0] - 4)), y1 = Math.max(0, Math.floor(box[1] - 4));
    const x2 = Math.min(w - 1, Math.ceil(box[0] + box[2] + 4)), y2 = Math.min(h - 1, Math.ceil(box[1] + box[3] + 4));
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        if (ccMap[y * w + x] === cc) return true;
      }
    }
    return false;
  };

  const findEntryPoint = (cc: number, ni: number): [number, number] | null => {
    const [rawNx, rawNy, rawNw, rawNh] = epTraceBox(ni);
    const nx = Math.round(rawNx), ny = Math.round(rawNy), nw = Math.round(rawNw), nh = Math.round(rawNh);
    const isContainerEndpoint = ni >= nodes.length;
    const pad = isContainerEndpoint ? 10 : 14;
    const hx1 = Math.max(0, nx - pad), hy1 = Math.max(0, ny - pad);
    const hx2 = Math.min(w - 1, nx + nw + pad), hy2 = Math.min(h - 1, ny + nh + pad);
    const ix1 = nx + 8, iy1 = ny + 8, ix2 = nx + nw - 8, iy2 = ny + nh - 8;
    let bestD2 = Infinity;
    let sx = 0, sy = 0, cnt = 0;
    for (let y = hy1; y <= hy2; y++) {
      for (let x = hx1; x <= hx2; x++) {
        if (isContainerEndpoint && x > ix1 && x < ix2 && y > iy1 && y < iy2) continue;
        if (ccMap[y * w + x] !== cc) continue;
        const qx = Math.max(nx, Math.min(nx + nw, x));
        const qy = Math.max(ny, Math.min(ny + nh, y));
        const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
        if (d2 < bestD2 - 4) {
          bestD2 = d2;
          sx = x; sy = y; cnt = 1;
        } else if (d2 <= bestD2 + 4) {
          sx += x; sy += y; cnt++;
        }
      }
    }
    return cnt > 0 ? [Math.round(sx / cnt), Math.round(sy / cnt)] : null;
  };

  const computeTipScore = (cc: number, ni: number, entry: [number, number] | null): number => {
    if (!entry) return 0;
    const [ex, ey] = entry;
    const [rawNx, rawNy, rawNw, rawNh] = epTraceBox(ni);
    const ncx = rawNx + rawNw / 2, ncy = rawNy + rawNh / 2;
    // Walk ~16px along cc from entry to get shaft pixel & incoming unit vector d pointing INTO ni
    const localVis = new Map<number, number>();
    const lq: number[] = [ey * w + ex];
    localVis.set(ey * w + ex, 0);
    let backX = ex, backY = ey, maxStep = 0;
    let head = 0;
    while (head < lq.length && lq.length < 300) {
      const cur = lq[head++];
      const step = localVis.get(cur)!;
      const cy = Math.floor(cur / w), cx = cur - cy * w;
      if (step >= 12 && step <= 20 && step > maxStep) {
        maxStep = step;
        backX = cx; backY = cy;
      }
      if (step >= 20) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy; if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx; if (nx < 0 || nx >= w) continue;
          const nidx = ny * w + nx;
          if (ccMap[nidx] === cc && !localVis.has(nidx)) {
            localVis.set(nidx, step + 1);
            lq.push(nidx);
          }
        }
      }
    }
    let dx = ex - backX, dy = ey - backY;
    let dLen = Math.hypot(dx, dy);
    if (dLen < 4) {
      dx = ncx - ex; dy = ncy - ey;
      dLen = Math.hypot(dx, dy);
      if (dLen < 1) return 0;
    }
    dx /= dLen; dy /= dLen;
    const nxv = -dy, nyv = dx;
    const spans: number[] = [];
    const lefts: number[] = [];
    const rights: number[] = [];
    for (let t = -3; t <= 20; t++) {
      const px = ex - t * dx, py = ey - t * dy;
      let minS = 99, maxS = -99;
      for (let s = -10; s <= 10; s++) {
        const rx = Math.round(px + s * nxv), ry = Math.round(py + s * nyv);
        if (rx < 0 || rx >= w || ry < 0 || ry >= h) continue;
        if (closed[ry * w + rx] === 1) {
          if (s < minS) minS = s;
          if (s > maxS) maxS = s;
        }
      }
      if (maxS >= minS) {
        spans.push(maxS - minS + 1);
        lefts.push(Math.max(0, -minS));
        rights.push(Math.max(0, maxS));
      } else {
        spans.push(0);
        lefts.push(0);
        rights.push(0);
      }
    }
    const t0 = spans.findIndex((sp) => sp > 0);
    if (t0 < 0 || t0 + 14 >= spans.length) return 0;
    const tipSlices = spans.slice(t0, t0 + 3).filter((sp) => sp > 0);
    const wTip = tipSlices.length ? Math.min(...tipSlices) : 99;
    const shaftSlices = [...spans.slice(t0 + 12, t0 + 20)].filter((sp) => sp > 0).sort((a, b) => a - b);
    if (!shaftSlices.length) return 0;
    const wShaft = shaftSlices[Math.floor(shaftSlices.length / 2)];
    let wMax = 0, symBest = 0;
    for (let k = t0 + 3; k <= Math.min(spans.length - 1, t0 + 11); k++) {
      if (spans[k] > wMax) {
        wMax = spans[k];
        const l = lefts[k], r = rights[k];
        symBest = Math.min(l, r) / Math.max(1, Math.max(l, r));
      }
    }
    const flareGain = wMax - wShaft;
    const taperDrop = wMax - wTip;
    return symBest >= 0.45 && flareGain >= 2.5 && taperDrop >= 2.0
      ? flareGain + taperDrop + symBest * 4
      : 0;
  };

  const semanticRank = (ni: number): number => {
    const ep = endpoints[ni] as { icon?: string; text?: string };
    const icon = ep.icon || '';
    const txt = (ep.text || '').toLowerCase();
    if ((icon === 'aws-s3' || icon === 'aws-cloudwatch') && /\b(?:events?|alarm|trigger|dlq)\b/i.test(txt)) {
      return 8;
    }
    return FLOW_RANK_ORDER[icon] ?? 8;
  };

  const orientEdge = (cc: number, a: number, b: number): [number, number] => {
    const entA = findEntryPoint(cc, a);
    const entB = findEntryPoint(cc, b);
    const tipA = computeTipScore(cc, a, entA);
    const tipB = computeTipScore(cc, b, entB);
    const localYoloScore = (ent: [number, number] | null): number => {
      if (!ent) return 0;
      const [ex, ey] = ent;
      let sc = 0;
      for (const ar of arrows) {
        const acx = ar.box[0] + ar.box[2] / 2, acy = ar.box[1] + ar.box[3] / 2;
        if (Math.hypot(acx - ex, acy - ey) <= 22) sc += 1;
      }
      for (const cs of connectorStarts) {
        const csx = cs.box[0] + cs.box[2] / 2, csy = cs.box[1] + cs.box[3] / 2;
        if (Math.hypot(csx - ex, csy - ey) <= 22) sc -= 1;
      }
      return sc;
    };
    const yA = localYoloScore(entA), yB = localYoloScore(entB);
    if (Math.abs(tipB - tipA) >= 6.0) {
      return tipB > tipA ? [a, b] : [b, a];
    }
    if (yA !== yB) return yB > yA ? [a, b] : [b, a];
    if (Math.abs(tipB - tipA) >= 2.5) {
      return tipB > tipA ? [a, b] : [b, a];
    }
    return semanticRank(a) <= semanticRank(b) ? [a, b] : [b, a];
  };

  const extractCcStroke = (ccId: number): string | undefined => {
    let rs = 0, gs = 0, bs = 0, cnt = 0;
    const stride = Math.max(1, Math.floor((w * h) / 60000));
    for (let i = 0; i < w * h; i += stride) {
      if (ccMap[i] !== ccId) continue;
      const p = i * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      if (Math.max(255 - r, 255 - g, 255 - b) < 50) continue;
      rs += r; gs += g; bs += b; cnt++;
      if (cnt >= 120) break;
    }
    if (!cnt) return undefined;
    const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${toHex(rs / cnt)}${toHex(gs / cnt)}${toHex(bs / cnt)}`;
  };

  const edges: Array<{ from: string; to: string; label?: string; style?: { stroke?: string; strokeWidth?: number } }> = [];
  const edgeCcs: number[] = [];
  const seenPairs = new Set<string>();

  // Build nearest-owner halo map (Int32Array, rounded coords) so multi-node CCs trace
  // direct halo-to-halo segments without first-writer-wins drops on adjacent nodes.
  const haloOwner = new Int32Array(w * h);
  const haloDist2 = new Float32Array(w * h);
  haloDist2.fill(Infinity);
  for (let ni = 0; ni < endpoints.length; ni++) {
    const [rawNx, rawNy, rawNw, rawNh] = epTraceBox(ni);
    const nx = Math.round(rawNx), ny = Math.round(rawNy), nw = Math.round(rawNw), nh = Math.round(rawNh);
    const isContainerEndpoint = ni >= nodes.length;
    const pad = isContainerEndpoint ? 10 : 14;
    const hx1 = Math.max(0, nx - pad), hy1 = Math.max(0, ny - pad);
    const hx2 = Math.min(w - 1, nx + nw + pad), hy2 = Math.min(h - 1, ny + nh + pad);
    const ix1 = nx + 8, iy1 = ny + 8, ix2 = nx + nw - 8, iy2 = ny + nh - 8;
    for (let y = hy1; y <= hy2; y++) {
      for (let x = hx1; x <= hx2; x++) {
        if (isContainerEndpoint && x > ix1 && x < ix2 && y > iy1 && y < iy2) continue;
        const idx = y * w + x;
        const qx = Math.max(nx, Math.min(nx + nw, x));
        const qy = Math.max(ny, Math.min(ny + nh, y));
        const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
        if (d2 < haloDist2[idx]) {
          haloDist2[idx] = d2;
          haloOwner[idx] = ni + 1;
        }
      }
    }
  }

  let visitedStamp: Int32Array | null = null;
  let bfsSteps: Uint16Array | null = null;
  let bfsToken = 0;
  const bfsQ = queue;

  const isValidEdgePair = (a: number, b: number): boolean => {
    if (a < nodes.length && b < nodes.length) return true;
    const isSkipCont = (idx: number) => {
      if (idx < nodes.length) return false;
      const t = (endpoints[idx] as { text?: string }).text ?? '';
      return /^(?:group \d+|availability zone|aws cloud|connection|corporate data)$/i.test(t.trim());
    };
    if (isSkipCont(a) || isSkipCont(b)) return false;
    if (a >= nodes.length && b >= nodes.length && iou(endpoints[a].box, endpoints[b].box) > 0.15) return false;
    return true;
  };

  const hasWireOrMarkerOutside = (ccId: number, aIdx: number, bIdx: number): boolean => {
    const [ax, ay, aw, ah] = epTraceBox(aIdx);
    const [bx, by, bw, bh] = epTraceBox(bIdx);
    const minX = Math.max(0, Math.floor(Math.min(ax, bx) - 12));
    const minY = Math.max(0, Math.floor(Math.min(ay, by) - 12));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(ax + aw, bx + bw) + 12));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(ay + ah, by + bh) + 12));
    let outPx = 0;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (ccMap[y * w + x] !== ccId) continue;
        const inA = x >= ax - 2 && x <= ax + aw + 2 && y >= ay - 2 && y <= ay + ah + 2;
        const inB = x >= bx - 2 && x <= bx + bw + 2 && y >= by - 2 && y <= by + bh + 2;
        if (!inA && !inB) {
          outPx++;
          if (outPx >= 8) return true;
        }
      }
    }
    for (const m of [...arrows, ...connectorStarts]) {
      const mx = m.box[0] + m.box[2] / 2;
      const my = m.box[1] + m.box[3] / 2;
      if (mx >= minX && mx <= maxX && my >= minY && my <= maxY && ccTouchesBox(ccId, m.box)) return true;
    }
    return false;
  };

  for (const [cc, idxs] of ccToNodes.entries()) {
    if (idxs.length < 2 || idxs.length > 30) continue;
    const stroke = extractCcStroke(cc);

    if (idxs.length === 2) {
      if (!isValidEdgePair(idxs[0], idxs[1]) || !hasWireOrMarkerOutside(cc, idxs[0], idxs[1])) continue;
      const [src, dst] = orientEdge(cc, idxs[0], idxs[1]);
      const key = `${endpoints[src].id}->${endpoints[dst].id}`;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        edges.push({
          from: endpoints[src].id,
          to: endpoints[dst].id,
          ...(stroke || dashedCcSet.has(cc) ? { style: { ...(stroke ? { stroke } : {}), strokeWidth: 1.5, ...(dashedCcSet.has(cc) ? { strokeStyle: 'dashed' as const } : {}) } } : {}),
        });
        edgeCcs.push(cc);
      }
      continue;
    }

    // Multi-node CC (> 2): walk along cc pixels from each endpoint's halo,
    // stopping at the first reached neighbor halo(s) to prevent transitive A->C shortcuts.
    if (!visitedStamp) {
      visitedStamp = new Int32Array(w * h);
      bfsSteps = new Uint16Array(w * h);
    }
    const idxSet = new Set(idxs);
    const directPairs = new Set<string>();

    for (const u of idxs) {
      bfsToken++;
      let qh = 0, qt = 0;
      const [rawUx, rawUy, rawUw, rawUh] = epTraceBox(u);
      const ux = Math.round(rawUx), uy = Math.round(rawUy), uw = Math.round(rawUw), uh = Math.round(rawUh);
      const up = u >= nodes.length ? 10 : 14;
      const x1 = Math.max(0, ux - up), y1 = Math.max(0, uy - up);
      const x2 = Math.min(w - 1, ux + uw + up), y2 = Math.min(h - 1, uy + uh + up);
      for (let y = y1; y <= y2; y++) {
        for (let x = x1; x <= x2; x++) {
          const idx = y * w + x;
          if (ccMap[idx] === cc && haloOwner[idx] === u + 1 && visitedStamp[idx] !== bfsToken) {
            visitedStamp[idx] = bfsToken;
            bfsSteps![idx] = 0;
            bfsQ[qt++] = idx;
          }
        }
      }
      while (qh < qt) {
        const cur = bfsQ[qh++];
        const cy = Math.floor(cur / w);
        const cx = cur - cy * w;
        const curSteps = bfsSteps![cur];
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const nidx = ny * w + nx;
            if (ccMap[nidx] !== cc || visitedStamp[nidx] === bfsToken) continue;
            visitedStamp[nidx] = bfsToken;
            bfsSteps![nidx] = curSteps + 1;
            const owner = haloOwner[nidx] - 1;
            if (owner >= 0 && owner !== u && idxSet.has(owner)) {
              if (isValidEdgePair(u, owner) && (curSteps >= 8 || hasWireOrMarkerOutside(cc, u, owner))) {
                const pairKey = u < owner ? `${u}:${owner}` : `${owner}:${u}`;
                directPairs.add(pairKey);
              }
              continue; // stop at reached endpoint halo
            }
            bfsQ[qt++] = nidx;
          }
        }
      }
    }

    for (const pk of directPairs) {
      const [aStr, bStr] = pk.split(':');
      const a = Number(aStr), b = Number(bStr);
      const [src, dst] = orientEdge(cc, a, b);
      const key = `${endpoints[src].id}->${endpoints[dst].id}`;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        edges.push({
          from: endpoints[src].id,
          to: endpoints[dst].id,
          ...(stroke || dashedCcSet.has(cc) ? { style: { ...(stroke ? { stroke } : {}), strokeWidth: 1.5, ...(dashedCcSet.has(cc) ? { strokeStyle: 'dashed' as const } : {}) } } : {}),
        });
        edgeCcs.push(cc);
      }
    }
  }

  // Attach edgeLabels to the nearest traced connector (supporting multi-node CCs)
  if (edges.length > 0 && edgeLabels.length > 0) {
    const ccToEdgeIdxs = new Map<number, number[]>();
    for (let ei = 0; ei < edgeCcs.length; ei++) {
      const list = ccToEdgeIdxs.get(edgeCcs[ei]) ?? [];
      list.push(ei);
      ccToEdgeIdxs.set(edgeCcs[ei], list);
    }
    const nodeById = new Map(endpoints.map((n) => [n.id, n.box]));
    const segDist2 = (ei: number, px: number, py: number): number => {
      const a = nodeById.get(edges[ei].from), b = nodeById.get(edges[ei].to);
      if (!a || !b) return Infinity;
      const ax = a[0] + a[2] / 2, ay = a[1] + a[3] / 2;
      const bx0 = b[0] + b[2] / 2, by0 = b[1] + b[3] / 2;
      const dx = bx0 - ax, dy = by0 - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const qx = ax + t * dx, qy = ay + t * dy;
      return (px - qx) * (px - qx) + (py - qy) * (py - qy);
    };
    const usedEdgeLabels = new Set<string>();
    for (const el of edgeLabels) {
      const lblText = el.text.trim();
      if (!lblText || /^\d{2,}$/.test(lblText)) continue;
      const lblKey = `${lblText}@${el.box[0]},${el.box[1]}`;
      if (usedEdgeLabels.has(lblKey)) continue;
      usedEdgeLabels.add(lblKey);
      const [bx, by, bw, bh] = el.box;
      const ecx = bx + bw / 2;
      const ecy = by + bh / 2;
      const pad = 26;
      const x1 = Math.max(0, Math.floor(bx - pad));
      const y1 = Math.max(0, Math.floor(by - pad));
      const x2 = Math.min(w - 1, Math.ceil(bx + bw + pad));
      const y2 = Math.min(h - 1, Math.ceil(by + bh + pad));

      let bestCc = -1;
      let bestDist2 = Infinity;
      for (let y = y1; y <= y2; y++) {
        for (let x = x1; x <= x2; x++) {
          const cc = ccMap[y * w + x];
          if (cc > 0 && ccToEdgeIdxs.has(cc)) {
            const d2 = (x - ecx) * (x - ecx) + (y - ecy) * (y - ecy);
            if (d2 < bestDist2) {
              bestDist2 = d2;
              bestCc = cc;
            }
          }
        }
      }

      if (bestCc > 0) {
        const candidates = ccToEdgeIdxs.get(bestCc)!.filter((ei) => !edges[ei].label);
        if (candidates.length > 0) {
          candidates.sort((a, b) => segDist2(a, ecx, ecy) - segDist2(b, ecx, ecy));
          edges[candidates[0]].label = el.text;
        }
      } else {
        // Fallback: closest edge midpoint between source and target node centers
        let bestEi = -1;
        let bestMidDist2 = Infinity;
        const nodeById = new Map(endpoints.map((n) => [n.id, n.box]));
        for (let ei = 0; ei < edges.length; ei++) {
          if (edges[ei].label) continue;
          const a = nodeById.get(edges[ei].from);
          const b = nodeById.get(edges[ei].to);
          if (!a || !b) continue;
          const mx = (a[0] + a[2] / 2 + b[0] + b[2] / 2) / 2;
          const my = (a[1] + a[3] / 2 + b[1] + b[3] / 2) / 2;
          const d2 = (mx - ecx) * (mx - ecx) + (my - ecy) * (my - ecy);
          if (d2 < bestMidDist2) {
            bestMidDist2 = d2;
            bestEi = ei;
          }
        }
        if (bestEi >= 0 && bestMidDist2 < 180 * 180) {
          edges[bestEi].label = el.text;
        }
      }
    }
  }

  return edges;
}

type ContainerStyle = NonNullable<RawVisionSpec['containers'][number]['style']>;

function toHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function medianNum(vals: number[]): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * Pure-TS Canvas Horizontal/Vertical Dashed-Rectangle Detector.
 * Supplements YOLO container detections so tall dashed containers (Availability zone)
 * and wide dashed containers (Auto Scaling group) are reliably detected.
 */
function detectDashedRectangles(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): Array<[number, number, number, number]> {
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const luma = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    if (luma < 225) ink[i] = 1;
  }

  const minW = Math.max(70, Math.round(w * 0.055));
  const minH = Math.max(70, Math.round(h * 0.08));
  const maxGap = 14;

  interface HSeg { y: number; x1: number; x2: number }
  interface VSeg { x: number; y1: number; y2: number }
  const rawH: HSeg[] = [];
  const rawV: VSeg[] = [];

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let start = -1;
    let lastInk = -1;
    for (let x = 0; x < w; x++) {
      if (ink[rowOff + x]) {
        if (start < 0) start = x;
        lastInk = x;
      } else if (start >= 0 && x - lastInk > maxGap) {
        if (lastInk - start >= minW) rawH.push({ y, x1: start, x2: lastInk });
        start = -1;
      }
    }
    if (start >= 0 && lastInk - start >= minW) rawH.push({ y, x1: start, x2: lastInk });
  }

  for (let x = 0; x < w; x++) {
    let start = -1;
    let lastInk = -1;
    for (let y = 0; y < h; y++) {
      if (ink[y * w + x]) {
        if (start < 0) start = y;
        lastInk = y;
      } else if (start >= 0 && y - lastInk > maxGap) {
        if (lastInk - start >= minH) rawV.push({ x, y1: start, y2: lastInk });
        start = -1;
      }
    }
    if (start >= 0 && lastInk - start >= minH) rawV.push({ x, y1: start, y2: lastInk });
  }

  // Merge adjacent rows/cols into single line segments
  const hLines: HSeg[] = [];
  for (const s of rawH) {
    const prev = hLines.find(
      (l) => Math.abs(l.y - s.y) <= 2 && Math.abs(l.x1 - s.x1) <= 16 && Math.abs(l.x2 - s.x2) <= 16,
    );
    if (prev) {
      prev.y = Math.round((prev.y + s.y) / 2);
      prev.x1 = Math.min(prev.x1, s.x1);
      prev.x2 = Math.max(prev.x2, s.x2);
    } else {
      hLines.push({ ...s });
    }
  }

  const vLines: VSeg[] = [];
  for (const s of rawV) {
    const prev = vLines.find(
      (l) => Math.abs(l.x - s.x) <= 2 && Math.abs(l.y1 - s.y1) <= 16 && Math.abs(l.y2 - s.y2) <= 16,
    );
    if (prev) {
      prev.x = Math.round((prev.x + s.x) / 2);
      prev.y1 = Math.min(prev.y1, s.y1);
      prev.y2 = Math.max(prev.y2, s.y2);
    } else {
      vLines.push({ ...s });
    }
  }

  const imgArea = w * h;
  const candidates: Array<[number, number, number, number]> = [];
  const tol = 32;

  for (let i = 0; i < hLines.length; i++) {
    const top = hLines[i];
    for (let j = i + 1; j < hLines.length; j++) {
      const bot = hLines[j];
      const bh = bot.y - top.y;
      if (bh < minH) continue;
      if (Math.abs(top.x1 - bot.x1) > tol * 2 || Math.abs(top.x2 - bot.x2) > tol * 2) continue;

      const xLeftApprox = Math.max(top.x1, bot.x1);
      const xRightApprox = Math.min(top.x2, bot.x2);
      const bwApprox = xRightApprox - xLeftApprox;
      if (bwApprox < minW) continue;

      const vLeft = vLines.find(
        (v) => Math.abs(v.x - xLeftApprox) <= tol && v.y1 <= top.y + tol && v.y2 >= bot.y - tol,
      );
      if (!vLeft) continue;
      const vRight = vLines.find(
        (v) => Math.abs(v.x - xRightApprox) <= tol && v.y1 <= top.y + tol && v.y2 >= bot.y - tol,
      );
      if (!vRight) continue;

      const rx = Math.min(vLeft.x, xLeftApprox);
      const rw = Math.max(vRight.x, xRightApprox) - rx;
      const area = rw * bh;
      if (area >= 0.012 * imgArea && area <= 0.96 * imgArea) {
        candidates.push([rx, top.y, rw, bh]);
      }
    }
  }

  candidates.sort((a, b) => b[2] * b[3] - a[2] * a[3]);
  const kept: Array<[number, number, number, number]> = [];
  for (const c of candidates) {
    if (!kept.some((k) => iou(c, k) > 0.78)) kept.push(c);
  }
  return kept;
}

/**
 * Detect saturated square cloud-service icon tiles (e.g. AWS/Azure/GCP icons)
 * and return tight icon+caption bounding boxes [x, y, w, h].
 */
function detectColoredServiceIcons(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): Array<[number, number, number, number]> {
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const diff = max - min;
    if (diff >= 42 && max > 0 && diff / max >= 0.30) {
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luma < 235) mask[i] = 1;
    }
  }

  const visited = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
  const minSide = Math.max(36, Math.round(Math.min(w, h) * 0.032));
  const maxSide = Math.min(180, Math.round(Math.min(w, h) * 0.14));
  const icons: Array<[number, number, number, number]> = [];

  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || visited[i]) continue;
    let qh = 0, qt = 0;
    q[qt++] = i;
    visited[i] = 1;
    let minX = w, minY = h, maxX = 0, maxY = 0, count = 0;
    while (qh < qt) {
      const cur = q[qh++];
      const cy = Math.floor(cur / w);
      const cx = cur - cy * w;
      count++;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nidx = ny * w + nx;
          if (mask[nidx] && !visited[nidx]) {
            visited[nidx] = 1;
            q[qt++] = nidx;
          }
        }
      }
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw < minSide || bw > maxSide || bh < minSide || bh > maxSide) continue;
    const ratio = bw / bh;
    if (ratio < 0.65 || ratio > 1.50) continue;
    if (count < 0.12 * bw * bh) continue;
    // Skip solid blue step-badge squares (white digit inside, no dark text below)
    let belowDark = 0;
    const by1 = Math.min(h - 1, maxY + 2);
    const by2 = Math.min(h - 1, maxY + Math.max(24, Math.round(bh * 0.65)));
    for (let y = by1; y <= by2; y++) {
      for (let x = Math.max(0, minX - 10); x <= Math.min(w - 1, maxX + 10); x++) {
        const p = (y * w + x) * 4;
        const luma = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
        if (luma < 150) belowDark++;
      }
    }
    if (belowDark < 6) continue;
    const nx = Math.max(0, minX - 6);
    const ny = Math.max(0, minY - 4);
    const nw = Math.min(w - nx, bw + 12);
    const nh = Math.min(h - ny, bh + Math.max(36, Math.round(bh * 0.65)));
    icons.push([nx, ny, nw, nh]);
  }
  return icons;
}

/**
 * Detect borderless pastel-tinted containers (e.g. blue DATABASE or yellow APPLICATION tiers).
 */
function detectPastelContainers(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): Array<[number, number, number, number]> {
  const step = 2;
  const gw = Math.ceil(w / step);
  const gh = Math.ceil(h / step);
  const mask = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y = gy * step;
    for (let gx = 0; gx < gw; gx++) {
      const p = (y * w + gx * step) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const diff = max - min;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (diff >= 10 && diff <= 70 && luma >= 190 && luma < 248) {
        mask[gy * gw + gx] = 1;
      }
    }
  }
  const visited = new Uint8Array(gw * gh);
  const q = new Int32Array(gw * gh);
  const out: Array<[number, number, number, number]> = [];
  const imgArea = w * h;
  for (let i = 0; i < gw * gh; i++) {
    if (!mask[i] || visited[i]) continue;
    let qh = 0, qt = 0;
    q[qt++] = i;
    visited[i] = 1;
    let minX = gw, minY = gh, maxX = 0, maxY = 0, cnt = 0;
    while (qh < qt) {
      const cur = q[qh++];
      const cy = Math.floor(cur / gw);
      const cx = cur - cy * gw;
      cnt++;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      const dirs = [cur - 1, cur + 1, cur - gw, cur + gw];
      for (const n of dirs) {
        if (n < 0 || n >= gw * gh) continue;
        const nx = n % gw;
        if (Math.abs(nx - cx) > 1) continue;
        if (mask[n] && !visited[n]) {
          visited[n] = 1;
          q[qt++] = n;
        }
      }
    }
    const rx = minX * step, ry = minY * step;
    const rw = (maxX - minX + 1) * step;
    const rh = (maxY - minY + 1) * step;
    const area = rw * rh;
    if (rw >= 160 && rh >= 100 && area >= 0.025 * imgArea && area <= 0.75 * imgArea && cnt * step * step >= 0.30 * area) {
      out.push([rx, ry, rw, rh]);
    }
  }
  return out;
}

/**
 * Snap each container's 4 edges to the nearest strong horizontal/vertical stroke within ±8px
 * so border style sampling and border erasure align with the exact rendered stroke pixels.
 */
function snapContainerBox(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  box: [number, number, number, number],
): [number, number, number, number] {
  const [cx, cy, cw, ch] = box;
  const isInk = (x: number, y: number): boolean => {
    const p = (y * w + x) * 4;
    return 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2] < 225;
  };

  let x1 = cx;
  let x2 = cx + cw;
  let y1 = cy;
  let y2 = cy + ch;

  const yStart = Math.max(0, cy + 4);
  const yEnd = Math.min(h - 1, cy + ch - 4);
  const vSpan = Math.max(1, yEnd - yStart);

  for (const [baseX, assign] of [
    [x1, (nx: number) => { x1 = nx; }],
    [x2, (nx: number) => { x2 = nx; }],
  ] as const) {
    let bestX = baseX;
    let bestCnt = 0;
    for (let dx = -8; dx <= 8; dx++) {
      const tx = baseX + dx;
      if (tx < 0 || tx >= w) continue;
      let cnt = 0;
      for (let y = yStart; y <= yEnd; y++) {
        if (isInk(tx, y)) cnt++;
      }
      if (cnt > bestCnt || (cnt === bestCnt && Math.abs(tx - baseX) < Math.abs(bestX - baseX))) {
        bestCnt = cnt;
        bestX = tx;
      }
    }
    if (bestCnt >= 0.18 * vSpan) assign(bestX);
  }

  const xStart = Math.max(0, x1 + 4);
  const xEnd = Math.min(w - 1, x2 - 4);
  const hSpan = Math.max(1, xEnd - xStart);

  for (const [baseY, assign] of [
    [y1, (ny: number) => { y1 = ny; }],
    [y2, (ny: number) => { y2 = ny; }],
  ] as const) {
    let bestY = baseY;
    let bestCnt = 0;
    for (let dy = -8; dy <= 8; dy++) {
      const ty = baseY + dy;
      if (ty < 0 || ty >= h) continue;
      let cnt = 0;
      for (let x = xStart; x <= xEnd; x++) {
        if (isInk(x, ty)) cnt++;
      }
      if (cnt > bestCnt || (cnt === bestCnt && Math.abs(ty - baseY) < Math.abs(bestY - baseY))) {
        bestCnt = cnt;
        bestY = ty;
      }
    }
    if (bestCnt >= 0.18 * hSpan) assign(bestY);
  }

  if (x2 - x1 >= 24 && y2 - y1 >= 24) {
    return [x1, y1, x2 - x1, y2 - y1];
  }
  return box;
}

/**
 * Sample pixels along a snapped container's perimeter and interior to extract:
 *  - Exact border color (stroke hex)
 *  - Border thickness (strokeWidth: 1..4)
 *  - Solid vs dashed (strokeStyle: 'dashed' if gap ratio > 20%, else 'solid')
 *  - Interior background tint (fill + fillOpacity)
 */
function extractContainerStyle(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  box: [number, number, number, number],
): ContainerStyle {
  const [cx, cy, cw, ch] = box;
  const inkR: number[] = [];
  const inkG: number[] = [];
  const inkB: number[] = [];
  const inkLuma: number[] = [];
  const thicknesses: number[] = [];
  let totalSamples = 0;
  let gapSamples = 0;

  const sampleEdgePoint = (px: number, py: number, horizontal: boolean) => {
    totalSamples++;
    let minLuma = 255;
    let bestR = 255, bestG = 255, bestB = 255;
    let thick = 0;
    for (let d = -2; d <= 2; d++) {
      const sx = horizontal ? px : Math.max(0, Math.min(w - 1, px + d));
      const sy = horizontal ? Math.max(0, Math.min(h - 1, py + d)) : py;
      const p = (sy * w + sx) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luma < 228) thick++;
      if (luma < minLuma) {
        minLuma = luma;
        bestR = r; bestG = g; bestB = b;
      }
    }
    if (minLuma < 228) {
      inkR.push(bestR);
      inkG.push(bestG);
      inkB.push(bestB);
      inkLuma.push(minLuma);
      thicknesses.push(Math.max(1, Math.min(4, thick)));
    } else {
      gapSamples++;
    }
  };

  // Sample bottom edge, left edge, right edge, and right 60% of top edge (avoiding top-left title text)
  const xMin = Math.max(0, cx + 10);
  const xMax = Math.min(w - 1, cx + cw - 10);
  const yMin = Math.max(0, cy + 10);
  const yMax = Math.min(h - 1, cy + ch - 10);

  const botY = Math.max(0, Math.min(h - 1, cy + ch));
  const topY = Math.max(0, Math.min(h - 1, cy));
  const topStart = Math.min(xMax, cx + Math.round(cw * 0.4));
  for (let x = xMin; x <= xMax; x += 2) sampleEdgePoint(x, botY, true);
  for (let x = topStart; x <= xMax; x += 2) sampleEdgePoint(x, topY, true);

  const leftX = Math.max(0, Math.min(w - 1, cx));
  const rightX = Math.max(0, Math.min(w - 1, cx + cw));
  for (let y = yMin; y <= yMax; y += 2) sampleEdgePoint(leftX, y, false);
  for (let y = yMin; y <= yMax; y += 2) sampleEdgePoint(rightX, y, false);

  const style: ContainerStyle = {};
  if (totalSamples > 0) {
    const gapRatio = gapSamples / totalSamples;
    style.strokeStyle = gapRatio > 0.20 ? 'dashed' : 'solid';
  } else {
    style.strokeStyle = 'dashed';
  }

  if (inkR.length > 0) {
    // Use darker half of ink pixels to avoid anti-aliased edge wash-out
    const sortedL = [...inkLuma].sort((a, b) => a - b);
    const cutoff = sortedL[Math.floor(sortedL.length * 0.55)];
    const cr: number[] = [], cg: number[] = [], cb: number[] = [];
    for (let i = 0; i < inkLuma.length; i++) {
      if (inkLuma[i] <= cutoff) {
        cr.push(inkR[i]); cg.push(inkG[i]); cb.push(inkB[i]);
      }
    }
    style.stroke = toHex(medianNum(cr), medianNum(cg), medianNum(cb));
    style.strokeWidth = Math.max(1, Math.min(4, Math.round(medianNum(thicknesses))));
  } else {
    style.strokeWidth = 1.5;
  }

  // Sample interior background tint (avoiding top header band and dark foreground elements)
  const ix1 = Math.max(0, cx + 14);
  const iy1 = Math.max(0, cy + 38);
  const ix2 = Math.min(w - 1, cx + cw - 14);
  const iy2 = Math.min(h - 1, cy + ch - 14);
  if (ix2 > ix1 + 10 && iy2 > iy1 + 10) {
    const bgR: number[] = [], bgG: number[] = [], bgB: number[] = [];
    let whiteCnt = 0;
    const stepX = Math.max(4, Math.floor((ix2 - ix1) / 14));
    const stepY = Math.max(4, Math.floor((iy2 - iy1) / 14));
    for (let y = iy1; y <= iy2; y += stepY) {
      for (let x = ix1; x <= ix2; x += stepX) {
        const p = (y * w + x) * 4;
        const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        if (luma > 210) {
          bgR.push(r); bgG.push(g); bgB.push(b);
          if (Math.min(r, g, b) >= 247) whiteCnt++;
        }
      }
    }
    if (bgR.length >= 6) {
      const mr = medianNum(bgR), mg = medianNum(bgG), mb = medianNum(bgB);
      const minC = Math.min(mr, mg, mb);
      const maxC = Math.max(mr, mg, mb);
      const whiteFrac = whiteCnt / bgR.length;
      const spread = Math.max(Math.max(...bgR) - Math.min(...bgR), Math.max(...bgB) - Math.min(...bgB));
      const mixedTransparent = whiteFrac > 0.20 && (spread > 28 || style.strokeStyle === 'dashed');
      if (!mixedTransparent && (minC < 246 || maxC - minC > 6)) {
        style.fill = toHex(mr, mg, mb);
        style.fillOpacity = 0.75;
      }
    }
  }

  return style;
}

const WATERMARK_PATTERNS = [/\bmade\s+with\s+plota\b/i, /^plota$/i];
const EDGE_LABEL_RE = /^(?:yes|no|true|false|ok|cancel|error|success|retry|y|n|https?|grpc|rest|sql|tcp|tls|ssl|auth|oauth|jwt|read|write|query|send|receive|publish|subscribe|trigger|invoke|notify|store|cache\s*hit|cache\s*miss|valid|invalid|pass|fail|approved?|rejected?|submit|fetch|load|save|sync|async|events?|logs?|metrics?|queue\s*polling|polling|scale\s*out(?:\s*\/\s*(?:scale\s*in)?)?|scale\s*in|(?:s3\s*)?(?:put|get|read|write|pub)\s*\/\s*(?:get|put|write|read|sub)|\d[\d,.\s]*(?:messages?|essages?|msgs?|requests?|reqs?|events?|packets?|calls?|queries?|kb|mb|gb|tb|bytes?|ms|sec|s)\s*(?:\/\s*(?:s|sec|second|min|minute|hr|hour))?.*|(?:messages?|essages?|msgs?|requests?|reqs?|events?)\s*\/\s*(?:s|sec|min|hr))$/i;

/**
 * Text the reader made up from icon artwork ("<=)", "7 ~—\\", "nn S"): too
 * few letters, or mostly symbols. A 1-2 digit number is kept (step badges).
 */
export function isOcrNoise(text: string): boolean {
  const t = text.trim();
  if (/^\d{1,2}$/.test(t) || isEdgeLabelWord(t)) return false;
  const chars = t.replace(/\s+/g, '');
  const alnum = (chars.match(/[A-Za-z0-9]/g) ?? []).length;
  if (alnum < 2 || alnum / Math.max(1, chars.length) < 0.6) return true;
  // a real word: three or more letters/digits, or a two-character acronym (AI, S3, DB)
  const real = (w: string): boolean => {
    const a = w.replace(/[^A-Za-z0-9]/g, '');
    return a.length >= 3 || (a.length === 2 && /^[A-Z0-9]+$/.test(a) && /[A-Z]/.test(a));
  };
  return !t.split(/\s+/).some(real);
}

export function isWatermarkText(text: string): boolean {
  const t = text.trim();
  return WATERMARK_PATTERNS.some((re) => re.test(t));
}

export function isEdgeLabelWord(text: string): boolean {
  return EDGE_LABEL_RE.test(text.trim());
}

export function isDarkBannerText(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  box: [number, number, number, number],
): boolean {
  const [bx, by, bw, bh] = box;
  if (by + bh / 2 >= h * 0.11) return false;
  const lumas: number[] = [];
  const pts: Array<[number, number]> = [
    [bx - 8, by + bh / 2],
    [bx + bw + 8, by + bh / 2],
    [bx + bw / 2, by - 8],
    [bx + bw / 2, by + bh + 8],
    [bx + bw + 24, by + bh / 2],
    [Math.round(w * 0.5), by + bh / 2],
  ];
  for (const [px, py] of pts) {
    const x = Math.max(0, Math.min(w - 1, Math.round(px)));
    const y = Math.max(0, Math.min(h - 1, Math.round(py)));
    const p = (y * w + x) * 4;
    lumas.push(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
  }
  return medianNum(lumas) < 125;
}

function hasColorfulIconAboveLabel(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  box: [number, number, number, number],
): boolean {
  const [bx, by, bw, bh] = box;
  const x1 = Math.max(0, Math.round(bx + bw * 0.15));
  const x2 = Math.min(w - 1, Math.round(bx + bw * 0.85));
  const y1 = Math.max(0, Math.round(by + bh * 0.05));
  const y2 = Math.min(h - 1, Math.round(by + bh * 0.62));
  let total = 0;
  let colorful = 0;
  const stepX = Math.max(1, Math.floor((x2 - x1) / 24));
  const stepY = Math.max(1, Math.floor((y2 - y1) / 24));
  for (let y = y1; y <= y2; y += stepY) {
    for (let x = x1; x <= x2; x += stepX) {
      const p = (y * w + x) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      total++;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 45) colorful++;
    }
  }
  return total > 0 && colorful / total >= 0.03;
}

export interface DetectedNodeShape {
  shape: VisionNodeShape;
  style: VisionNodeStyle;
  box: [number, number, number, number];
}

/**
 * Inspect pixels around an OCR text block or candidate node box to detect
 * enclosing flowchart geometry (`diamond`, `pill`, `roundRect`, `box`) and
 * extract border `stroke` and interior `fill` hex colors.
 */
export function detectNodeShapeAndStyle(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  box: [number, number, number, number],
): DetectedNodeShape | null {
  const [bx, by, bw, bh] = box;
  const cx = Math.round(bx + bw / 2);
  const cy = Math.round(by + bh / 2);
  if (cx < 4 || cx >= w - 4 || cy < 4 || cy >= h - 4) return null;

  // Estimate interior fill color from padding points around the text / inside the shape
  const fillSamplesR: number[] = [];
  const fillSamplesG: number[] = [];
  const fillSamplesB: number[] = [];
  const sampleFillPt = (px: number, py: number) => {
    const x = Math.max(0, Math.min(w - 1, Math.round(px)));
    const y = Math.max(0, Math.min(h - 1, Math.round(py)));
    const p = (y * w + x) * 4;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma > 180) {
      fillSamplesR.push(r);
      fillSamplesG.push(g);
      fillSamplesB.push(b);
    }
  };
  for (const frac of [0.25, 0.5, 0.75]) {
    sampleFillPt(bx + bw * frac, by - 4);
    sampleFillPt(bx + bw * frac, by + bh + 4);
    sampleFillPt(bx - 4, by + bh * frac);
    sampleFillPt(bx + bw + 4, by + bh * frac);
    sampleFillPt(bx + bw * frac, by + 4);
    sampleFillPt(bx + bw * frac, by + bh - 4);
  }
  const fillR = fillSamplesR.length ? medianNum(fillSamplesR) : 255;
  const fillG = fillSamplesG.length ? medianNum(fillSamplesG) : 255;
  const fillB = fillSamplesB.length ? medianNum(fillSamplesB) : 255;

  const isBorderAt = (px: number, py: number): boolean => {
    const x = Math.round(px);
    const y = Math.round(py);
    if (x < 0 || x >= w || y < 0 || y >= h) return false;
    const p = (y * w + x) * 4;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const dist = Math.abs(r - fillR) + Math.abs(g - fillG) + Math.abs(b - fillB);
    return (dist > 45 && luma < 232) || (dist > 28 && luma < 205);
  };

  const hasBorderNear = (px: number, py: number, radius = 4): boolean => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (isBorderAt(px + dx, py + dy)) return true;
      }
    }
    return false;
  };

  // Check if `box` already lies on the shape perimeter (e.g. YOLO box) or is an inner OCR text box
  const snapNear = (start: number, horiz: boolean, fixed: number): number | null => {
    for (let d = 0; d <= 5; d++) {
      for (const s of d === 0 ? [0] : [-d, d]) {
        const x = horiz ? start + s : fixed;
        const y = horiz ? fixed : start + s;
        if (isBorderAt(x, y)) return start + s;
      }
    }
    return null;
  };

  let xLeft = snapNear(bx, true, cy);
  let xRight = snapNear(bx + bw, true, cy);
  let yTop = snapNear(by, false, cx);
  let yBot = snapNear(by + bh, false, cx);

  if (xLeft === null || xRight === null || yTop === null || yBot === null) {
    const maxPadX = Math.max(Math.round(bw * 1.6), 160);
    const maxPadY = Math.max(Math.round(bh * 2.4), 110);

    const scanRay = (sx: number, sy: number, dx: number, dy: number, maxSteps: number): number | null => {
      for (let step = 1; step <= maxSteps; step++) {
        const px = sx + dx * step;
        const py = sy + dy * step;
        if (px < 0 || px >= w || py < 0 || py >= h) return null;
        if (isBorderAt(px, py) || isBorderAt(px + dy, py + dx) || isBorderAt(px - dy, py - dx)) {
          return dx !== 0 ? px : py;
        }
      }
      return null;
    };

    if (xLeft === null) xLeft = scanRay(Math.max(1, bx - 2), cy, -1, 0, maxPadX);
    if (xRight === null) xRight = scanRay(Math.min(w - 2, bx + bw + 2), cy, 1, 0, maxPadX);
    if (yTop === null) yTop = scanRay(cx, Math.max(1, by - 2), 0, -1, maxPadY);
    if (yBot === null) yBot = scanRay(cx, Math.min(h - 2, by + bh + 2), 0, 1, maxPadY);
  }

  if (xLeft === null || xRight === null || yTop === null || yBot === null) return null;
  const sw = xRight - xLeft;
  const sh = yBot - yTop;
  if (sw < 32 || sh < 20) return null;

  const scx = (xLeft + xRight) / 2;
  const scy = (yTop + yBot) / 2;

  const sampleLineRatio = (
    x0: number, y0: number, x1: number, y1: number, steps: number, tol = 4,
    inkR?: number[], inkG?: number[], inkB?: number[],
  ): number => {
    let hits = 0;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = x0 + (x1 - x0) * t;
      const py = y0 + (y1 - y0) * t;
      let hit = false;
      for (let dy = -tol; dy <= tol && !hit; dy++) {
        for (let dx = -tol; dx <= tol && !hit; dx++) {
          const sx = Math.round(px + dx);
          const sy = Math.round(py + dy);
          if (isBorderAt(sx, sy)) {
            hit = true;
            if (inkR && inkG && inkB) {
              const p = (sy * w + sx) * 4;
              inkR.push(rgba[p]);
              inkG.push(rgba[p + 1]);
              inkB.push(rgba[p + 2]);
            }
          }
        }
      }
      if (hit) hits++;
    }
    return hits / (steps + 1);
  };

  const inkR: number[] = [];
  const inkG: number[] = [];
  const inkB: number[] = [];

  const topRatio = sampleLineRatio(scx - sw * 0.28, yTop, scx + sw * 0.28, yTop, 10, 4, inkR, inkG, inkB);
  const botRatio = sampleLineRatio(scx - sw * 0.28, yBot, scx + sw * 0.28, yBot, 10, 4, inkR, inkG, inkB);
  const leftRatio = sampleLineRatio(xLeft, scy - sh * 0.25, xLeft, scy + sh * 0.25, 8, 4, inkR, inkG, inkB);
  const rightRatio = sampleLineRatio(xRight, scy - sh * 0.25, xRight, scy + sh * 0.25, 8, 4, inkR, inkG, inkB);

  const corners: Array<[number, number]> = [
    [xLeft, yTop],
    [xRight, yTop],
    [xLeft, yBot],
    [xRight, yBot],
  ];
  const emptyCorners = corners.filter(([px, py]) => !hasBorderNear(px, py, 2)).length / 4;

  const diagInkR: number[] = [];
  const diagInkG: number[] = [];
  const diagInkB: number[] = [];
  const d1 = sampleLineRatio(scx + sw * 0.12, yTop + sh * 0.12, xRight - sw * 0.12, scy - sh * 0.12, 8, 4, diagInkR, diagInkG, diagInkB);
  const d2 = sampleLineRatio(xRight - sw * 0.12, scy + sh * 0.12, scx + sw * 0.12, yBot - sh * 0.12, 8, 4, diagInkR, diagInkG, diagInkB);
  const d3 = sampleLineRatio(scx - sw * 0.12, yBot - sh * 0.12, xLeft + sw * 0.12, scy + sh * 0.12, 8, 4, diagInkR, diagInkG, diagInkB);
  const d4 = sampleLineRatio(xLeft + sw * 0.12, scy - sh * 0.12, scx - sw * 0.12, yTop + sh * 0.12, 8, 4, diagInkR, diagInkG, diagInkB);
  const diagRatio = (d1 + d2 + d3 + d4) / 4;

  let shape: VisionNodeShape | null = null;
  let usedInkR = inkR;
  let usedInkG = inkG;
  let usedInkB = inkB;

  if (diagRatio >= 0.65 && emptyCorners >= 0.75 && topRatio < 0.6 && botRatio < 0.6) {
    shape = 'diamond';
    usedInkR = diagInkR;
    usedInkG = diagInkG;
    usedInkB = diagInkB;
  } else if (topRatio >= 0.7 && botRatio >= 0.7 && emptyCorners >= 0.75 && sw > sh * 1.25) {
    const r = sh / 2;
    const off = r * 0.293;
    const arcPts: Array<[number, number]> = [
      [xLeft + off, yTop + off],
      [xRight - off, yTop + off],
      [xLeft + off, yBot - off],
      [xRight - off, yBot - off],
    ];
    const arcHits = arcPts.filter(([px, py]) => hasBorderNear(px, py, 5)).length / 4;
    if (arcHits >= 0.5) {
      shape = 'pill';
    }
  }

  if (!shape && topRatio >= 0.6 && botRatio >= 0.6 && leftRatio >= 0.6 && rightRatio >= 0.6) {
    shape = emptyCorners >= 0.5 ? 'roundRect' : 'box';
  }

  if (!shape) return null;

  const stroke = usedInkR.length
    ? toHex(medianNum(usedInkR), medianNum(usedInkG), medianNum(usedInkB))
    : '#456079';
  const fill = toHex(fillR, fillG, fillB);

  return {
    shape,
    style: {
      stroke,
      strokeWidth: 1.5,
      fill,
      fillOpacity: 1,
    },
    box: [Math.round(xLeft), Math.round(yTop), Math.round(sw), Math.round(sh)],
  };
}

/**
 * Turn a decoded picture into a Plota document. `img` is the picture after
 * `visionUpscale`; the platform supplies the models and the resampler.
 */
export async function runVisionPipeline(
  img: VisionImage,
  platform: VisionPlatform,
  opts: VisionRunOptions = {},
): Promise<Doc> {
  const precision: VisionModelPrecision = opts.precision ?? DEFAULT_VISION_PRECISION;
  const progress = opts.onProgress ?? (() => undefined);
  const { w, h, rgba } = img;

  // 1. Structure detection and text recognition, side by side
  const ocrUp = Math.max(w, h) < 2200 ? 2 : 1;
  progress({ phase: 'detect', label: 'Finding shapes, containers and arrows' });
  const [yoloBoxes, ocrLines] = await Promise.all([
    runYolo(platform, img, precision),
    platform.ocrLines(img, ocrUp),
  ]);
  progress({ phase: 'trace', label: 'Reading labels and tracing connectors' });

  const rawOcr: OcrItem[] = [];
  for (const ln of ocrLines) {
    const text = normalizeText(ln.text || '');
    const isDigit = /^\d{1,2}$/.test(text.trim());
    const minConf = inferIcon(text) ? 20 : isDigit ? 12 : 38;
    if (!ln.trusted && ln.confidence < minConf) continue;
    if (!text || (isOcrNoise(text) && !/^[A-Z]$/.test(text.trim()))) continue;
    const x0 = ln.bbox.x0 / ocrUp;
    const y0 = ln.bbox.y0 / ocrUp;
    const x1 = ln.bbox.x1 / ocrUp;
    const y1 = ln.bbox.y1 / ocrUp;
    const dualSvc = text.match(/^(?:[A-Z]\s+)?(Amazon\s+Cognito)\s+0?[DO]?\s*(Amazon\s+API\s+Gateway)$/i);
    if (dualSvc) {
      const mid = (x0 + x1) / 2;
      const bh = Math.max(4, Math.round(y1 - y0));
      rawOcr.push({
        text: 'Amazon Cognito',
        box: [Math.round(x0), Math.round(y0), Math.max(4, Math.round(mid - x0)), bh],
        cx: (x0 + mid) / 2,
        cy: (y0 + y1) / 2,
        conf: ln.confidence / 100,
      });
      rawOcr.push({
        text: 'Amazon API Gateway',
        box: [Math.round(mid), Math.round(y0), Math.max(4, Math.round(x1 - mid)), bh],
        cx: (mid + x1) / 2,
        cy: (y0 + y1) / 2,
        conf: ln.confidence / 100,
      });
      continue;
    }
    rawOcr.push({
      text,
      box: [Math.round(x0), Math.round(y0), Math.max(4, Math.round(x1 - x0)), Math.max(4, Math.round(y1 - y0))],
      cx: (x0 + x1) / 2,
      cy: (y0 + y1) / 2,
      conf: ln.confidence / 100,
    });
  }
  const mergedRawOcr = mergeMultilineOcr(rawOcr).filter((o) => !isOcrNoise(o.text));
  // a title printed in a dark banner across the top is the diagram's title, not a node
  const darkBannerTitle = mergedRawOcr
    .filter((o) => !isWatermarkText(o.text) && isDarkBannerText(rgba, w, h, o.box) && !/^untitled\b/i.test(o.text.trim()))
    .map((o) => o.text.trim())
    .find((t) => t.length >= 3);
  const hasCloudTokensInOcr =
    mergedRawOcr.filter((o) => /^(aws|azure|gcp)-/.test(inferIcon(o.text) || '')).length >= 2;
  const ocrItems = mergedRawOcr.filter((o) => {
    if (isWatermarkText(o.text) || isDarkBannerText(rgba, w, h, o.box)) return false;
    // Drop hallucinated OCR text read from inside a cloud icon's upper 60% glyph area
    // (never drop centered text inside flowchart/Mermaid shapes).
    if (hasCloudTokensInOcr) {
      const isShortArtNoise = /^[A-Z]{2,4}$/.test(o.text.trim()) && !/^(?:AZ|DB|UI|UX|AI|ML|IO|IT|QA|PR|CD|CI|S3|EC2|SQS|SNS|ECS|EKS|RDS|VPC|IAM|KMS|CDN|API)$/i.test(o.text.trim());
      const insideIconGlyph = yoloBoxes.some(
        (b) =>
          b.cls === 'node' &&
          o.cx >= b.box[0] + b.box[2] * 0.08 &&
          o.cx <= b.box[0] + b.box[2] * 0.92 &&
          o.cy >= b.box[1] &&
          o.cy <= b.box[1] + b.box[3] * (isShortArtNoise ? 0.78 : 0.6),
      );
      if (insideIconGlyph && !inferIcon(o.text)) return false;
    }
    return true;
  });

  // 2. Dual Container Ensemble: YOLO containers + Pure-TS Dashed-Rectangle Detector
  const usedOcr = new Set<number>();
  const yoloContainerBoxes = yoloBoxes.filter((b) => b.cls === 'container');
  const highConfContainers = yoloContainerBoxes.filter((b) => b.conf >= 0.85).map((b) => b.box);
  const rawContainers = yoloContainerBoxes.map((b) => b.box);
  for (const rect of [...detectDashedRectangles(rgba, w, h), ...detectPastelContainers(rgba, w, h)]) {
    if (!rawContainers.some((k) => iou(rect, k) > 0.50)) {
      rawContainers.push(rect);
    }
  }
  rawContainers.sort((a, b) => a[2] * a[3] - b[2] * b[3]);
  const containers: RawVisionSpec['containers'] = [];

  for (let i = 0; i < rawContainers.length; i++) {
    const [cx, cy, cw, ch] = rawContainers[i];
    // too small to be a region (a node's own outline, a badge)
    if (ch < 160 || cw < 110 || (cw < 200 && ch < 240)) continue;
    // nearly the whole picture: only keep if it has an explicit container title (e.g. "AWS Cloud") and isn't the 100% canvas border
    const isNearFullCanvas = cw >= w * 0.85 && ch >= h * 0.85;
    if (cw >= w * 0.99 && ch >= h * 0.99) continue;
    const topBand = Math.min(55, Math.max(28, Math.round(0.22 * ch)));
    let bestO = -1;
    let bestDist = Infinity;
    for (let oi = 0; oi < ocrItems.length; oi++) {
      if (usedOcr.has(oi)) continue;
      const o = ocrItems[oi];
      const low = o.text.toLowerCase();
      if (low === 'aws' || low === 'amazon') continue;
      const role = classifyRegionRole(o.text);
      if (role === 'service') continue;
      const [ox, oy] = o.box;
      const minTopY = cw < 280 ? cy - 72 : cy - 18;
      if (o.cx >= cx - 12 && o.cx <= cx + cw + 12 && oy >= minTopY && oy <= cy + topBand) {
        const d = Math.abs(oy - cy) + 0.2 * Math.abs(ox - cx);
        if (d < bestDist) {
          bestDist = d;
          bestO = oi;
        }
      }
    }
    // Also check bottom band of container for bottom-labeled tiers (e.g. APPLICATION, DATABASE)
    if (bestO < 0) {
      for (let oi = 0; oi < ocrItems.length; oi++) {
        if (usedOcr.has(oi)) continue;
        const o = ocrItems[oi];
        if (o.text.toLowerCase() === 'aws') continue;
        if (classifyRegionRole(o.text) !== 'container') continue;
        const [, oy] = o.box;
        if (o.cx >= cx - 12 && o.cx <= cx + cw + 12 && oy >= cy + ch - 72 && oy <= cy + ch + 48) {
          const d = Math.abs(cy + ch - 18 - o.cy);
          if (d < bestDist) {
            bestDist = d;
            bestO = oi;
          }
        }
      }
    }
    // an untitled region is kept only when it encloses at least 2 distinct detected nodes
    const containedNodeCount = yoloBoxes.filter(
      (b) =>
        b.cls === 'node' &&
        b.box[0] + b.box[2] / 2 >= cx &&
        b.box[0] + b.box[2] / 2 <= cx + cw &&
        b.box[1] + b.box[3] / 2 >= cy &&
        b.box[1] + b.box[3] / 2 <= cy + ch,
    ).length;
    const isHighConfCont = highConfContainers.some((hc) => iou(hc, [cx, cy, cw, ch]) >= 0.85);
    if (bestO < 0 && (isNearFullCanvas || containedNodeCount < (isHighConfCont ? 1 : 2))) continue;
    let title = `Group ${i + 1}`;
    if (bestO >= 0) {
      usedOcr.add(bestO);
      title = ocrItems[bestO].text;
    }
    const cid = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || `group_${i + 1}`;
    containers.push({ id: containers.some((c) => c.id === cid) ? `${cid}_${i + 1}` : cid, text: title, box: [cx, cy, cw, ch] });
  }

  // Recover solid-bordered containers (e.g. green VPC border) anchored on unused container-role OCR labels
  for (let oi = 0; oi < ocrItems.length; oi++) {
    if (usedOcr.has(oi)) continue;
    const o = ocrItems[oi];
    if (classifyRegionRole(o.text) !== 'container') continue;
    const [ox, oy, ow, oh] = o.box;
    const isBorderPx = (x: number, y: number): boolean => {
      if (x < 0 || x >= w || y < 0 || y >= h) return false;
      const p = (y * w + x) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      return luma < 200 || Math.max(r, g, b) - Math.min(r, g, b) >= 28;
    };
    let topY = -1;
    for (let dy = 4; dy <= 44; dy++) {
      const yy = oy - dy;
      if (yy < 2) break;
      let run = 0;
      for (let xx = Math.max(0, ox - 30); xx <= Math.min(w - 1, ox + ow + 120); xx += 2) {
        if (isBorderPx(xx, yy)) run += 2;
      }
      if (run >= 90) { topY = yy; break; }
    }
    if (topY < 0) continue;
    let leftX = ox;
    for (let x = ox; x >= 2; x--) {
      if (isBorderPx(x, topY) || isBorderPx(x, topY + 1) || isBorderPx(x, topY - 1)) leftX = x;
      else if (x < ox - 120) break;
    }
    let rightX = ox + ow;
    for (let x = ox + ow; x < w - 2; x++) {
      if (isBorderPx(x, topY) || isBorderPx(x, topY + 1) || isBorderPx(x, topY - 1)) rightX = x;
      else if (x > ox + ow + 40 && !isBorderPx(x + 2, topY)) break;
    }
    const cw = rightX - leftX;
    if (cw < 180) continue;
    let botY = -1;
    for (let y = oy + oh + 60; y < h - 2; y++) {
      let hit = 0;
      for (let x = leftX + 20; x <= rightX - 20; x += 4) {
        if (isBorderPx(x, y)) hit += 4;
      }
      if (hit >= cw * 0.65) { botY = y; break; }
    }
    const ch = botY - topY;
    if (botY < 0 || ch < 140) continue;
    const box: [number, number, number, number] = [leftX, topY, cw, ch];
    if (containers.some((c) => c.box && iou(c.box, box) > 0.55)) continue;
    usedOcr.add(oi);
    const cid = o.text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || `group_${containers.length + 1}`;
    containers.push({ id: containers.some((c) => c.id === cid) ? `${cid}_${containers.length + 1}` : cid, text: o.text, box });
  }

  // Drop untitled Group N boxes that wrap, sit inside, or duplicate a titled container
  // or another untitled Group N box
  for (let i = containers.length - 1; i >= 0; i--) {
    const c = containers[i];
    if (!/^Group \d+$/.test(c.text) || !c.box) continue;
    const [cx, cy, cw, ch] = c.box;
    const cArea = Math.max(1, cw * ch);
    const dupContainer = containers.some((other, j) => {
      if (j === i || !other.box) return false;
      const otherUntitled = /^Group \d+$/.test(other.text);
      const [ox, oy, ow, oh] = other.box;
      const oArea = Math.max(1, ow * oh);
      // Between two untitled groups, drop the larger outer duplicate
      if (otherUntitled && cArea < oArea) return false;
      if (iou(c.box!, other.box) >= 0.40) return true;
      const ocx = ox + ow / 2, ocy = oy + oh / 2;
      const ccx = cx + cw / 2, ccy = cy + ch / 2;
      const wrapsOther = ocx >= cx && ocx <= cx + cw && ocy >= cy && ocy <= cy + ch && oArea / cArea >= 0.55;
      const insideOther = ccx >= ox && ccx <= ox + ow && ccy >= oy && ccy <= oy + oh && cArea / oArea >= 0.55;
      return wrapsOther || (!otherUntitled && insideOther);
    });
    if (dupContainer) containers.splice(i, 1);
  }

  // Align clipped side-by-side tier containers (e.g. a horizontal arrow cutting a dashed tier box in half)
  for (const c of containers) {
    if (!c.box) continue;
    const [, cy, , ch] = c.box;
    const siblings = containers.filter(
      (s) => s.id !== c.id && s.box && Math.abs(s.box[1] - cy) <= 10 && s.box[3] > ch * 1.4,
    );
    if (siblings.length) {
      c.box[3] = Math.max(...siblings.map((s) => s.box![3]));
    }
  }

  // Snap each container's 4 edges to the exact rendered border (±8px) & extract exact border/fill style
  for (const c of containers) {
    if (!c.box) continue;
    c.box = snapContainerBox(rgba, w, h, c.box);
    c.style = extractContainerStyle(rgba, w, h, c.box);
    const [cx, cy, cw, ch] = c.box;
    const bw = Math.min(64, Math.max(24, Math.floor(cw / 4)));
    const bh = Math.min(64, Math.max(24, Math.floor(ch / 4)));
    let dark = 0;
    let total = 0;
    for (let yy = Math.max(0, cy + 2); yy < Math.min(h, cy + bh); yy += 2) {
      for (let xx = Math.max(0, cx + 2); xx < Math.min(w, cx + bw); xx += 2) {
        const p = (yy * w + xx) * 4;
        const luma = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
        if (luma < 135) dark++;
        total++;
      }
    }
    if (total > 0 && dark / total >= 0.14) {
      const badgeIcon = resolveContainerBadgeIcon(c.text);
      if (badgeIcon) c.icon = badgeIcon;
    }
  }

  // Container parent hierarchy
  for (const c of containers) {
    let bestParent: string | undefined;
    let bestArea = Infinity;
    for (const p of containers) {
      if (p.id === c.id || !p.box || !c.box) continue;
      const pa = p.box[2] * p.box[3];
      const ca = c.box[2] * c.box[3];
      const cx = c.box[0] + c.box[2] / 2, cy = c.box[1] + c.box[3] / 2;
      if (pa > ca * 1.1 && cx >= p.box[0] - 8 && cx <= p.box[0] + p.box[2] + 8 && cy >= p.box[1] - 8 && cy <= p.box[1] + p.box[3] + 8) {
        if (pa < bestArea) {
          bestArea = pa;
          bestParent = p.id;
        }
      }
    }
    if (bestParent) c.parent = bestParent;
  }

  // 3. Build service nodes & trace edges
  const yoloNodes = yoloBoxes.filter((b) => b.cls === 'node');
  const arrows = yoloBoxes.filter((b) => b.cls === 'arrowhead');
  const connectorStarts = yoloBoxes.filter((b) => b.cls === 'connector_start');
  const yoloEdgeLabels = yoloBoxes.filter((b) => b.cls === 'edge_label');
  const seqBadges: OcrItem[] = [];
  const edgeLabels: OcrItem[] = [];
  const nodes: Array<{
    id: string;
    text: string;
    icon?: string;
    shape?: VisionNodeShape;
    style?: VisionNodeStyle;
    parent?: string;
    box: [number, number, number, number];
    traceBox?: [number, number, number, number];
  }> = [];
  const idCounts = new Map<string, number>();

  const matchedYoloIdxs = new Set<number>();
  const nodeOcrBoxes: Array<[number, number, number, number]> = [];
  const colorfulNodeCount = yoloNodes.filter((yn) => hasColorfulIconAboveLabel(rgba, w, h, yn.box)).length;
  // an untitled region ("Group N") is no evidence of a cloud diagram
  const titled = containers.filter((c) => !UNTITLED_GROUP.test(c.text));
  const isCloudDiagram =
    titled.some((c) => classifyRegionRole(c.text) === 'container') ||
    ocrItems.filter((o) => /^(aws|azure|gcp)-/.test(inferIcon(o.text) || '')).length >= 2 ||
    (colorfulNodeCount >= 2 && (titled.length > 0 || ocrItems.some((o) => /^(aws|azure|gcp)-/.test(inferIcon(o.text) || ''))));

  const maxYoloW = Math.min(320, Math.max(240, Math.round(w * 0.22)));
  const maxYoloH = Math.min(340, Math.max(260, Math.round(h * 0.36)));
  const isOversizedYoloBox = (box: [number, number, number, number]): boolean =>
    box[2] > maxYoloW || box[3] > maxYoloH;

  if (isCloudDiagram) {
    const iconBoxes = detectColoredServiceIcons(rgba, w, h);
    if (iconBoxes.length >= 3) {
      // Count how many distinct icon centers each YOLO node covers; drop YOLO boxes
      // that span 2+ icons or are oversized/low-conf, and keep clean 1-icon YOLO boxes.
      const coverCounts = yoloNodes.map((yn) => {
        const yb = yn.box;
        let cnt = 0;
        for (const ib of iconBoxes) {
          const icx = ib[0] + ib[2] / 2;
          const icy = ib[1] + ib[3] * 0.4;
          if (icx >= yb[0] && icx <= yb[0] + yb[2] && icy >= yb[1] && icy <= yb[1] + yb[3]) cnt++;
        }
        return cnt;
      });
      const keepYolo = yoloNodes.map((yn, i) =>
        coverCounts[i] === 0 || (coverCounts[i] === 1 && yn.conf >= 0.45 && !isOversizedYoloBox(yn.box)),
      );
      const extraIcons: YoloBox[] = [];
      for (const ib of iconBoxes) {
        const icx = ib[0] + ib[2] / 2;
        const icy = ib[1] + ib[3] * 0.4;
        const covered = yoloNodes.some((yn, i) =>
          keepYolo[i] && icx >= yn.box[0] && icx <= yn.box[0] + yn.box[2] && icy >= yn.box[1] && icy <= yn.box[1] + yn.box[3],
        );
        if (!covered) extraIcons.push({ cls: 'node', conf: 0.92, box: ib, fromColorHeuristic: true });
      }
      for (let i = yoloNodes.length - 1; i >= 0; i--) {
        if (!keepYolo[i]) yoloNodes.splice(i, 1);
      }
      yoloNodes.push(...extraIcons);
    }
  }

  for (let oi = 0; oi < ocrItems.length; oi++) {
    if (usedOcr.has(oi)) continue;
    const o = ocrItems[oi];
    if (o.text.toLowerCase() === 'aws') continue;
    if (
      isEdgeLabelWord(o.text) ||
      yoloEdgeLabels.some((el) => {
        const [ex, ey, ew, eh] = el.box;
        return o.cx >= ex - 6 && o.cx <= ex + ew + 6 && o.cy >= ey - 6 && o.cy <= ey + eh + 6;
      })
    ) {
      edgeLabels.push(o);
      continue;
    }
    const role = classifyRegionRole(o.text);
    if (/^\d{1,2}$/.test(o.text)) {
      const [bx, by, bw, bh] = o.box;
      let satPx = 0, totPx = 0;
      for (let yy = Math.max(0, by - 10); yy <= Math.min(h - 1, by + bh + 10); yy += 2) {
        for (let xx = Math.max(0, bx - 10); xx <= Math.min(w - 1, bx + bw + 10); xx += 2) {
          const p = (yy * w + xx) * 4;
          const maxC = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
          const minC = Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
          const luma = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
          if (maxC - minC >= 35 || luma < 95) satPx++;
          totPx++;
        }
      }
      if (totPx > 0 && satPx / totPx >= 0.20) {
        seqBadges.push(o);
        continue;
      }
    }
    // Match closest YOLO node box (must align horizontally and sit inside, just beneath, or just above the icon)
    const maxAbove = isCloudDiagram ? 76 : 24;
    const maxBelow = isCloudDiagram ? 42 : 24;
    let matchedIdx = -1;
    let bestMatchDist = Infinity;
    for (let idx = 0; idx < yoloNodes.length; idx++) {
      if (matchedYoloIdxs.has(idx)) continue;
      const [yx, yy, yw, yh] = yoloNodes[idx].box;
      if (o.cx < yx - 16 || o.cx > yx + yw + 16 || o.cy < yy - maxAbove || o.cy > yy + yh + maxBelow) continue;
      const d = Math.min(
        Math.hypot(o.cx - (yx + yw / 2), o.cy - (yy + yh * 0.85)),
        Math.hypot(o.cx - (yx + yw / 2), o.cy - (yy + yh * 0.15)) + 6,
      );
      if (d < bestMatchDist) {
        bestMatchDist = d;
        matchedIdx = idx;
      }
    }
    const matchedYolo = matchedIdx >= 0 ? yoloNodes[matchedIdx] : undefined;

    const resolvedIcon = isCloudDiagram ? inferIcon(o.text) : undefined;
    if (isCloudDiagram && !resolvedIcon && o.text.trim().length <= 2) continue;
    let detectedShape = (!isCloudDiagram || (!resolvedIcon && /\?\)?$/.test(o.text.trim())))
      ? detectNodeShapeAndStyle(rgba, w, h, matchedYolo ? matchedYolo.box : o.box)
      : null;
    // a question on a flowchart (or mixed diagram) is a decision even when its outline was not traced
    if (!detectedShape && !resolvedIcon && /\?\)?$/.test(o.text.trim())) {
      const [ox, oy, ow, oh] = o.box;
      detectedShape = {
        shape: 'diamond',
        style: { stroke: '#b88642', strokeWidth: 1.5, fill: '#fefbea', fillOpacity: 1 },
        box: [Math.max(0, ox - 36), Math.max(0, oy - 24), ow + 72, oh + 48],
      };
    }
    if (role !== 'service' && !resolvedIcon && !matchedYolo && !detectedShape) continue;
    const icon = detectedShape ? undefined : resolvedIcon;

    // On a flowchart/Mermaid diagram, text outside any YOLO node without a detected shape outline is an edge label
    const isFlowchartEdgeText = !isCloudDiagram && !detectedShape && !icon && !matchedYolo;
    if (isCloudDiagram && !detectedShape && !icon && !matchedYolo && role === 'service' && o.text.length >= 4 && !isEdgeLabelWord(o.text)) {
      const insideSubCont = containers.some((c) => c.box && c.parent && o.cx >= c.box[0] && o.cx <= c.box[0] + c.box[2] && o.cy >= c.box[1] && o.cy <= c.box[1] + c.box[3]);
      if (insideSubCont) {
        let sat = 0;
        const px1 = Math.max(0, Math.round(o.cx - 24)), py1 = Math.max(0, o.box[1] - 42);
        const px2 = Math.min(w - 1, Math.round(o.cx + 24)), py2 = Math.min(h - 1, o.box[1] - 4);
        for (let yy = py1; yy <= py2; yy += 2) {
          for (let xx = px1; xx <= px2; xx += 2) {
            const p = (yy * w + xx) * 4;
            if (Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]) >= 35) sat++;
          }
        }
        if (sat >= 10) {
          detectedShape = {
            shape: 'roundRect',
            style: { stroke: '#d79b00', strokeWidth: 1.5, fill: '#fff2cc', fillOpacity: 1 },
            box: [Math.max(0, Math.round(o.cx - 32)), Math.max(0, o.box[1] - 36), Math.max(64, o.box[2] + 16), o.box[3] + 40],
          };
        }
      }
    }
    if (!isFlowchartEdgeText && (detectedShape || icon || matchedYolo)) {
      const isOversizedYolo = Boolean(isCloudDiagram && matchedYolo && (isOversizedYoloBox(matchedYolo.box) || matchedYolo.conf < 0.45));
      if (matchedIdx >= 0 && !isOversizedYolo) matchedYoloIdxs.add(matchedIdx);
      nodeOcrBoxes.push(o.box);
      const base = (icon ? icon.replace(/^aws-/, '').replace(/-/g, '_') : o.text.toLowerCase().replace(/[^a-z0-9]+/g, '_')).replace(/^_|_$/g, '').slice(0, 20) || 'node';
      const cnt = (idCounts.get(base) || 0) + 1;
      idCounts.set(base, cnt);
      const nid = cnt === 1 ? base : `${base}_${cnt}`;
      const imgScaleEst = 1600 / Math.max(1, w);
      const minImgW = isCloudDiagram ? Math.round((containers.length <= 2 ? 136 : 72) / Math.max(0.3, Math.min(1.5, imgScaleEst))) : 64;
      const minImgH = isCloudDiagram ? Math.round((containers.length <= 2 ? 152 : 80) / Math.max(0.3, Math.min(1.5, imgScaleEst))) : 64;
      const rawVbox: [number, number, number, number] = matchedYolo
        ? (isOversizedYolo
          ? [
              Math.max(0, Math.round(o.cx - minImgW / 2)),
              Math.max(0, o.box[1] + o.box[3] - minImgH),
              Math.max(minImgW, o.box[2] + 36),
              minImgH,
            ]
          : matchedYolo.box)
        : detectedShape
          ? detectedShape.box
          : [Math.max(0, Math.round(o.cx - minImgW / 2)), Math.max(0, o.box[1] + o.box[3] - minImgH), Math.max(minImgW, o.box[2] + 24), Math.max(minImgH, o.box[3] + 64)];
      const maxTileW = isCloudDiagram ? Math.round((containers.length <= 2 ? 148 : 112) / Math.max(0.3, Math.min(1.5, imgScaleEst))) : 240;
      const maxTileH = isCloudDiagram ? Math.round((containers.length <= 2 ? 164 : 124) / Math.max(0.3, Math.min(1.5, imgScaleEst))) : 240;
      const vbox: [number, number, number, number] = isCloudDiagram && !detectedShape
        ? [
            Math.max(0, Math.round(rawVbox[0] + rawVbox[2] / 2 - Math.min(maxTileW, Math.max(minImgW, rawVbox[2])) / 2)),
            Math.max(0, Math.round(rawVbox[1] + rawVbox[3] / 2 - Math.min(maxTileH, Math.max(minImgH, rawVbox[3])) / 2)),
            Math.min(maxTileW, Math.max(minImgW, rawVbox[2])),
            Math.min(maxTileH, Math.max(minImgH, rawVbox[3])),
          ]
        : rawVbox;
      let fallbackTraceTop = Math.max(0, o.box[1] - 64);
      if (isCloudDiagram && icon === 'aws-s3' && !detectedShape && (!matchedYolo || isOversizedYolo)) {
        const scanTop = Math.max(0, o.box[1] - 108);
        const scanX1 = Math.max(0, Math.round(o.cx - 34));
        const scanX2 = Math.min(w - 1, Math.round(o.cx + 34));
        for (let yy = scanTop; yy < fallbackTraceTop; yy += 2) {
          let rowSat = 0;
          for (let xx = scanX1; xx <= scanX2; xx += 2) {
            const p = (yy * w + xx) * 4;
            if (Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]) >= 35) rowSat++;
          }
          if (rowSat >= 3) {
            fallbackTraceTop = Math.max(0, yy - 4);
            break;
          }
        }
      }
      const traceBox: [number, number, number, number] = matchedYolo && !isOversizedYolo
        ? matchedYolo.box
        : detectedShape
          ? detectedShape.box
          : [Math.max(0, o.box[0] - 12), fallbackTraceTop, Math.max(64, o.box[2] + 24), o.box[1] + o.box[3] - fallbackTraceTop];

      let parent: string | undefined;
      let bestArea = Infinity;
      const vx = vbox[0] + vbox[2] / 2, vy = vbox[1] + vbox[3] / 2;
      const nodeArea = Math.max(1, vbox[2] * vbox[3]);
      for (const c of containers) {
        if (!c.box) continue;
        const [cx, cy, cw, ch] = c.box;
        const ca = cw * ch;
        const centerInside = vx >= cx - 10 && vx <= cx + cw + 10 && vy >= cy - 10 && vy <= cy + ch + 10;
        const ix1 = Math.max(vbox[0], cx);
        const iy1 = Math.max(vbox[1], cy);
        const ix2 = Math.min(vbox[0] + vbox[2], cx + cw);
        const iy2 = Math.min(vbox[1] + vbox[3], cy + ch);
        const overlapFrac = ix2 > ix1 && iy2 > iy1 ? ((ix2 - ix1) * (iy2 - iy1)) / nodeArea : 0;
        if ((centerInside || overlapFrac >= 0.5) && ca < bestArea) {
          bestArea = ca;
          parent = c.id;
        }
      }
      nodes.push({
        id: nid,
        text: o.text,
        ...(icon ? { icon } : {}),
        ...(detectedShape ? { shape: detectedShape.shape, style: detectedShape.style } : {}),
        parent,
        box: vbox,
        traceBox,
      });
    } else {
      edgeLabels.push(o);
    }
  }

  // Detection-first recovery: emit any unmatched YOLO node (not overlapping existing nodes, container titles, or edge labels)
  const usedOcrBoxes = [
    ...Array.from(usedOcr).map((idx) => ocrItems[idx].box),
    ...nodeOcrBoxes,
    ...edgeLabels.map((el) => el.box),
    ...seqBadges.map((sb) => sb.box),
  ];
  for (let yi = 0; yi < yoloNodes.length; yi++) {
    if (matchedYoloIdxs.has(yi)) continue;
    if (yoloNodes[yi].fromColorHeuristic) continue;
    const ybox = yoloNodes[yi].box;
    if (ybox[2] < 18 || ybox[3] < 18) continue;
    const ycx = ybox[0] + ybox[2] / 2, ycy = ybox[1] + ybox[3] / 2;
    if (nodes.some((n) => {
      const ncx = n.box[0] + n.box[2] / 2, ncy = n.box[1] + n.box[3] / 2;
      return Math.hypot(ycx - ncx, ycy - ncy) < 42 || iou(ybox, n.box) > 0.25;
    })) continue;
    if (usedOcrBoxes.some((ub) => {
      const ucx = ub[0] + ub[2] / 2, ucy = ub[1] + ub[3] / 2;
      return ucx >= ybox[0] - 12 && ucx <= ybox[0] + ybox[2] + 12 && ucy >= ybox[1] - 12 && ucy <= ybox[1] + ybox[3] + 12;
    })) continue;

    const detectedShape = !isCloudDiagram ? detectNodeShapeAndStyle(rgba, w, h, ybox) : null;
    const cnt = (idCounts.get('service') || 0) + 1;
    idCounts.set('service', cnt);
    let parent: string | undefined;
    let bestArea = Infinity;
    const vx = ybox[0] + ybox[2] / 2, vy = ybox[1] + ybox[3] / 2;
    for (const c of containers) {
      if (!c.box) continue;
      const ca = c.box[2] * c.box[3];
      if (vx >= c.box[0] - 10 && vx <= c.box[0] + c.box[2] + 10 && vy >= c.box[1] - 10 && vy <= c.box[1] + c.box[3] + 10 && ca < bestArea) {
        bestArea = ca;
        parent = c.id;
      }
    }
    const clampedBox: [number, number, number, number] =
      !detectedShape && isCloudDiagram && (ybox[2] > 160 || ybox[3] > 160)
        ? [
            Math.max(0, Math.round(ybox[0] + ybox[2] / 2 - 56)),
            Math.max(0, Math.round(ybox[1] + ybox[3] / 2 - 60)),
            112,
            120,
          ]
        : ybox;
    nodes.push({
      id: `service_${cnt}`,
      text: `Service ${cnt}`,
      ...(detectedShape ? { shape: detectedShape.shape, style: detectedShape.style } : {}),
      parent,
      box: detectedShape ? detectedShape.box : clampedBox,
    });
  }

  // Targeted 4x crop OCR for untitled containers and unlabeled/garbled nodes
  const isGarbageCropLine = (s: string): boolean => {
    if (s.length < 2 || isWatermarkText(s) || isOcrNoise(s)) return true;
    if (/^[\d\W]+$/.test(s)) return true;
    // Repeating single/double-letter OCR hallucinations from icons/borders ("EE", "EE EEE", "A aa a a oo")
    if (/^([A-Za-z])\1+$/i.test(s) && s.length <= 4) return true;
    if (/([A-Za-z])\1\1/.test(s)) return true;
    if (/^([A-Za-z])\1*(\s+\1+)+$/i.test(s)) return true;
    const words = s.split(/\s+/);
    if (words.length >= 3 && words.filter((w0) => w0.length <= 2).length >= words.length - 1 && s.length < 18) return true;
    if (words.length >= 4 && words.filter((w0) => w0.length <= 3).length >= Math.ceil(words.length * 0.6)) return true;
    if (/^[-~]?\s*[A-Z]{2,4}\s+[a-z]{2,4}$/.test(s)) return true;
    if (/^[a-z]{10,}$/.test(s) && !inferIcon(s) && !/^(?:monitoring|management|availability|connection|application|legalities|architecture)$/i.test(s)) return true;
    if (words.some((w0) => /^[a-z][A-Z][a-z]+[A-Z]$/.test(w0))) return true;
    return false;
  };
  const readCropText = async (crop: [number, number, number, number], mode: 'container' | 'node'): Promise<string | null> => {
    const [cx0, cy0, cw0, ch0] = crop;
    if (cw0 < 12 || ch0 < 8) return null;
    try {
      const lines = await platform.ocrLines(img, 4, [cx0, cy0, cw0, ch0]);
      const cleaned = lines
        .filter((l) => l.trusted || l.confidence >= 30)
        .map((l) => ({
          text: normalizeVisionText(l.text.replace(/\s+/g, ' ').trim()),
          y: l.bbox.y0,
          conf: l.confidence,
        }))
        .filter((l) => {
          if (isGarbageCropLine(l.text)) return false;
          const low = l.text.toLowerCase();
          if (low === 'aws' || low === 'amazon') return false;
          return true;
        })
        .sort((a, b) => a.y - b.y);
      if (!cleaned.length) return null;
      if (mode === 'container') {
        const contRole = cleaned.filter((l) => classifyRegionRole(l.text) === 'container');
        const nonService = contRole.length ? contRole : cleaned.filter((l) => !inferIcon(l.text));
        if (!nonService.length) return null;
        const pick = nonService;
        const raw = pick.length >= 2 && Math.abs(pick[1].y - pick[0].y) <= 96
          ? `${pick[0].text} ${pick[1].text}`.trim()
          : pick[0].text;
        const out = raw.replace(/^\[[^\]]{1,4}\]\s*/, '').trim();
        if (/^[a-z]{1,6}$/.test(out) || inferIcon(out)) return null;
        if (out.length <= 4 && classifyRegionRole(out) !== 'container') return null;
        return isGarbageCropLine(out) ? null : out;
      }
      // Drop leading short/lowercase icon-art noise when a clean label line follows
      const trimmed = cleaned.length >= 2 && cleaned[0].text.length <= 4 && !/^(?:S3|EC2|DB|AZ|UI|AI|ML)$/i.test(cleaned[0].text) && !/[A-Z]{2,}/.test(cleaned[0].text)
        ? cleaned.slice(1)
        : cleaned;
      const out = trimmed.slice(0, 2).map((l) => l.text).join(' ').trim();
      return isGarbageCropLine(out) ? null : out;
    } catch {
      return null;
    }
  };

  const preferredVendor = detectDominantVendor(ocrItems.map((o) => o.text));
  for (const c of containers) {
    if (!UNTITLED_GROUP.test(c.text) || !c.box) continue;
    const [cx, cy, cw, ch] = c.box;
    const sx = Math.max(0, cx - 24);
    const stripW = Math.min(w - sx, Math.min(cw + 48, 580));
    const topH = cw < 280 ? Math.min(96, Math.round(ch * 0.35)) : Math.min(64, ch + 14);
    const candidateStrips: Array<[number, number, number, number]> = [
      [sx, Math.max(0, cy - 14), stripW, topH],
    ];
    if (cw < 280 && cy > 20) {
      const rx = Math.min(w - 20, cx + 24);
      candidateStrips.push([rx, Math.max(0, cy - 72), Math.min(w - rx, cw + 48), 76]);
      candidateStrips.push([Math.max(0, cx), Math.max(0, cy - 72), Math.min(w - Math.max(0, cx), cw + 60), 76]);
    }
    if (cw > 60 && ch > 40) {
      candidateStrips.push([cx + 2, cy + 1, Math.min(cw - 4, 520), Math.min(cw < 280 ? 88 : 44, ch - 4)]);
      if (cw > 100) {
        candidateStrips.push([Math.min(w - 20, cx + 42), cy + 1, Math.max(20, Math.min(cw - 46, 500)), Math.min(cw < 280 ? 88 : 44, ch - 4)]);
      }
    }
    if (ch > 50) {
      const cxMid = cx + Math.round(cw * 0.20);
      const cwMid = Math.max(20, Math.min(w - cxMid, Math.round(cw * 0.60)));
      const botMidY = Math.max(0, cy + ch - 48);
      candidateStrips.push([cxMid, botMidY, cwMid, Math.min(128, h - botMidY)]);
      const botY = Math.max(0, cy + ch - 72);
      candidateStrips.push([Math.max(0, cx + 6), botY, Math.min(w - Math.max(0, cx + 6), Math.max(20, cw - 12)), Math.min(84, h - botY)]);
    }
    let fallbackText: string | null = null;
    for (const strip of candidateStrips) {
      const cand = await readCropText(strip, 'container');
      if (!cand) continue;
      if (classifyRegionRole(cand) === 'container') {
        fallbackText = cand;
        break;
      }
      if (!fallbackText) fallbackText = cand;
    }
    if (fallbackText) c.text = fallbackText;
  }

  // Drop duplicate overlapping containers (keep the first/smaller or titled one)
  for (let i = containers.length - 1; i >= 0; i--) {
    const c = containers[i];
    if (!c.box) continue;
    const isDupCont = containers.some((other, j) => {
      if (j >= i || !other.box) return false;
      return iou(c.box!, other.box!) > 0.55;
    });
    if (isDupCont) containers.splice(i, 1);
  }

  // Drop any remaining untitled Group N that wraps another container (hallucinated outer box)
  for (let i = containers.length - 1; i >= 0; i--) {
    const c = containers[i];
    if (!UNTITLED_GROUP.test(c.text) || !c.box) continue;
    const [cx, cy, cw, ch] = c.box;
    const wrapsChildContainer = containers.some((other, j) => {
      if (j === i || !other.box) return false;
      const ix1 = Math.max(cx, other.box[0]);
      const iy1 = Math.max(cy, other.box[1]);
      const ix2 = Math.min(cx + cw, other.box[0] + other.box[2]);
      const iy2 = Math.min(cy + ch, other.box[1] + other.box[3]);
      if (ix2 <= ix1 || iy2 <= iy1) return false;
      const inter = (ix2 - ix1) * (iy2 - iy1);
      const otherArea = Math.max(1, other.box[2] * other.box[3]);
      return inter / otherArea >= 0.75;
    });
    if (wrapsChildContainer) containers.splice(i, 1);
  }

  // Re-resolve container and node parent pointers against surviving containers
  // so spliced duplicate/untitled outer containers never leave dangling IDs.
  const survivingContIds = new Set(containers.map((c) => c.id));
  for (const c of containers) {
    if (c.parent && !survivingContIds.has(c.parent)) c.parent = undefined;
    let bestParent: string | undefined;
    let bestArea = Infinity;
    for (const p of containers) {
      if (p.id === c.id || !p.box || !c.box) continue;
      const pa = p.box[2] * p.box[3];
      const ca = c.box[2] * c.box[3];
      const cx = c.box[0] + c.box[2] / 2, cy = c.box[1] + c.box[3] / 2;
      if (pa > ca * 1.1 && cx >= p.box[0] - 8 && cx <= p.box[0] + p.box[2] + 8 && cy >= p.box[1] - 8 && cy <= p.box[1] + p.box[3] + 8) {
        if (pa < bestArea) {
          bestArea = pa;
          bestParent = p.id;
        }
      }
    }
    if (bestParent) c.parent = bestParent;
  }
  for (const n of nodes) {
    if (n.parent && !survivingContIds.has(n.parent)) {
      n.parent = undefined;
      let bestParent: string | undefined;
      let bestArea = Infinity;
      const cx = n.box[0] + n.box[2] / 2, cy = n.box[1] + n.box[3] / 2;
      for (const p of containers) {
        if (!p.box) continue;
        const pa = p.box[2] * p.box[3];
        if (cx >= p.box[0] - 4 && cx <= p.box[0] + p.box[2] + 4 && cy >= p.box[1] - 4 && cy <= p.box[1] + p.box[3] + 4) {
          if (pa < bestArea) {
            bestArea = pa;
            bestParent = p.id;
          }
        }
      }
      if (bestParent) n.parent = bestParent;
    }
  }

  let fallbackServiceSeq = nodes.filter((n) => /^Service \d+$/.test(n.text)).length;
  for (const n of nodes) {
    const isUnlabeled = /^Service \d+$/.test(n.text);
    const isGarbage = isGarbageCropLine(n.text);
    const isGarbledShort = n.text.length <= 6 && !inferIcon(n.text) && /[^a-zA-Z0-9 ]/.test(n.text);
    if (!isUnlabeled && !isGarbage && !isGarbledShort) continue;
    const [bx, by, bw, bh] = n.box;
    // Locate the bottom of any saturated icon artwork in the upper 68% of the box
    let iconBottom = by + Math.round(bh * 0.56);
    const scanMaxY = Math.min(h - 1, by + Math.round(bh * 0.68));
    for (let yy = scanMaxY; yy >= by + 4; yy--) {
      let satCnt = 0;
      for (let xx = Math.max(0, bx + 4); xx <= Math.min(w - 1, bx + bw - 4); xx += 2) {
        const p = (yy * w + xx) * 4;
        if (Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]) >= 40) satCnt++;
      }
      if (satCnt >= 6) {
        iconBottom = yy;
        break;
      }
    }
    // 1) Strictly below-icon caption strip (avoids reading text printed inside the icon square)
    const sx = Math.max(0, bx - 40);
    const sy = Math.min(h - 1, iconBottom + 2);
    let recovered = await readCropText(
      [sx, sy, Math.min(w - sx, bw + 80), Math.min(h - sy, Math.max(54, Math.round(bh * 0.65)))],
      'node',
    );
    // 2) Lower half of node box
    if (!recovered) {
      const x0 = Math.max(0, bx - 36);
      const y0 = Math.max(0, by + Math.round(bh * 0.48));
      const cw0 = Math.min(w - x0, bw + 72);
      const ch0 = Math.min(h - y0, Math.round(bh * 0.52) + 14);
      recovered = await readCropText([x0, y0, cw0, ch0], 'node');
    }
    // 3) Interior of node box
    if (!recovered && bw > 16 && bh > 16) {
      const ix = Math.max(0, bx + 4);
      const iy = Math.max(0, by + 4);
      recovered = await readCropText([ix, iy, Math.min(w - ix, bw - 8), Math.min(h - iy, bh - 8)], 'node');
    }
    if (recovered && !inferIcon(recovered) && !/^(reader|writer)$/i.test(recovered.trim()) && (recovered.length <= 5 || /[^a-zA-Z0-9 &()-]/.test(recovered))) {
      recovered = null;
    }
    if (recovered) {
      n.text = recovered;
      if (!n.icon) n.icon = inferIcon(recovered) ?? undefined;
    } else if (isGarbage || isGarbledShort) {
      fallbackServiceSeq++;
      n.text = `Service ${fallbackServiceSeq}`;
    }
  }

  // Visual icon classification, for cloud/architecture diagrams only
  if (isCloudDiagram) {
    for (const n of nodes) {
      if (!n.icon && !n.shape) {
        const isYoloIconOnly = /^Service \d+$/.test(n.text);
        const isDomainMicroTile = /\b(training|legalities|hotel|transport|fatigue|risk\s*management)\b/i.test(n.text);
        if (isDomainMicroTile) continue;
        if (preferredVendor !== null || isYoloIconOnly || hasColorfulIconAboveLabel(rgba, w, h, n.box)) {
          const guessed = await classifyIconCrop(platform, img, n.box, preferredVendor, isYoloIconOnly);
          // Avoid misclassifying monochrome on-premises perimeter nodes as cloud database icons
          if (guessed && !(n.box[0] < Math.round(w * 0.18) && guessed === 'aws-aurora')) {
            n.icon = guessed;
          }
          if (n.icon && isYoloIconOnly) {
            n.text = n.icon
              .replace(/^(aws|azure|gcp)-/i, (_, v) => {
                const low = v.toLowerCase();
                return low === 'azure' ? 'Azure ' : `${low.toUpperCase()} `;
              })
              .replace(/-/g, ' ')
              .replace(/\b\w/g, (c) => c.toUpperCase());
          }
        }
      }
    }
  }

  // Prune unresolved YOLO-only "Service N" phantom boxes across all diagram types
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (/^Service \d+$/.test(nodes[i].text) && !nodes[i].icon && !nodes[i].shape) {
      nodes.splice(i, 1);
    }
  }

  // Deduplicate near-identical nodes from overlapping D-FINE queries (never drop distinct OCR-named siblings)
  for (let i = nodes.length - 1; i >= 0; i--) {
    const a = nodes[i];
    const acx = a.box[0] + a.box[2] / 2, acy = a.box[1] + a.box[3] / 2;
    const aNorm = a.text.toLowerCase().replace(/[^a-z0-9]/g, '');
    const aIsPlaceholder = /^service\d+$/.test(aNorm);
    const isDup = nodes.some((b, j) => {
      if (j >= i) return false;
      const bcx = b.box[0] + b.box[2] / 2, bcy = b.box[1] + b.box[3] / 2;
      const dist = Math.hypot(acx - bcx, acy - bcy);
      if (dist > 110) return false;
      const bNorm = b.text.toLowerCase().replace(/[^a-z0-9]/g, '');
      const bIsPlaceholder = /^service\d+$/.test(bNorm);
      if (aIsPlaceholder && !a.icon && !bIsPlaceholder && (dist <= 45 || iou(a.box, b.box) > 0.25)) return true;
      if (a.icon && b.icon && a.icon === b.icon && (aNorm.includes(bNorm) || bNorm.includes(aNorm))) return true;
      if (!aIsPlaceholder && !bIsPlaceholder && !aNorm.includes(bNorm) && !bNorm.includes(aNorm)) return false;
      if (aNorm.length >= 4 && bNorm.length >= 4 && (aNorm.includes(bNorm) || bNorm.includes(aNorm))) return true;
      return dist < 28 || iou(a.box, b.box) > 0.30;
    });
    if (isDup) nodes.splice(i, 1);
  }

  for (const n of nodes) {
    if (!n.icon && /^(?:Reader|Writer)$/i.test(n.text.trim())) {
      n.icon = 'aws-aurora';
    }
  }
  const appCont = containers.find((c) => /\bapplication\b/i.test(c.text));
  for (const c of containers) {
    if (!c.box) continue;
    const trimmed = c.text.trim();
    const isShortCapNoise = /^[A-Z]{1,2}(?:\s+[A-Z]{1,2}){0,2}$/.test(trimmed) && !/^(?:AZ|DB|UI|UX|AI|ML|IO|IT|QA|PR|CD|CI)$/i.test(trimmed);
    if (!/^Group \d+$/i.test(trimmed) && !isShortCapNoise) continue;
    const isAutoSplit =
      nodes.some((n) => n.parent === c.id && /^auto$/i.test(n.text.trim())) &&
      nodes.some((n) => n.parent === c.id && /scaling\s*group/i.test(n.text));
    const hasAutoScaling = isAutoSplit || nodes.some((n) => n.parent === c.id && /auto\s*scaling/i.test(n.text));
    if (hasAutoScaling && c.box[2] < w * 0.5) {
      c.text = 'Auto Scaling Group';
      const isAsgFrag = (t: string) => /auto\s*scaling/i.test(t) || /^auto$/i.test(t.trim()) || /^scaling\s*group/i.test(t.trim());
      const hasOtherChild = nodes.some((n) => n.parent === c.id && !isAsgFrag(n.text));
      if (hasOtherChild) {
        for (let ni = nodes.length - 1; ni >= 0; ni--) {
          if (nodes[ni].parent === c.id && isAsgFrag(nodes[ni].text)) {
            nodes.splice(ni, 1);
          }
        }
      }
      continue;
    }
    if (!/^Group \d+$/i.test(trimmed)) continue;
    const hasAurora = nodes.some((n) => n.parent === c.id && n.icon === 'aws-aurora');
    const belowApp = appCont?.box ? c.box[1] >= appCont.box[1] + appCont.box[3] - 40 : false;
    if (hasAurora || belowApp) {
      c.text = 'DATABASE';
    }
  }

  const edges = traceConnectorsBrowser(rgba, w, h, nodes, containers as Array<{ id: string; box: [number, number, number, number] }>, arrows, connectorStarts, seqBadges, edgeLabels);

  // 4. Scale onto canonical 1600px Plota canvas (148x164 cloudTiles, proportional flowchart shapes)
  const targetW = 1600;
  const scale = targetW / Math.max(1, w);
  const targetH = Math.max(600, Math.round(h * scale));

  const inferred = inferDiagramTypeAndLegend(containers, nodes);
  // the title: a dark banner, else free text across the top that is not a node or a region header
  // a title sits above every shape and is not anyone's label (a connector's "HTTPS", a node's "Start")
  const shapesTop = Math.min(...nodes.map((n) => n.box[1]), ...containers.map((c) => c.box?.[1] ?? Infinity));
  const usedTexts = new Set([...nodes.map((n) => n.text), ...edgeLabels.map((e) => e.text), ...seqBadges.map((b) => b.text)].map((t) => t.trim()));
  const topTitleCandidate = ocrItems.find((o) => {
    if (o.cy > h * 0.14) return false;
    if (o.box[1] + o.box[3] > shapesTop) return false;
    if (usedTexts.has(o.text.trim())) return false;
    const t = o.text.trim();
    if (t.length < 4 || isWatermarkText(t) || isEdgeLabelWord(t)) return false;
    if (classifyRegionRole(t) === 'container' || inferIcon(t)) return false;
    const insideNode = nodes.some((n) => o.cx >= n.box[0] - 8 && o.cx <= n.box[0] + n.box[2] + 8 && o.cy >= n.box[1] - 8 && o.cy <= n.box[1] + n.box[3] + 8);
    if (insideNode) return false;
    const insideContHeader = containers.some((c) => c.box && o.cx >= c.box[0] - 8 && o.cx <= c.box[0] + c.box[2] + 8 && o.cy >= c.box[1] - 8 && o.cy <= c.box[1] + 52);
    return !insideContHeader;
  })?.text.trim();
  const defaultTitleMap: Record<string, string> = {
    flowchart: 'Flowchart Diagram',
    'iot-edge': 'IoT Edge Architecture',
    'aws-architecture': 'AWS Cloud Architecture',
    'azure-architecture': 'Azure Cloud Architecture',
    'gcp-architecture': 'GCP Cloud Architecture',
  };
  const fileTitleCandidate = (() => {
    const raw = opts.fileName;
    if (!raw) return undefined;
    const stem = raw.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (stem.length < 3 || /^\d+$/.test(stem)) return undefined;
    if (/^(?:image|img|photo|picture|screenshot|screen\s*shot|capture|snip|clipboard|paste|pasted|download|untitled|diagram|uploaded[\s_]*media)\b/i.test(stem)) return undefined;
    return /^[a-z]/.test(stem) ? stem[0].toUpperCase() + stem.slice(1) : stem;
  })();
  const resolvedTitle = darkBannerTitle || topTitleCandidate || fileTitleCandidate || defaultTitleMap[inferred.diagramType] || containers[0]?.text || 'Architecture Diagram';
  const spec: RawVisionSpec = {
    title: resolvedTitle,
    width: targetW,
    height: targetH,
    diagramType: inferred.diagramType,
    legend: inferred.legend,
    containers: containers.map((c) => ({
      ...c,
      box: c.box ? [Math.round(c.box[0] * scale), Math.round(c.box[1] * scale), Math.round(c.box[2] * scale), Math.round(c.box[3] * scale)] : undefined,
    })),
    nodes: nodes.map((n) => ({
      ...n,
      box: [
        Math.round(n.box[0] * scale),
        Math.round(n.box[1] * scale),
        Math.max(n.shape ? 36 : 48, Math.round(n.box[2] * scale)),
        Math.max(n.shape ? 28 : 56, Math.round(n.box[3] * scale)),
      ],
    })),
    edges,
  };

  // Ensure all scaled boxes start cleanly below Plota's top title banner (y >= 88)
  const allScaledBoxes: Array<[number, number, number, number]> = [
    ...spec.containers.map((c) => c.box),
    ...spec.nodes.map((n) => n.box),
  ].filter((b): b is [number, number, number, number] => Boolean(b));
  if (allScaledBoxes.length) {
    const minSpecY = Math.min(...allScaledBoxes.map((b) => b[1]));
    if (minSpecY < 88) {
      const dy = 88 - minSpecY;
      for (const b of allScaledBoxes) b[1] += dy;
      spec.height = Math.max(spec.height ?? targetH, Math.max(...allScaledBoxes.map((b) => b[1] + b[3])) + 40);
    }
  }

  progress({ phase: 'build', label: 'Building the diagram' });
  const diagram = specToImportedDiagram(spec);
  return importedToDoc(diagram);
}
