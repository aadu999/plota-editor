import { takeLiveHash } from "./live/pairing"
import { migrateLegacyKeys } from "./storageKeys"

// First of all: a `plota live` link carries a key in its fragment. Take it off
// the address bar before any other code can read, store or share the URL.
takeLiveHash()

// Before anything reads storage: carry saved diagrams, model settings and
// preferences across from the keys the app used under its old name.
migrateLegacyKeys()

/**
 * `?site=landing` / `?site=editor` forces a branch regardless of hostname —
 * used only to preview the marketing page from `localhost`/`vite preview`,
 * where the hostname checks below always mean "editor". It never changes
 * which branch `plota.live` or `editor.plota.live` get in production.
 *
 * index.html carries the same test inline in <head> (it hides the
 * prerendered landing markup on the editor host before first paint); keep
 * the two in step.
 */
const siteOverride = (): "landing" | "editor" | null => {
  if (typeof window === "undefined") return null
  // never on the production hosts: `plota.live/?site=editor#d=…` would run a
  // shared document on the landing origin
  if (/(^|\.)plota\.live$/.test(window.location.hostname)) return null
  const v = new URLSearchParams(window.location.search).get("site")
  return v === "landing" || v === "editor" ? v : null
}

const isEditorHost = (): boolean => {
  if (typeof window === "undefined") return true
  const override = siteOverride()
  if (override) return override === "editor"
  const { hostname, protocol } = window.location
  return (
    // a downloaded single-file editor (`plota editor -o`) opens from disk
    protocol === "file:" ||
    hostname === "editor.plota.live" ||
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname.endsWith(".local")
  )
}

const container = document.getElementById("root")!

if (isEditorHost()) {
  // Dynamic import keeps the landing page's component and CSS out of the
  // editor's bundle entirely — not just unused, never requested. The editor's
  // own stylesheets are imported by App (first, in the order they always
  // had), so the landing page no longer downloads the editor's CSS either.
  // React is imported here, not at the top: the landing page (below) is
  // static HTML and must not download it.
  void Promise.all([import("react"), import("react-dom/client"), import("./App")]).then(([React, ReactDOM, { default: App }]) => {
    // index.html's static <title>/description/OG tags describe the public
    // marketing page at plota.live (what crawlers and link previews see
    // without running JS); correct them here now that we know this load is
    // actually the editor. The noindex is also sent as an X-Robots-Tag
    // header for editor.plota.live (public/_headers).
    document.title = "Plota Diagrammer"
    if (!document.querySelector('meta[name="robots"][content^="noindex"]')) {
      const robots = document.createElement("meta")
      robots.name = "robots"
      robots.content = "noindex, nofollow"
      document.head.appendChild(robots)
    }
    // The prerendered landing markup (hidden by the inline <head> rule) is
    // replaced wholesale: createRoot, not hydrate.
    ReactDOM.createRoot(container).render(React.createElement(React.StrictMode, null, React.createElement(App)))
  })
} else {
  // plota.live: `npm run build` prerenders the landing page into index.html
  // (scripts/prerender-landing.mjs) and the page is static — no React, no
  // hydration; one small script wires its controls. `vite dev` serves the bare
  // shell, so there (and only there) the page is rendered client-side first.
  void (async () => {
    if (import.meta.env.DEV && !container.firstElementChild?.classList.contains("plota-landing")) {
      const [React, ReactDOM, { default: Dashboard }, { buildFigures }] = await Promise.all([
        import("react"), import("react-dom/client"), import("./Dashboard"), import("./landing/figures"),
      ])
      const figures = buildFigures()
      const plateSrc = (p: { svg: string }) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.svg)}`
      const serviceSrc = plateSrc
      const { flushSync } = await import("react-dom")
      flushSync(() => ReactDOM.createRoot(container).render(React.createElement(Dashboard, { figures, plateSrc, serviceSrc })))
    }
    const { initLanding } = await import("./landing/landingClient")
    initLanding()
  })()
}
