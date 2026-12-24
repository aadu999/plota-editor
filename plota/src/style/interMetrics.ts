/**
 * Inter / Inter Display advance widths.
 *
 * Every renderer in this project has to decide where a line breaks *without* a
 * DOM: the SVG exporter has no layout engine, and the canvas must agree with it
 * to the pixel. That was previously done with a single average advance
 * (0.552 em regular, 0.585 em bold) taken from the original Python generator.
 * Averages are badly wrong per string — Inter's lowercase runs about 0.44 em
 * and a space only 0.25 em, so ordinary sentence-case body text measured ~25 %
 * too wide and wrapped a line early, while a run of capitals measured too
 * narrow and overflowed.
 *
 * These tables are the real advances, read straight out of the font
 * (`scratch/figdiff/` measured them with a canvas at 200 px and divided). ASCII
 * 32..126 is covered exactly; the handful of punctuation marks the A9 document
 * actually uses are in `EXTRA_*`; anything else falls back to the mean.
 *
 * Four weights, one per face the app ships and embeds (`style/interFont.ts`:
 * Inter Display 400, 500, 600, 700, kerning and contextual alternates left
 * out of the subset), so a measured width is the drawn width — canvas, SVG and
 * PNG alike. Before the faces were bundled every renderer fell back to a
 * system face and 500/600 were measured as 400/700 (QUALITY-6).
 */

/** Advance in em for ASCII 32..126, Inter Display 400. */
const ADV_REGULAR: number[] = [
  0.25, 0.2197, 0.4033, 0.5996, 0.6143, 0.8438, 0.6084, 0.2539, 0.2988, 0.2988, 0.4688, 0.6279,
  0.2197, 0.4287, 0.2197, 0.3252, 0.6133, 0.3623, 0.561, 0.5986, 0.6177, 0.5767, 0.584, 0.5156,
  0.582, 0.584, 0.2197, 0.2227, 0.6279, 0.6279, 0.6279, 0.5239, 0.9736, 0.6533, 0.6382, 0.7222,
  0.6895, 0.5796, 0.5542, 0.7305, 0.708, 0.2324, 0.5347, 0.6343, 0.5352, 0.8574, 0.71, 0.749,
  0.6118, 0.749, 0.6323, 0.6143, 0.6104, 0.7031, 0.6533, 0.9492, 0.6455, 0.6426, 0.6133,
  0.2988, 0.3252, 0.2988, 0.4375, 0.4541, 0.2412, 0.5176, 0.5654, 0.5229, 0.5654, 0.5361,
  0.3062, 0.5654, 0.5469, 0.2061, 0.2061, 0.5073, 0.2061, 0.8389, 0.5469, 0.5488, 0.5654,
  0.5654, 0.3223, 0.4746, 0.311, 0.5469, 0.5117, 0.752, 0.5068, 0.5117, 0.4785, 0.3848, 0.2959,
  0.3848, 0.6279,
];

/** Advance in em for ASCII 32..126, Inter Display 700. */
const ADV_BOLD: number[] = [
  0.2144, 0.2466, 0.4722, 0.625, 0.6523, 0.9375, 0.647, 0.2715, 0.3315, 0.3315, 0.5356, 0.6548,
  0.2446, 0.4448, 0.2446, 0.3638, 0.6504, 0.3896, 0.5986, 0.6196, 0.6567, 0.5986, 0.6172,
  0.5498, 0.6143, 0.6172, 0.2446, 0.2466, 0.6548, 0.6548, 0.6548, 0.5674, 1.0068, 0.7134,
  0.6445, 0.7261, 0.7012, 0.6079, 0.5815, 0.7358, 0.7183, 0.2588, 0.562, 0.6855, 0.5566, 0.894,
  0.7251, 0.7476, 0.6313, 0.7476, 0.6504, 0.6523, 0.6353, 0.7041, 0.7056, 0.9966, 0.6973,
  0.6899, 0.6343, 0.3315, 0.3638, 0.3315, 0.4629, 0.4751, 0.2949, 0.5527, 0.5977, 0.5552,
  0.5977, 0.5615, 0.3706, 0.5977, 0.5854, 0.2456, 0.2461, 0.5503, 0.2456, 0.8838, 0.5854,
  0.5806, 0.5977, 0.5977, 0.373, 0.52, 0.3687, 0.5854, 0.5537, 0.8184, 0.5371, 0.5537, 0.5229,
  0.4395, 0.3467, 0.4395, 0.6548,
];

const EXTRA_REGULAR: Record<string, number> = { '—': 1, '–': 0.5, '·': 0.2197, '▼': 0.9775, '▲': 0.9775, '↔': 1.3096, '→': 0.9229, '⚠': 1.0098, '’': 0.1904, '“': 0.3389, '”': 0.3398, '×': 0.6279, '≤': 0.6279, '≥': 0.6279, ' ': 0.25 };
const EXTRA_BOLD: Record<string, number> = { '—': 1, '–': 0.5, '·': 0.2446, '▼': 1.0225, '▲': 1.022, '↔': 1.3179, '→': 0.9312, '⚠': 1.0098, '’': 0.2266, '“': 0.4331, '”': 0.4258, '×': 0.6548, '≤': 0.6548, '≥': 0.6548, ' ': 0.2144 };

/** Advance in em for ASCII 32..126, Inter Display 500. */
const ADV_MEDIUM: number[] = [
  0.2383, 0.2285, 0.4263, 0.6079, 0.627, 0.875, 0.6211, 0.2598, 0.3096, 0.3096, 0.4912, 0.6367,
  0.228, 0.4341, 0.228, 0.3379, 0.6255, 0.3716, 0.5737, 0.6055, 0.6309, 0.5845, 0.5952, 0.5269,
  0.5928, 0.5952, 0.228, 0.2305, 0.6367, 0.6367, 0.6367, 0.5386, 0.9849, 0.6733, 0.6401, 0.7236,
  0.6934, 0.5889, 0.5635, 0.7324, 0.7114, 0.2412, 0.5439, 0.6514, 0.5425, 0.8696, 0.7148,
  0.7485, 0.6182, 0.7485, 0.6382, 0.627, 0.6187, 0.7036, 0.6709, 0.9648, 0.6626, 0.6582, 0.6201,
  0.3096, 0.3379, 0.3096, 0.4458, 0.4609, 0.2593, 0.5293, 0.5762, 0.5337, 0.5762, 0.5444,
  0.3276, 0.5762, 0.5596, 0.2192, 0.2192, 0.5215, 0.2192, 0.854, 0.5596, 0.5596, 0.5762, 0.5762,
  0.3394, 0.4897, 0.3301, 0.5596, 0.5259, 0.7739, 0.5171, 0.5259, 0.4932, 0.4028, 0.313, 0.4028,
  0.6367,
];

const EXTRA_MEDIUM: Record<string, number> = { '—': 1, '–': 0.5, '·': 0.228, '▼': 0.9927, '▲': 0.9922, '↔': 1.3125, '→': 0.9258, '⚠': 1.0098, '’': 0.2026, '“': 0.3701, '”': 0.3682, '×': 0.6367, '≤': 0.6367, '≥': 0.6367, ' ': 0.2383 };

/** Advance in em for ASCII 32..126, Inter Display 600. */
const ADV_SEMIBOLD: number[] = [
  0.2261, 0.2378, 0.4492, 0.6167, 0.6396, 0.9062, 0.6343, 0.2656, 0.3208, 0.3208, 0.5132, 0.646,
  0.2363, 0.4395, 0.2363, 0.3511, 0.6377, 0.3804, 0.5859, 0.6128, 0.644, 0.5923, 0.606, 0.5386,
  0.6035, 0.606, 0.2363, 0.2388, 0.646, 0.646, 0.646, 0.5527, 0.9956, 0.6934, 0.6426, 0.7246,
  0.6973, 0.5986, 0.5723, 0.7339, 0.7148, 0.25, 0.5527, 0.6685, 0.5498, 0.8818, 0.7202, 0.748,
  0.625, 0.748, 0.644, 0.6396, 0.627, 0.7036, 0.688, 0.981, 0.6802, 0.6743, 0.6274, 0.3208,
  0.3511, 0.3208, 0.4546, 0.4683, 0.2769, 0.541, 0.5869, 0.5444, 0.5869, 0.5532, 0.3491, 0.5869,
  0.5728, 0.2324, 0.2329, 0.5361, 0.2324, 0.8687, 0.5728, 0.5698, 0.5869, 0.5869, 0.356, 0.5049,
  0.3496, 0.5728, 0.54, 0.7964, 0.5269, 0.54, 0.5078, 0.4214, 0.3296, 0.4214, 0.646,
];

const EXTRA_SEMIBOLD: Record<string, number> = { '—': 1, '–': 0.5, '·': 0.2363, '▼': 1.0073, '▲': 1.0068, '↔': 1.3154, '→': 0.9287, '⚠': 1.0098, '’': 0.2144, '“': 0.4019, '”': 0.397, '×': 0.646, '≤': 0.646, '≥': 0.646, ' ': 0.2261 };

/** Mean advance, used for characters outside the tables. */
export const MEAN_REGULAR = 0.52;
export const MEAN_BOLD = 0.56;

/**
 * A weight as callers give it: a CSS weight (`400`, `500`, `650` …) or the
 * older bold flag (`true` = 700, `false` = 400).
 */
export type Weight = boolean | number;

/**
 * The bundled face a weight is drawn in (`style/interFont.ts` ships 400, 500,
 * 600 and 700). CSS font matching picks the nearest face at or above a weight
 * in this range (450 → 500, 650 → 700) and 700 for anything heavier, so the
 * measure follows the same rule.
 */
export function faceWeight(w: Weight | undefined): 400 | 500 | 600 | 700 {
  if (w === true) return 700;
  if (w === false || w === undefined || !Number.isFinite(w)) return 400;
  return w <= 400 ? 400 : w <= 500 ? 500 : w <= 600 ? 600 : 700;
}

const ADV: Record<400 | 500 | 600 | 700, number[]> = { 400: ADV_REGULAR, 500: ADV_MEDIUM, 600: ADV_SEMIBOLD, 700: ADV_BOLD };
const EXTRA: Record<400 | 500 | 600 | 700, Record<string, number>> = { 400: EXTRA_REGULAR, 500: EXTRA_MEDIUM, 600: EXTRA_SEMIBOLD, 700: EXTRA_BOLD };
const MEAN: Record<400 | 500 | 600 | 700, number> = { 400: MEAN_REGULAR, 500: 0.533, 600: 0.547, 700: MEAN_BOLD };

/** Advance of one character, in em, in the face `weight` is drawn in. */
export function charAdvance(ch: string, weight: Weight): number {
  const f = faceWeight(weight);
  const c = ch.codePointAt(0) ?? 32;
  if (c >= 32 && c <= 126) return ADV[f][c - 32];
  const extra = EXTRA[f][ch];
  if (extra !== undefined) return extra;
  // CJK and other full-width scripts are square; everything else gets the mean
  if (c >= 0x1100 && c <= 0x9fff) return 1;
  return MEAN[f];
}

/**
 * Advance of a string in em, letter-spacing excluded.
 * Surrogate pairs count once, so an emoji is one advance, not two.
 */
export function stringAdvance(s: string, weight: Weight): number {
  let w = 0;
  for (const ch of s) w += charAdvance(ch, weight);
  return w;
}

/** Number of characters in `s`, counting a surrogate pair once. */
export function glyphCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** Width in px of `s` at `fontPx` in `weight` with `letterSpacing` px of tracking. */
export function textWidth(s: string, fontPx: number, weight: Weight, letterSpacing = 0): number {
  return stringAdvance(s, weight) * fontPx + glyphCount(s) * letterSpacing;
}
