/**
 * Whether a shape thumbnail would vanish into the dark panel.
 *
 * Thumbnails are drawn in the document theme's own colours, so the palette
 * shows what will land on the canvas. On the light panel that always reads;
 * on the dark one a shape painted in the house navy — Start, Person, Text,
 * Actor, the junction and fork bar — is navy on near-black, a contrast of
 * about 1.05 : 1, and the tile looked empty. Such a thumbnail keeps its
 * colours and gets a pale halo in the dark theme (`.thumb.faint-ink`), so it
 * still shows the real ink and now also shows the shape.
 */
import { contrast } from '../colour/space';

/** The tile ground in the dark theme (`--c-panel-2`). */
export const DARK_TILE = '#131B29';
/**
 * …and in the light theme. The same thing happens the other way round there:
 * a Layer, a Swimlane or a Group is pale fill with a pale outline, white on
 * near-white, and gets a soft dark edge (`.thumb.faint-ink-light`).
 */
export const LIGHT_TILE = '#F4F7FA';
/** Below this, against the tile, an ink does not carry a silhouette. */
export const FAINT_CONTRAST = 2;

const painted = (c: string | undefined): c is string =>
  !!c && c !== 'none' && c !== 'transparent' && /^#[0-9a-f]{3,8}$/i.test(c);

/**
 * True when every ink that draws the thumbnail is too close to `ground` to be
 * seen. Unpainted inks (`none`, `transparent`, gradients) do not count; a
 * thumbnail with no readable ink at all is faint.
 */
export function inkIsFaint(inks: (string | undefined)[], ground = DARK_TILE, min = FAINT_CONTRAST): boolean {
  return !inks.filter(painted).some((c) => contrast(c, ground) >= min);
}
