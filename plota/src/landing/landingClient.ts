/**
 * The landing page's only script (LANDING-V4, LANDING-V5). The page is static
 * HTML (src/Dashboard.tsx, prerendered); this wires its few controls:
 *
 *   - the colour theme button: system → light → dark, kept in localStorage
 *     (index.html applies the saved choice before first paint);
 *   - Smart Route on the live figure (button, or the R key, as in the editor),
 *     with the connectors drawing themselves again on each switch;
 *   - the plate rail's previous / next buttons;
 *   - the phone menu closes when one of its links is picked (it is a popover,
 *     so it opens and light-dismisses without script);
 *   - the agent picker remembers the last agent picked, and its copy buttons
 *     (hidden in the static HTML) appear where the clipboard is available;
 *   - V5: sections below the fold rise in once as they scroll into view, the
 *     at-a-glance numbers count up to their (prerendered) values, and, for a
 *     mouse only, a spotlight follows the pointer over cards, the hero glow
 *     follows it, the live plate tilts a little and the big buttons lean
 *     toward it. Those write CSS custom properties, at most once a frame, from
 *     one passive listener; the stylesheet turns them into transforms.
 *
 * Under prefers-reduced-motion none of the V5 motion runs: the page is the
 * static HTML, every number already in place.
 */
const THEME_KEY = "plota-landing-theme"
type Theme = "system" | "light" | "dark"
const ORDER: Theme[] = ["system", "light", "dark"]

function readTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === "light" || v === "dark") return v
  } catch { /* storage can be blocked */ }
  return "system"
}

function applyTheme(t: Theme, buttons: HTMLElement[]): void {
  const root = document.documentElement
  if (t === "system") delete root.dataset.theme
  else root.dataset.theme = t
  for (const b of buttons) {
    b.setAttribute("aria-label", `Colour theme: ${t}. Switch to ${ORDER[(ORDER.indexOf(t) + 1) % 3]}`)
  }
}

const media = (q: string): boolean => matchMedia(q).matches
/** flip an element between two animation generations, so a CSS animation replays without a reflow */
const flip = (el: HTMLElement, key: string): void => { el.dataset[key] = el.dataset[key] === "a" ? "b" : "a" }

/** Count a number up to its own prerendered text ("136", "120+"). */
function countUp(el: HTMLElement): void {
  const m = /^(\d+)(.*)$/.exec(el.textContent ?? "")
  if (!m) return
  const end = Number(m[1])
  const t0 = performance.now()
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / 1100)
    el.textContent = `${Math.round(end * (1 - (1 - k) ** 3))}${m[2]}`
    if (k < 1) requestAnimationFrame(step)
  }
  el.textContent = `0${m[2]}`
  requestAnimationFrame(step)
}

function motion(root: ParentNode): void {
  // ── scroll reveal: only what starts below the fold, so nothing on screen blinks out
  // The observer's first report sorts them: what is already on screen stays as
  // it is; the rest is hidden (off screen, so nothing blinks) until it arrives.
  if ("IntersectionObserver" in window) {
    const seen = new WeakSet<Element>()
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement
        const first = !seen.has(el)
        seen.add(el)
        if (first && e.isIntersecting) { io.unobserve(el); continue }
        if (first) { el.classList.add("rv"); continue }
        if (!e.isIntersecting) continue
        el.classList.add("in")
        io.unobserve(el)
        for (const n of el.querySelectorAll<HTMLElement>("[data-count]")) countUp(n)
      }
    }, { threshold: 0.06 })
    for (const el of root.querySelectorAll("[data-reveal]")) io.observe(el)
  }

  // ── pointer effects: a mouse with real hover only
  if (!media("(hover: hover) and (pointer: fine)")) return
  const hero = root.querySelector<HTMLElement>(".hero")
  const tilt = root.querySelector<HTMLElement>(".tilt")
  let ev: PointerEvent | null = null
  let raf = 0
  let lastMag: HTMLElement | null = null
  let tilted = false

  const frame = () => {
    raf = 0
    const e = ev
    if (!e) return
    const x = e.clientX, y = e.clientY
    const target = e.target instanceof Element ? e.target : null
    // reads first …
    const fx = target?.closest<HTMLElement>(".fx")
    const mag = target?.closest<HTMLElement>(".mag") ?? null
    const fr = fx?.getBoundingClientRect()
    const hr = hero?.getBoundingClientRect()
    const mr = mag?.getBoundingClientRect()
    const tr = tilt?.getBoundingClientRect()
    // … then writes
    if (fx && fr) {
      fx.style.setProperty("--mx", `${Math.round(x - fr.left)}px`)
      fx.style.setProperty("--my", `${Math.round(y - fr.top)}px`)
    }
    if (hero && hr && y < hr.bottom) {
      hero.style.setProperty("--hx", `${Math.round(x - hr.left)}px`)
      hero.style.setProperty("--hy", `${Math.round(y - hr.top)}px`)
    }
    if (lastMag && lastMag !== mag) { lastMag.style.removeProperty("--bx"); lastMag.style.removeProperty("--by") }
    if (mag && mr) {
      const dx = (x - mr.left - mr.width / 2) / (mr.width / 2)
      const dy = (y - mr.top - mr.height / 2) / (mr.height / 2)
      mag.style.setProperty("--bx", `${(dx * 6).toFixed(1)}px`)
      mag.style.setProperty("--by", `${(dy * 4).toFixed(1)}px`)
    }
    lastMag = mag
    if (tilt && tr) {
      const inside = x >= tr.left && x <= tr.right && y >= tr.top && y <= tr.bottom
      if (inside) {
        tilt.style.setProperty("--ry", `${(((x - tr.left) / tr.width - 0.5) * 2.4).toFixed(2)}deg`)
        tilt.style.setProperty("--rx", `${(-((y - tr.top) / tr.height - 0.5) * 1.8).toFixed(2)}deg`)
        tilted = true
      } else if (tilted) {
        tilt.style.removeProperty("--rx")
        tilt.style.removeProperty("--ry")
        tilted = false
      }
    }
  }
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return
    ev = e
    if (!raf) raf = requestAnimationFrame(frame)
  }, { passive: true })
}

export function initLanding(root: ParentNode = document): void {
  // theme
  const themeButtons = [...root.querySelectorAll<HTMLElement>("[data-theme-toggle]")]
  let theme = readTheme()
  applyTheme(theme, themeButtons)
  for (const b of themeButtons) {
    b.addEventListener("click", () => {
      theme = ORDER[(ORDER.indexOf(theme) + 1) % 3]
      try {
        if (theme === "system") localStorage.removeItem(THEME_KEY)
        else localStorage.setItem(THEME_KEY, theme)
      } catch { /* best effort */ }
      applyTheme(theme, themeButtons)
    })
  }

  // Smart Route
  const plate = root.querySelector<HTMLElement>(".live")
  const toggle = plate?.querySelector<HTMLButtonElement>("[data-route-toggle]")
  const caption = plate?.querySelector<HTMLElement>("[data-route-caption]")
  if (plate && toggle && caption) {
    const say = (svg: SVGElement | null, on: boolean): string => {
      const n = Number(svg?.dataset[on ? "cutOn" : "cutOff"] ?? 0)
      const what = n === 0 ? "no connector crosses a shape" : `${n} connector${n === 1 ? " cuts" : "s cut"} through a shape`
      return `Smart Route ${on ? "on" : "off"}: ${what}.`
    }
    const set = (on: boolean) => {
      plate.dataset.route = on ? "on" : "off"
      toggle.setAttribute("aria-pressed", String(on))
      // replay: the switch pops, the connectors draw again
      flip(toggle, "pop")
      flip(plate, "gen")
      const [wide, tall] = [plate.querySelector<SVGElement>(".drawing.wide"), plate.querySelector<SVGElement>(".drawing.tall")]
      const spans = caption.querySelectorAll<HTMLElement>("span")
      if (spans[0]) spans[0].textContent = say(wide, on)
      if (spans[1]) spans[1].textContent = say(tall, on)
    }
    toggle.addEventListener("click", () => set(plate.dataset.route !== "on"))
    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.key !== "r" && e.key !== "R")) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      set(plate.dataset.route !== "on")
    })
  }

  // plate rail
  const rail = root.querySelector<HTMLElement>(".rail")
  for (const b of root.querySelectorAll<HTMLElement>("[data-rail]")) {
    b.addEventListener("click", () => {
      if (!rail) return
      const card = rail.querySelector<HTMLElement>(".spec")
      const step = (card?.offsetWidth ?? 400) + 20
      rail.scrollBy({ left: Number(b.dataset.rail) * step, behavior: "smooth" })
    })
  }

  // phone menu
  const menu = root.querySelector<HTMLElement>("#menu")
  menu?.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest("a")
    if (a && "hidePopover" in menu) (menu as HTMLElement & { hidePopover(): void }).hidePopover()
  })

  // agent picker (src/landing/AgentSetup.tsx): remember the agent; copy buttons where the clipboard works
  const AGENT_KEY = "plota-landing-agent"
  try {
    const saved = localStorage.getItem(AGENT_KEY)
    const radio = saved ? root.querySelector<HTMLInputElement>(`.ag-radio#${CSS.escape(saved)}`) : null
    if (radio) radio.checked = true
  } catch { /* storage can be blocked */ }
  root.querySelector(".ag-picker")?.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement
    try { localStorage.setItem(AGENT_KEY, t.id) } catch { /* best effort */ }
  })
  const status = root.querySelector<HTMLElement>("[data-copy-status]")
  if (navigator.clipboard && window.isSecureContext) {
    for (const b of root.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
      b.hidden = false
      const label = b.querySelector<HTMLElement>("[data-copy-label]")
      let timer = 0
      b.addEventListener("click", async () => {
        const text = b.closest(".snip")?.querySelector("pre")?.textContent ?? ""
        try {
          await navigator.clipboard.writeText(text)
        } catch {
          if (status) status.textContent = "Copy failed: select the text and copy it"
          return
        }
        b.classList.add("done")
        if (label) label.textContent = "Copied"
        if (status) status.textContent = "Copied to the clipboard"
        clearTimeout(timer)
        timer = window.setTimeout(() => {
          b.classList.remove("done")
          if (label) label.textContent = "Copy"
        }, 1600)
      })
    }
  }

  if (!media("(prefers-reduced-motion: reduce)")) motion(root)
}
