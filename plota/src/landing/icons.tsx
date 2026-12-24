/**
 * The landing page's line icons (LANDING-V5), as one inline SVG sprite.
 *
 * Where the editor already has a glyph for the idea, it is the editor's own
 * (src/ui/icons.tsx, same 24-unit grid and 1.7 stroke), so the page and the
 * app speak one visual language; the rest are drawn here on the same grid.
 * The sprite is written once at the top of the page and every icon is a
 * `<use>` of it — a few hundred bytes per glyph, once, and no icon font or
 * CDN. Every path carries pathLength="1" so the stylesheet can draw an icon
 * in (stroke-dashoffset 1 → 0) when its section comes into view.
 */
import { ICON_PATHS } from "../ui/icons"

const OWN = {
  route: ICON_PATHS.route,
  hop: ICON_PATHS.hop,
  stencil: ICON_PATHS.stencil,
  template: ICON_PATHS.template,
  ai: ICON_PATHS.ai,
  save: ICON_PATHS.save,
  lock: ICON_PATHS.lock,
  info: ICON_PATHS.info,
  upload: ICON_PATHS.upload,
  image: ICON_PATHS.image,
  check: ICON_PATHS.check,
  layers: ICON_PATHS.layers,
  // drawn here, on the editor's grid
  cursor: "M5.5 3.5 18.5 10.4l-5.7 1.7-2.5 5.6z",
  terminal: "M3.5 5h17v14h-17zM7.5 9.5l3 2.5-3 2.5M12.5 15h4",
  plug: "M9 3v4.5M15 3v4.5M6.5 7.5h11V11a5.5 5.5 0 0 1-11 0zM12 16.5V21",
  rows: "M3.5 6h12.5a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h12.5M17.5 15.5l3 2.5-3 2.5",
  audit: "M4 6.5h1.5M4 12h1.5M4 17.5h1.5M9 6.5h11M9 12h11M9 17.5h4.5M15.5 17.5l2 2 3.5-4",
  keys: "M3 6.5h18v11H3zM6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8",
  user: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.5 20.5a7.5 7.5 0 0 1 15 0",
  code: "M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15",
  braces: "M8 4H7a2 2 0 0 0-2 2v3.5A2.5 2.5 0 0 1 3 12a2.5 2.5 0 0 1 2 2.5V18a2 2 0 0 0 2 2h1M16 4h1a2 2 0 0 1 2 2v3.5a2.5 2.5 0 0 0 2 2.5 2.5 2.5 0 0 0-2 2.5V18a2 2 0 0 1-2 2h-1",
  vector: "M2.5 16.5h3v3h-3zM18.5 4.5h3v3h-3zM4 16.5C7 7 15 17 18.5 6",
  file: "M6 3h8.5L19 7.5V21H6zM14 3v5h5M9 13h7M9 16.5h5",
  diagram: "M3.5 4h7v5h-7zM13.5 15h7v5h-7zM7 9v4.5a2 2 0 0 0 2 2h4.5",
  paste: "M8.5 3.5h7v3h-7zM8.5 5H5.5v15.5h13V5h-3M9 11h6M9 14.5h4",
  deck: "M3.5 4.5h17v11h-17zM12 15.5V20M8.5 20h7M7.5 8.5h6M7.5 11.5h9",
  chart: "M4 3.5V20h16.5M8.5 16v-4.5M12.5 16V7.5M16.5 16v-6",
  repo: "M3.5 5h6l2 2h9v12h-17zM7.5 11.5h9M7.5 15h5.5",
  laptop: "M5 5.5h14v10H5zM2.5 18.5h19",
  copy: "M9 9h11v11H9zM6 15H4V4h11v2",
  sparkle: "M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9zM18.5 16.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z",
  download: "M12 3.5v11.5M7.5 10.5 12 15l4.5-4.5M4.5 19.5h15",
  shield: "M12 3.5 19 6.2v5.6c0 4.2-2.9 7.6-7 8.9-4.1-1.3-7-4.7-7-8.9V6.2zM9 12l2.2 2.2L15.5 10",
  play: "M8 5.5v13l10.5-6.5z",
  presets: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5",
  pin: "M12 21s6.5-5.6 6.5-11a6.5 6.5 0 0 0-13 0c0 5.4 6.5 11 6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5",
  sync: "M19.5 9A7.5 7.5 0 0 0 5.6 7.4M4.5 15a7.5 7.5 0 0 0 13.9 1.6M5 3.5v4h4M19 20.5v-4h-4",
  globe: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.4 2.4 3.4 5.3 3.4 8.5s-1 6.1-3.4 8.5c-2.4-2.4-3.4-5.3-3.4-8.5s1-6.1 3.4-8.5",
} as const

export type LandingIcon = keyof typeof OWN

/** The sprite: once, at the top of the page. */
export function IconSprite() {
  return (
    <svg className="sprite" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        {(Object.keys(OWN) as LandingIcon[]).map((k) => (
          <symbol id={`i-${k}`} viewBox="0 0 24 24" key={k}>
            <path d={OWN[k]} pathLength={1} />
          </symbol>
        ))}
      </defs>
    </svg>
  )
}

/** One icon from the sprite (decorative: the text beside it says what it is). */
export function Ico({ name, className = "ico" }: { name: LandingIcon; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <use href={`#i-${name}`} />
    </svg>
  )
}
