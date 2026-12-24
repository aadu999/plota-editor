/** Inline SVG icon set — no icon library, one <path> per glyph. */
import type { JSX } from 'react';

export type IconName =
  | 'select' | 'pan' | 'connect' | 'text' | 'shape'
  | 'undo' | 'redo'
  | 'zoomIn' | 'zoomOut' | 'fit'
  | 'grid' | 'magnet' | 'route' | 'hop' | 'flow'
  | 'ai' | 'save' | 'download' | 'upload' | 'search' | 'close'
  | 'chevronLeft' | 'chevronRight' | 'chevronDown' | 'chevronUp'
  | 'trash' | 'copy' | 'cut' | 'front' | 'back' | 'lock' | 'unlock'
  | 'plus' | 'check' | 'warn' | 'info' | 'history' | 'dots' | 'play'
  | 'alignLeft' | 'alignCenterH' | 'alignRight'
  | 'alignTop' | 'alignMiddleV' | 'alignBottom'
  | 'distH' | 'distV'
  | 'image' | 'layers' | 'folder' | 'table' | 'book' | 'stencil'
  | 'star' | 'template' | 'brand' | 'legend' | 'figure'
  | 'group' | 'ungroup'
  | 'sliders' | 'eye' | 'menu' | 'share' | 'chart';

const FILLED = new Set<IconName>(['select']);

const P: Record<IconName, string> = {
  chart: 'M4 20h16M6.5 16.5V12M11 16.5V7.5M15.5 16.5v-6M20 16.5V4.5',
  // the phone dock: the inspector sheet, view-only mode, the menu
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  select: 'M6 3l12.5 7.5-5.4 1.4-1.6 5.6z',
  pan: 'M9 11V5.5a1.5 1.5 0 0 1 3 0V11m0-1.6a1.5 1.5 0 0 1 3 0V11m0-.6a1.5 1.5 0 0 1 3 0v4.6a5.5 5.5 0 0 1-5.5 5.5H11a5 5 0 0 1-3.6-1.6L4 15.4a1.6 1.6 0 0 1 2.3-2.2L9 15.5',
  connect: 'M4 18h5a3 3 0 0 0 3-3V9a3 3 0 0 1 3-3h5M17 3l3 3-3 3',
  text: 'M6 5h12M12 5v14M9 19h6',
  shape: 'M3.5 5h8v8h-8zM11 11h9.5v9.5H11z',
  // library rail — one distinct glyph per panel, so the rail reads at 15px
  image: 'M4 5h16v14H4zM4 16l4.5-4.5 3.5 3.5 3-3L20 16M9 9.5h.01',
  layers: 'M12 3.5 3 8l9 4.5L21 8zM3 12.5 12 17l9-4.5M3 16.5 12 21l9-4.5',
  folder: 'M3.5 6.5h6l2 2.5h9v9.5h-17z',
  table: 'M3.5 5h17v14h-17zM3.5 10h17M3.5 14.5h17M9.5 5v14',
  book: 'M4 4.5h6a3 3 0 0 1 2 2.8V20a2.6 2.6 0 0 0-2-1.8H4zM20 4.5h-6a3 3 0 0 0-2 2.8V20a2.6 2.6 0 0 1 2-1.8h6z',
  stencil: 'M4 5h6.5v6.5H4zM14.5 4.5 21 11l-6.5 6.5L8 11zM13.5 14.5h6.5V21h-6.5z',
  star: 'm12 3.8 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 10l5.9-.9z',
  template: 'M3.5 5h17v3.5h-17zM3.5 11h7v8h-7zM13.5 11h7v8h-7z',
  brand: 'M4 4.5h7.5l8 8-7 7-8-8zM8 8.5h.01',
  legend: 'M4 6.5h3.5V10H4zM4 14h3.5v3.5H4zM10.5 8.2h9.5M10.5 15.8h9.5',
  figure: 'M3.5 4.5h17v15h-17zM3.5 9h17M7.5 9v10.5M11 12.5h6M11 16h4',
  // group: two shapes inside one frame. ungroup: the same two, frame broken
  group: 'M3 3h3M18 3h3M3 21h3M18 21h3M3 3v3M21 3v3M3 18v3M21 18v3M7 8h4.5v4.5H7zM12.5 11.5H17V16h-4.5z',
  ungroup: 'M3 3h3M3 3v3M21 21h-3M21 21v-3M6.5 7.5h5v5h-5zM12.5 11.5h5v5h-5z',
  undo: 'M9 14 4 9l5-5M4 9h9a6 6 0 1 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9h-9a6 6 0 1 0 0 12h3',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20.5 20.5 16 16M8 11h6M11 8v6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20.5 20.5 16 16M8 11h6',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  grid: 'M4 4h16v16H4zM10 4v16M16 4v16M4 10h16M4 16h16',
  magnet: 'M6 4v7a6 6 0 0 0 12 0V4h-4v7a2 2 0 0 1-4 0V4z',
  route: 'M3 7h5a3 3 0 0 1 3 3v4a3 3 0 0 0 3 3h5M18 14l3 3-3 3',
  hop: 'M3 15h4.2a2.8 2.8 0 0 0 2.8-2.8 2 2 0 0 1 4 0 2.8 2.8 0 0 0 2.8 2.8H21M13 4v5M13 15v5',
  flow: 'M3 12h4l2-5 3 10 2-5h7M18 9l3 3-3 3',
  ai: 'M11 3l1.7 4.8L17.5 9.5l-4.8 1.7L11 16l-1.7-4.8L4.5 9.5l4.8-1.7zM18 14.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z',
  save: 'M5 4h12l2 2v14H5zM8 4v6h8V4M8 20v-7h8v7',
  download: 'M12 4v10m0 0 4-4m-4 4-4-4M4 17v3h16v-3',
  upload: 'M12 20V10m0 0 4 4m-4-4-4 4M4 7V4h16v3',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20.5 20.5 16 16',
  close: 'M6 6l12 12M18 6 6 18',
  chevronLeft: 'M14 6l-6 6 6 6',
  chevronRight: 'M10 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  chevronUp: 'M6 15l6-6 6 6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  copy: 'M9 9h11v11H9zM4 15V4h11',
  share: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  cut: 'M6 4l11 11M17 4 6 15M6.5 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17.5 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  front: 'M12 3l8 4.5-8 4.5-8-4.5zM4 12.5l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5',
  back: 'M4 11l8 4.5 8-4.5M4 15l8 4.5 8-4.5M12 3 4 7.5 12 12l8-4.5z',
  lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3',
  unlock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 5.9-.7',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7',
  warn: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  info: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 11v5M12 8h.01',
  history: 'M4 9a8 8 0 1 1 1.2 6.4M4 4v5h5',
  dots: 'M12 6h.01M12 12h.01M12 18h.01',
  play: 'M7 4l12 8-12 8z',
  alignLeft: 'M4 3v18M8 6.5h10M8 14h6',
  alignCenterH: 'M12 3v18M7 6.5h10M9 14h6',
  alignRight: 'M20 3v18M6 6.5h10M10 14h6',
  alignTop: 'M3 4h18M6.5 8v10M14 8v6',
  alignMiddleV: 'M3 12h18M6.5 7v10M14 9v6',
  alignBottom: 'M3 20h18M6.5 6v10M14 10v6',
  distH: 'M4 3v18M20 3v18M9 8h6v8H9z',
  distV: 'M3 4h18M3 20h18M8 9h8v6H8z',
};

/** The glyphs' path data, for pages that draw them without React state (the landing page's sprite). */
export const ICON_PATHS: Readonly<Record<IconName, string>> = P;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }): JSX.Element {
  return (
    <svg
      className="icn"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={FILLED.has(name) ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={P[name]} />
    </svg>
  );
}
