/** Curated typography choices offered by the Inspector. */
import type { Option } from '../ui/bits';

export const INTER_STACK = "'Inter Display', Inter, -apple-system, system-ui, sans-serif";

/**
 * A short, safe list: everything here either ships with the OS or degrades to
 * a sane fallback, so an exported SVG looks the same on someone else's machine.
 */
export const FONT_FAMILIES: Option[] = [
  { value: INTER_STACK, label: 'Inter' },
  { value: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', label: 'System UI' },
  { value: 'Helvetica, Arial, sans-serif', label: 'Helvetica / Arial' },
  { value: '"Segoe UI", Tahoma, sans-serif', label: 'Segoe UI' },
  { value: 'Verdana, Geneva, sans-serif', label: 'Verdana' },
  { value: 'Georgia, "Times New Roman", serif', label: 'Georgia' },
  { value: '"Times New Roman", Times, serif', label: 'Times' },
  { value: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', label: 'Monospace' },
];

export const FONT_WEIGHTS: Option[] = [300, 400, 500, 600, 700, 800].map((w) => ({
  value: String(w), label: `${w}${w === 400 ? ' · regular' : w === 700 ? ' · bold' : ''}`,
}));

export const ALIGNS: Option[] = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Centre' },
  { value: 'right', label: 'Right' },
];

export const VALIGNS: Option[] = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
];

export const TEXT_CASES: Option[] = [
  { value: 'none', label: 'As typed' },
  { value: 'upper', label: 'UPPERCASE' },
  { value: 'lower', label: 'lowercase' },
  { value: 'title', label: 'Title Case' },
];

export const PLACEMENTS: Option[] = [
  { value: 'inside', label: 'Inside' },
  { value: 'border', label: 'On border' },
  { value: 'outside', label: 'Outside' },
];

export const SIDES: Option[] = [
  { value: 'n', label: 'Top' },
  { value: 's', label: 'Bottom' },
  { value: 'e', label: 'Right' },
  { value: 'w', label: 'Left' },
];
