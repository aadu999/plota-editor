/** Shape of one catalogue entry. Kept separate so the generated file stays data-only. */
export type IconSet = 'lucide' | 'tabler' | 'simple';

export interface IconEntry {
  /** `<set>:<slug>`, stable across regenerations */
  id: string;
  name: string;
  /**
   * What the icon grid prints under the tile, when it differs from `name`.
   *
   * Measured reason: at the real panel width the caption is ~50 px, and the
   * cloud tier's full names ("Amazon DynamoDB") clipped to "Amazon Dy" — seven
   * of nine visible characters were the vendor prefix, identical across 32
   * tiles. The short form ("DynamoDB") is what distinguishes them; `name`
   * stays the full name for the tooltip and the node caption.
   */
  short?: string;
  set: IconSet | string;
  tags: string[];
  /** optimised inline SVG, colour driven by `currentColor` */
  svg: string;
}
