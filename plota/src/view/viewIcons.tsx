/** Extra glyphs the view feature needs, in the same 24×24 stroke style as ui/icons. */
import type { JSX } from 'react';

export type VIconName = 'rulers' | 'guides' | 'moon' | 'present' | 'map' | 'dots' | 'lineGrid' | 'plain'
  | 'sun' | 'systemTheme' | 'contrast' | 'flow';

const P: Record<VIconName, string> = {
  // the interactive walkthrough: a pulse travelling a connector
  flow: 'M3 12h4l2-5 3 10 2-5h7M18 9l3 3-3 3',
  rulers: 'M3 3v18h18M3 7h3M3 11h4M3 15h3M7 21v-3M11 21v-4M15 21v-3M19 21v-4',
  guides: 'M4 9h16M9 4v16M14 4v16M4 15h16',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
  // the app-theme control cycles light → dark → system, one glyph each
  sun: 'M12 7.4a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2zM12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6',
  systemTheme: 'M3.5 5h17v11h-17zM9 19h6M12 16v3',
  // The dark-CANVAS toggle used to draw the same moon as the appearance
  // control, and the two sat side by side: two identical glyphs for two
  // different things, next to Presentation. This is the standard contrast
  // mark — it says "invert what is drawn", not "change the theme".
  contrast: 'M12 3.2a8.8 8.8 0 1 0 0 17.6 8.8 8.8 0 0 0 0-17.6z',
  present: 'M3 5h18v11H3zM12 16v4M8 20h8M9.5 8.5l4.5 2.5-4.5 2.5z',
  map: 'M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20zM9 4v13.5M15 6.5V20',
  // a 3x3 lattice of dots, drawn as zero-length round-capped strokes
  dots: 'M6 6h.01M12 6h.01M18 6h.01M6 12h.01M12 12h.01M18 12h.01M6 18h.01M12 18h.01M18 18h.01',
  lineGrid: 'M4 4h16v16H4zM4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16',
  plain: 'M4 4h16v16H4z',
};

/**
 * The filled half of a two-part glyph.
 *
 * The set is stroke-only, which cannot express "one half of this is dark" —
 * and that is exactly what the canvas-contrast toggle has to say to stop being
 * mistaken for the appearance switch beside it.
 */
const SOLID: Partial<Record<VIconName, string>> = {
  contrast: 'M12 3.2a8.8 8.8 0 0 1 0 17.6z',
};

export function VIcon({ name, size = 16 }: { name: VIconName; size?: number }): JSX.Element {
  return (
    <svg className="icn" width={size} height={size} viewBox="0 0 24 24" fill="none"
         stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"
         aria-hidden="true" focusable="false">
      <path d={P[name]} />
      {SOLID[name] ? <path d={SOLID[name]} fill="currentColor" stroke="none" /> : null}
    </svg>
  );
}

export function VIconButton({
  icon, title, onClick, active, disabled, label, testId,
}: {
  icon: VIconName; title: string; onClick: () => void;
  active?: boolean; disabled?: boolean; label?: string;
  /** value for `data-view-btn`, so a harness can find one button by name */
  testId?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      className={'ibtn' + (active ? ' active' : '') + (label ? ' has-label' : '')}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      data-view-btn={testId}
      onClick={onClick}
    >
      <VIcon name={icon} />
      {label ? <span className="ibtn-l">{label}</span> : null}
    </button>
  );
}
