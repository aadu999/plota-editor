/**
 * `cloudTile` — a large service glyph with its label beneath it.
 *
 * The shape a cloud architecture diagram is actually drawn with, and the one
 * the deterministic cloud builder now emits (`src/ai/builders.ts`). Before it,
 * every AWS/Azure/GCP component came out as a `card`: a wide white box with a
 * 20 px badge glyph beside the text. Measured on the default sizes that is
 * 2.5 % of the node given to the mark; this tile gives it 37 %.
 *
 * All of the arithmetic lives in `src/style/iconTileGeometry.ts` so the canvas
 * and the SVG exporter can share it — see the parity rule in that file's
 * header. Nothing here reads the document or the DOM.
 */
import type { ShapeDef } from '../engine/shapes.ts';
import { rrPath } from './geom.ts';
import { iconTileLabelBox, TILE_RADIUS, TILE_SIZE } from '../style/iconTileGeometry.ts';

export const CLOUD_TILE_SHAPE: ShapeDef = {
  label: 'Service tile',
  group: 'basic',
  size: TILE_SIZE,
  // A full-box outline, painted `none` by the theme. It is not decoration: the
  // outline is what `shapePath` hands the hover ring, the selection ring and
  // the port anchors, so a tile connects exactly like any other node — which
  // is the half of the picture the user said was already fine.
  path: (r) => rrPath(r, TILE_RADIUS),
  // The caption band, not the whole box: `labelGeometry` wraps and baselines
  // the label into whatever `inset` returns, so both renderers place the
  // caption from this one call with no tile-specific code of their own.
  inset: (r) => iconTileLabelBox(r),
};

export const CLOUD_SHAPES = { cloudTile: CLOUD_TILE_SHAPE };
