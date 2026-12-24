/**
 * The plota.live landing page (LANDING-V4, LANDING-V5, LANDING-V6).
 *
 * A static component: `npm run build` renders it once, in Node, into
 * dist/index.html (scripts/prerender-landing.mjs → src/landingPrerender.tsx),
 * and the browser never runs React for it. What moves on the page is CSS and
 * SVG; the few controls (theme, Smart Route, the plate rail, the phone menu's
 * close-on-pick, the pointer effects, scroll reveal and counters) are wired by
 * src/landing/landingClient.ts, a few kilobytes. `vite dev` renders it
 * client-side instead (src/main.tsx).
 *
 * V6 (owner: "update the landing page with all these informations"): Plota is
 * now diagrams, decks and charts for people and AI agents, so the page says
 * that in the hero, then shows each capability in a grid and in a section of
 * its own with a real output (public/landing/*.webp: rendered by the plota CLI
 * from this repository, see scripts/landing-assets/README.md), the commands that make
 * it, and the agent skill that teaches it.
 *
 * Markers the client and the stylesheet read: `data-reveal` (rises in once,
 * when it scrolls into view; `--d` staggers it), `data-count` (counts up to
 * its own number), `.fx` (a pointer spotlight follows the mouse; `.fx-ring`
 * adds a gradient edge), `.mag` (a button that leans toward the pointer),
 * `.tilt` (the live plate tilts a little). With no script, or under reduced
 * motion, every one of them is simply the static page.
 *
 * Every diagram in the hero and the Mermaid rail is drawn by the app's own
 * engine (src/landing/figures.ts). Every number is counted from the code or
 * measured from those drawings.
 */
import type { CSSProperties, ReactNode } from "react"
import "./dashboard.css"
import { RULE_KEYS } from "./layout/designRules"
import {
  CHART_PRESET_COUNT,
  CHART_TYPE_COUNT,
  FAQS,
  LANDING_SKILLS,
  LAYOUT_COUNT,
  MERMAID_TYPES,
  SKILL_AGENTS,
  SKILL_AGENT_COUNT,
  THEME_COUNT,
  listOf,
} from "./landingContent"
import type { LandingFigures, Plate, ServiceIcon } from "./landing/figures"
import { Ico, IconSprite, type LandingIcon } from "./landing/icons"
import { AgentPicker, Snip } from "./landing/AgentSetup"
import { CHART_PRESETS } from "./chart/types"
import { HOSTED_MCP_URL, NPX } from "./agents/setup"

const editorUrl = "https://editor.plota.live"
const docsUrl = "https://docs.plota.live"
const sponsorUrl = "https://github.com/sponsors/aadu999"
// No public source link: the repository is private.

// The design checks (src/layout/designRules.ts) flag layout, spacing and
// routing problems; imported so the number cannot drift from the rule table.
const DESIGN_CHECK_COUNT = RULE_KEYS.length

// The critique engine (src/ai/critique.ts) proposes fixes; counted by hand
// against its distinct `rule:` ids (the MCP tool description says the same).
const CRITIQUE_RULE_COUNT = 18

// Counted from mcp-diagram-server/src/index.ts's tool registry at build time
// (vite.config.ts), so it cannot go stale.
const MCP_TOOL_COUNT = typeof __MCP_TOOL_COUNT__ === "number" ? __MCP_TOOL_COUNT__ : null
const MCP_TOOL_LABEL = MCP_TOOL_COUNT !== null ? String(MCP_TOOL_COUNT) : "140+"

const MERMAID_TYPE_COUNT = MERMAID_TYPES.length

const NAV_LINKS: [string, string][] = [
  ["#start", "Start"],
  ["#agents", "Agents"],
  ["#diagrams", "Diagrams"],
  ["#decks", "Decks"],
  ["#charts", "Charts"],
  ["#repos", "Repos"],
  ["#faq", "FAQ"],
  [docsUrl, "Docs"],
]

/** One entry in the scroll reveal; `d` staggers it after its siblings. */
const rv = (d = 0) => ({ "data-reveal": "", style: { "--d": d } as CSSProperties })

/** An icon per FAQ answer, in the order of FAQS (src/landingContent.ts). */
const FAQ_ICONS: LandingIcon[] = ["info", "sparkle", "plug", "terminal", "laptop", "deck", "chart", "repo", "shield", "upload"]

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

const skillMd = (name: string) => `/skills/${name}.md`
const skillZip = (name: string) => `/skills/${name}.zip`

/** A light Mermaid highlighter for the hero's source pane (ids, arrows, labels, shape text). */
function highlight(line: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(-\.->|-->)|(\|[^|]*\|)|(\(\[[^\]]*\]\)|\[\([^)]*\)\]|\[[^\]]*\]|\{[^}]*\})|^(\s*flowchart)(\s+\w+)?/g
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  while ((m = re.exec(line))) {
    if (m.index > last) out.push(line.slice(last, m.index))
    if (m[1]) out.push(<span className="t-arrow" key={k++}>{m[1]}</span>)
    else if (m[2]) out.push(<span className="t-label" key={k++}>{m[2]}</span>)
    else if (m[3]) out.push(<span className="t-shape" key={k++}>{m[3]}</span>)
    else if (m[4]) {
      out.push(<span className="t-key" key={k++}>{m[4]}</span>)
      if (m[5]) out.push(<span className="t-dir" key={k++}>{m[5]}</span>)
    }
    last = m.index + m[0].length
    if (m[0].length === 0) re.lastIndex++
  }
  if (last < line.length) out.push(line.slice(last))
  return out
}

function Arrow() {
  return (
    <svg className="ico" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M4 10h11M11 5.5 15.5 10 11 14.5" />
    </svg>
  )
}

function Logo({ className }: { className?: string }) {
  // The approved lockups, as files (src/assets/brand → /brand at build time);
  // the stylesheet shows the one that matches the theme.
  return (
    <span className={`logo ${className ?? ""}`}>
      <img className="logo-light" src="/brand/logo-primary.svg" alt="Plota" width="610" height="222" />
      <img className="logo-dark" src="/brand/logo-on-dark.svg" alt="" width="610" height="222" />
    </span>
  )
}

/** The skill behind a section: its Markdown page and its folder. */
function SkillLink({ name }: { name: string }) {
  return (
    <p className="skill-link">
      <Ico name="sparkle" />
      <span>
        Agent skill <a href={skillMd(name)}><code>{name}</code></a>
      </span>
      <a className="zip" href={skillZip(name)} aria-label={`Download the ${name} skill folder (.zip)`}>
        <Ico name="download" /> .zip
      </a>
    </p>
  )
}

/** A link to the chapter of the user guide (docs.plota.live) that covers a section. */
function DocLink({ slug, title }: { slug: string; title: string }) {
  return (
    <p className="skill-link doc-link">
      <Ico name="file" />
      <span>
        User guide: <a href={`${docsUrl}/${slug}/`}>{title}</a>
      </span>
    </p>
  )
}

/** The four ways to start, in the order most people need them: each a command or URL, and its chapter. */
const START_STEPS: { title: string; body: string; where: string; text: string; doc: [string, string] }[] = [
  {
    title: "Give your agent the skills",
    body: "Finds the coding agents on this machine and installs the plota skill into each. Offline, no token; --dry-run lists every file first.",
    where: "Terminal",
    text: `${NPX} skill install`,
    doc: ["agent-skills", "Agent skills"],
  },
  {
    title: "Connect the MCP server",
    body: "One URL for Claude and any MCP client, with a Plota token sent as a bearer header. --mcp on skill install writes it for you.",
    where: "MCP endpoint (streamable HTTP)",
    text: HOSTED_MCP_URL,
    doc: ["mcp", "Plota in AI agents"],
  },
  {
    title: "Or use the CLI",
    body: "Diagrams, decks and charts from a terminal or CI, with Node.js 20 or newer. Nothing is uploaded.",
    where: "Terminal",
    text: `${NPX} render flow.mmd -o flow.svg`,
    doc: ["cli", "The plota command line"],
  },
  {
    title: "Point an agent at llms.txt",
    body: "One page on what Plota is and where everything lives; llms-full.txt has every setup, tool, skill and command.",
    where: "For agents that read the web",
    text: "https://plota.live/llms.txt",
    doc: ["agent-skills", "llms.txt and the skills"],
  },
]

/** A check-marked list of what a capability does. */
function Points({ items }: { items: ReactNode[] }) {
  return (
    <ul className="points">
      {items.map((it, i) => (
        <li key={i}>
          <Ico name="check" />
          <span>{it}</span>
        </li>
      ))}
    </ul>
  )
}

/** One landing image: a real output, sized up front (no layout shift) and lazy below the fold. */
function Shot({ src, alt, w, h, className, eager }: { src: string; alt: string; w: number; h: number; className?: string; eager?: boolean }) {
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      width={w}
      height={h}
      loading={eager ? undefined : "lazy"}
      decoding="async"
      style={{ aspectRatio: `${w} / ${h}` }}
    />
  )
}

interface Capability {
  href: string
  icon: LandingIcon
  title: string
  body: string
  skill?: string
}

const CAPABILITIES: Capability[] = [
  {
    href: "#diagrams",
    icon: "diagram",
    title: "Diagrams",
    body: `Mermaid, draw.io or a blank canvas: shapes placed for you, connectors routed around them. ${MERMAID_TYPE_COUNT} Mermaid types, 68 shape kinds, real cloud icons.`,
    skill: "plota-diagramming",
  },
  {
    href: "#decks",
    icon: "deck",
    title: "Presentations & PowerPoint templates",
    body: `Decks from an outline on ${LAYOUT_COUNT} layouts and ${THEME_COUNT} themes, or on your company's PowerPoint template, exported as editable .pptx.`,
    skill: "plota-presentation",
  },
  {
    href: "#charts",
    icon: "chart",
    title: "Charts",
    body: `${CHART_TYPE_COUNT} chart types with design presets, annotations and animation, as SVG, animated HTML or native PowerPoint charts.`,
    skill: "plota-charts",
  },
  {
    href: "#repos",
    icon: "repo",
    title: "Repo → architecture",
    body: "Point it at a codebase: C4, AWS, Azure and GCP with real icons, Compose, Kubernetes, ERD and flows, every element citing its file and line.",
    skill: "plota-repo-architecture",
  },
  {
    href: "#agents",
    icon: "plug",
    title: "Agent skills & MCP",
    body: `One command teaches ${SKILL_AGENT_COUNT} coding agents to use Plota; a hosted MCP connector with ${MCP_TOOL_LABEL} tools, or a local one.`,
    skill: "plota",
  },
  {
    href: "#cli",
    icon: "terminal",
    title: "Offline editor & CLI",
    body: "The editor in your browser with no account, or on your machine with no network; the plota CLI renders, checks and builds in CI.",
  },
]

export interface DashboardProps {
  figures: LandingFigures
  /** where a plate's exported SVG is served; the build writes /renders/<slug>.svg */
  plateSrc?: (p: Plate) => string
  /** where a service icon is served; the build writes /landing/aws/<slug>.svg */
  serviceSrc?: (s: ServiceIcon) => string
}

export default function Dashboard({
  figures,
  plateSrc = (p) => `/renders/${p.slug}.svg`,
  serviceSrc = (s) => `/landing/aws/${s.slug}.svg`,
}: DashboardProps) {
  const { hero, plates, services, aws } = figures
  const lines = hero.source.split("\n")
  // Fig. 1 hero, Fig. 2 MCP viewer, then the plates, then the showcases
  const figDeck = plates.length + 3
  const routeCaption = (cut: number) =>
    cut === 0 ? "no connector crosses a shape" : `${plural(cut, "connector")} cut${cut === 1 ? "s" : ""} through a shape`

  return (
    <div className="plota-landing">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <IconSprite />

      <header className="nav">
        <div className="wrap nav-row">
          <a className="brand" href="/" aria-label="Plota home">
            <Logo />
          </a>
          <nav className="nav-links" aria-label="Primary">
            {NAV_LINKS.map(([href, label]) => (
              <a href={href} key={href}>
                {label}
              </a>
            ))}
          </nav>
          <div className="nav-end">
            <button type="button" className="icon-btn theme-btn" data-theme-toggle aria-label="Colour theme: system">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <circle cx="12" cy="12" r="8.25" />
                <path className="half" d="M12 3.75a8.25 8.25 0 0 1 0 16.5z" />
              </svg>
            </button>
            <a className="btn btn-primary btn-nav" href={editorUrl}>
              Launch editor
            </a>
            <button type="button" className="icon-btn menu-btn" popoverTarget="menu" aria-label="Open menu">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M4 8h16M4 16h16" />
              </svg>
            </button>
          </div>
        </div>
        <div id="menu" className="menu" popover="auto">
          <div className="menu-head">
            <span className="mono">Menu</span>
            <button type="button" className="icon-btn" popoverTarget="menu" popoverTargetAction="hide" aria-label="Close menu">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <nav aria-label="Menu">
            {NAV_LINKS.map(([href, label], i) => (
              <a href={href} key={href}>
                <span className="mono">{String(i + 1).padStart(2, "0")}</span>
                {label}
              </a>
            ))}
          </nav>
          <a className="btn btn-primary btn-block" href={editorUrl}>
            Launch the editor <Arrow />
          </a>
        </div>
      </header>

      <main id="main">
        {/* ───────────────────────── hero */}
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-bg" aria-hidden="true">
            <i />
          </div>
          <div className="wrap">
            <p className="kicker mono">
              <span className="dot" aria-hidden="true" /> Diagrams · Presentations · Charts · for people and AI agents
            </p>
            <h1 id="hero-title">
              Diagrams, decks and charts, <em>made by you or your agent.</em>
            </h1>
            <div className="hero-foot">
              <div className="hero-copy">
                <p className="lede">
                  Plota lays out diagrams, builds slide decks on your own PowerPoint template and draws presentation-grade
                  charts. Use the editor in your browser, the offline CLI, or give your coding agent the Plota skills: every
                  result is a file you can open and edit.
                </p>
                <div className="cta-row">
                  <a className="btn btn-primary btn-lg mag" href="#agents">
                    Give your AI agent Plota skills <Arrow />
                  </a>
                  <a className="btn btn-ghost btn-lg mag" href={editorUrl}>
                    Launch the editor
                  </a>
                </div>
              </div>
              <div className="hero-install">
                <Snip
                  s={{ where: "Every coding agent on this machine", lang: "bash", text: `${NPX} skill install` }}
                  label="Install the Plota skills"
                />
                <p className="hero-note">Offline, no token, no account. Add <code>--dry-run</code> to see every file first.</p>
              </div>
            </div>
          </div>

          <div className="wrap wrap-wide">
            <figure className="plate live tilt" data-route="on" aria-labelledby="fig1-cap">
              <div className="plate-bar">
                <span className="tab mono">
                  <i aria-hidden="true" />
                  checkout.mmd
                </span>
                <span className="plate-meta mono" aria-hidden="true">
                  {plural(hero.shapes, "shape")} · {plural(hero.connectors, "connector")}
                </span>
                <button type="button" className="route-toggle" data-route-toggle aria-pressed="true">
                  <span className="sw" aria-hidden="true">
                    <Ico name="route" className="sw-ico" />
                  </span>
                  Smart Route
                  <kbd aria-hidden="true">R</kbd>
                </button>
              </div>
              <div className="plate-body">
                <div className="canvas">
                  <svg
                    className="drawing wide"
                    viewBox={`0 0 ${hero.wide.width} ${hero.wide.height}`}
                    role="img"
                    aria-label={hero.desc}
                    data-cut-on={hero.wide.cutOn}
                    data-cut-off={hero.wide.cutOff}
                    dangerouslySetInnerHTML={{ __html: hero.wide.body }}
                  />
                  <svg
                    className="drawing tall"
                    viewBox={`0 0 ${hero.tall.width} ${hero.tall.height}`}
                    role="img"
                    aria-label={hero.desc}
                    data-cut-on={hero.tall.cutOn}
                    data-cut-off={hero.tall.cutOff}
                    dangerouslySetInnerHTML={{ __html: hero.tall.body }}
                  />
                </div>
                <div className="source">
                  <p className="pane-label mono">Mermaid in</p>
                  <pre>
                    <code>
                      {lines.map((l, i) => (
                        <span className="ln" key={i}>
                          {highlight(l)}
                          {"\n"}
                        </span>
                      ))}
                    </code>
                  </pre>
                </div>
              </div>
              <figcaption id="fig1-cap">
                <span className="mono fig-no">Fig. 1</span>
                <span>
                  {lines.length} lines of Mermaid, laid out and routed by Plota when this page was built
                  <span className="only-wide"> — left to right here, top-down on a phone</span>
                  <span className="only-tall"> — top-down for this screen, left to right on a wider one</span>.{" "}
                  <b data-route-caption aria-live="polite">
                    <span className="only-wide">Smart Route on: {routeCaption(hero.wide.cutOn)}.</span>
                    <span className="only-tall">Smart Route on: {routeCaption(hero.tall.cutOn)}.</span>
                  </b>
                </span>
              </figcaption>
            </figure>
          </div>

          <div className="wrap">
            <ul className="facts" aria-label="At a glance">
              <li {...rv(0)}>
                <b>Free</b> including commercial use, no account
              </li>
              <li {...rv(1)}>
                <b data-count="">{SKILL_AGENT_COUNT}</b> coding agents, one install command
              </li>
              <li {...rv(2)}>
                <b data-count="">{LAYOUT_COUNT}</b> slide layouts, {THEME_COUNT} themes or your template
              </li>
              <li {...rv(3)}>
                <b data-count="">{CHART_TYPE_COUNT}</b> chart types, {CHART_PRESET_COUNT} design presets
              </li>
            </ul>
          </div>
        </section>

        {/* ───────────────────────── capability grid */}
        <section className="block caps" id="capabilities" aria-labelledby="caps-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">What Plota does</p>
                <h2 id="caps-title">One engine. Six ways to put it to work.</h2>
              </div>
              <p className="sec-lede">
                The editor, the CLI and the MCP server share one layout engine, so a diagram, a deck or a chart looks the
                same wherever it was made, and opens in the editor when you want to change it.
              </p>
            </header>
            <ul className="cap-grid">
              {CAPABILITIES.map((c, i) => (
                <li className="cap fx fx-ring" key={c.href} {...rv(i % 3)}>
                  <span className="glyph">
                    <Ico name={c.icon} />
                  </span>
                  <h3>
                    <a className="cap-link" href={c.href}>
                      {c.title}
                    </a>
                  </h3>
                  <p>{c.body}</p>
                  <span className="cap-foot">
                    <span className="more" aria-hidden="true">
                      See it <Arrow />
                    </span>
                    {c.skill && (
                      <a className="cap-skill mono" href={skillMd(c.skill)}>
                        skill: {c.skill}
                      </a>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ───────────────────────── get started */}
        <section className="block start" id="start" aria-labelledby="start-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">
                  <Ico name="play" /> Get started
                </p>
                <h2 id="start-title">Use Plota with your agent in one command.</h2>
              </div>
              <p className="sec-lede">
                Start with the skills. Add the MCP server when you want it, use the CLI where there is no agent, and give
                anything that reads the web <code>llms.txt</code>. Each step has a chapter in the{" "}
                <a href={docsUrl}>user guide</a>.
              </p>
            </header>
            <ol className="door-list start-list">
              {START_STEPS.map((st, i) => (
                <li className="fx" key={st.title} {...rv(i)}>
                  <span className="door-top">
                    <span className="num mono">{String(i + 1).padStart(2, "0")}</span>
                  </span>
                  <h3>{st.title}</h3>
                  <p>{st.body}</p>
                  <Snip s={{ where: st.where, lang: st.where === "Terminal" ? "bash" : "text", text: st.text }} label={st.title} />
                  <a className="more" href={`${docsUrl}/${st.doc[0]}/`}>
                    {st.doc[1]} <Arrow />
                  </a>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ───────────────────────── agents */}
        <section className="block agents" id="agents" aria-labelledby="agents-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">
                  <Ico name="sparkle" /> Agent skills · MCP · llms.txt
                </p>
                <h2 id="agents-title">Give your AI agent Plota skills.</h2>
              </div>
              <p className="sec-lede">
                One command finds the coding agents on your machine ({listOf(SKILL_AGENTS)}) and teaches each one Plota:
                offline, no token, a dry run first and a list of every file it writes. Add the hosted MCP server when you want
                it. Your agent then builds each diagram, deck or chart in one call and hands you a file you can edit.
                New: it can also draw on the canvas you have open, while you watch and edit.{" "}
                <a href="https://docs.plota.live/live-canvas/">Connect it to your canvas</a>.
              </p>
            </header>
            <div {...rv()}>
              <AgentPicker />
            </div>

            <div className="skills" {...rv()}>
              <div className="skills-head">
                <h3>{LANDING_SKILLS.length} skills, each one plain Markdown</h3>
                <p>
                  <code>skill install</code> writes the <code>plota</code> skill, which routes to the others. Read any of
                  them here, download its folder as a .zip for claude.ai or a skills folder, or read them over MCP as{" "}
                  <code>skill://</code> resources.
                </p>
              </div>
              <ul className="skill-list" aria-label="Plota agent skills">
                {LANDING_SKILLS.map((s) => (
                  <li key={s.name}>
                    <a className="skill-name mono" href={skillMd(s.name)}>
                      {s.name}
                    </a>
                    <span className="skill-what">{s.what}</span>
                    <a className="zip" href={skillZip(s.name)} aria-label={`Download the ${s.name} skill folder (.zip)`}>
                      <Ico name="download" /> .zip
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            <ul className="ag-links" aria-label="For agents" {...rv()}>
              <li>
                <a href="/llms.txt">
                  <Ico name="file" /> <b>llms.txt</b> <span>what Plota is, in one page</span>
                </a>
              </li>
              <li>
                <a href="/llms-full.txt">
                  <Ico name="braces" /> <b>llms-full.txt</b> <span>every setup, tool, skill and command</span>
                </a>
              </li>
              <li>
                <a href="/skills/index.json">
                  <Ico name="sparkle" /> <b>skills/index.json</b> <span>the skills, machine-readable</span>
                </a>
              </li>
              <li>
                <a href="/.well-known/mcp/server-card.json">
                  <Ico name="plug" /> <b>MCP server card</b> <span>endpoint, transport, auth</span>
                </a>
              </li>
            </ul>
            <div className="doc-links" {...rv()}>
              <DocLink slug="agent-skills" title="Agent skills: install, update, which skill does what" />
              <DocLink slug="mcp" title="Connect the MCP server: every agent, the tools, the viewer" />
            </div>
            <div className="agent-grid" {...rv()}>
              {/* The tool names are the server's own; the replies describe what each returns. */}
              <div className="term fx" role="group" aria-label="Example MCP tool calls">
                <div className="term-bar mono" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <span>agent → {HOSTED_MCP_URL.replace("https://", "")}</span>
                </div>
                <ol className="term-body mono">
                  <li>
                    <span className="call">render_diagram</span>({"{"} mermaid: "flowchart LR …" {"}"})
                  </li>
                  <li className="ok">SVG + editable Plota JSON · opens in the viewer</li>
                  <li>
                    <span className="call">create_presentation</span>({"{"} outline: {"{"} … {"}"} {"}"})
                  </li>
                  <li className="ok">a lint-clean deck · HTML, PPTX or editable JSON</li>
                  <li>
                    <span className="call">create_chart</span>({"{"} type: "bar", preset: "bold" {"}"})
                  </li>
                  <li className="ok">the chart, annotated · SVG or animated HTML</li>
                  <li>
                    <span className="call">create_repo_diagrams</span>({"{"} … {"}"})
                  </li>
                  <li className="ok">the whole architecture set · file:line on every element</li>
                </ol>
                <div className="term-foot mono">
                  <span>
                    {MCP_TOOL_LABEL} tools · a short tools/list · the rest by <code>search_tools</code>
                  </span>
                </div>
              </div>
              <figure className="shot fx fx-ring">
                <Shot
                  src="/landing/mcp-viewer.webp"
                  alt="The Plota MCP App viewer showing an overview page of eight sections, with a page list, zoom controls and SVG and Plota JSON downloads."
                  w={1200}
                  h={762}
                />
                <figcaption>
                  <span className="mono fig-no">Fig. 2</span>
                  The MCP App viewer with a real <code>import_mermaid_views</code> result: an overview page, then one page
                  per section.
                </figcaption>
              </figure>
            </div>
          </div>
        </section>

        {/* ───────────────────────── diagrams */}
        <section className="block mermaid" id="diagrams" aria-labelledby="mermaid-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">
                  <Ico name="diagram" /> Diagrams
                </p>
                <h2 id="mermaid-title">Paste the text. Get a diagram you can edit.</h2>
              </div>
              <p className="sec-lede">
                {MERMAID_TYPE_COUNT} Mermaid diagram types become real shapes and connectors — laid out, routed, and yours
                to move. Each plate below is the SVG export of the source under it, made by the same engine when this page
                was built. Drop one into the editor and it opens as the original document.
              </p>
            </header>
          </div>
          <div className="rail-wrap" {...rv()}>
            <ul className="rail" aria-label="Diagrams rendered from Mermaid" tabIndex={0}>
              {plates.map((p, i) => (
                <li className="spec fx fx-ring" key={p.slug} style={{ "--arc": Math.min(1.9, Math.max(0.85, p.width / p.height)).toFixed(3) } as CSSProperties}>
                  <div className="spec-head">
                    <span className="mono fig-no">Fig. {i + 3}</span>
                    <h3>{p.title}</h3>
                    <code className="kw">{p.keyword}</code>
                  </div>
                  <a className="spec-img" href={plateSrc(p)} aria-label={`Open the ${p.title.toLowerCase()} diagram as SVG`}>
                    <img src={plateSrc(p)} alt={p.alt} width={p.width} height={p.height} loading="lazy" decoding="async" />
                    {/* pointer only: the source rises over the drawing (the <details> below is the accessible copy) */}
                    <span className="peek" aria-hidden="true">
                      <span className="peek-label mono">
                        <Ico name="code" /> {p.keyword}
                      </span>
                      <span className="peek-src mono">{p.source}</span>
                    </span>
                  </a>
                  <details className="spec-src">
                    <summary>Mermaid source</summary>
                    <pre>
                      <code>{p.source}</code>
                    </pre>
                  </details>
                </li>
              ))}
            </ul>
            <div className="rail-nav" aria-hidden="true">
              <button type="button" className="icon-btn" data-rail="-1" tabIndex={-1}>
                <svg viewBox="0 0 24 24" focusable="false">
                  <path d="M15 5l-7 7 7 7" />
                </svg>
              </button>
              <button type="button" className="icon-btn" data-rail="1" tabIndex={-1}>
                <svg viewBox="0 0 24 24" focusable="false">
                  <path d="M9 5l7 7-7 7" />
                </svg>
              </button>
            </div>
          </div>
          <div className="wrap">
            <div className="types" {...rv()}>
              <p className="mono">Reads</p>
              <ul aria-label="Supported Mermaid diagram types">
                {MERMAID_TYPES.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <p className="types-note">
                Charts such as <code>gantt</code>, <code>pie</code> and <code>xychart</code> are refused by name instead of
                being drawn wrong; draw those with <a href="#charts">Plota charts</a>.
              </p>
            </div>

            <ul className="ledger" aria-label="Diagram features">
              <li className="fx" {...rv(0)}>
                <span className="num">
                  <Ico name="route" />
                  <i className="mono">A</i>
                </span>
                <h3>Smart Route</h3>
                <p>
                  Connectors go around shapes and frame titles, busy sides spread their arrows out, crossings get a visible
                  hop, and decision branches leave from the diamond’s points. <span className="nowrap">Press <kbd>R</kbd>.</span>
                </p>
              </li>
              <li className="fx" {...rv(1)}>
                <span className="num">
                  <Ico name="rows" />
                  <i className="mono">B</i>
                </span>
                <h3>Long flows that fit the page</h3>
                <p>
                  Long step-by-step processes and wide fan-outs fold into balanced, aligned rows instead of a thin strip you
                  have to zoom into, and retry loops are drawn clear of the steps around them.
                </p>
              </li>
              <li className="fx" {...rv(2)}>
                <span className="num">
                  <Ico name="stencil" />
                  <i className="mono">C</i>
                </span>
                <h3>68 shape kinds, real icons</h3>
                <p>
                  29 core kinds and 39 stencils — BPMN 2.0, UML, ERD, network, tables — plus {aws.total} official AWS
                  architecture icons. Change a shape’s kind and keep its text, size and connections.
                </p>
              </li>
              <li className="fx" {...rv(3)}>
                <span className="num">
                  <Ico name="audit" />
                  <i className="mono">D</i>
                </span>
                <h3>A critique that suggests fixes</h3>
                <p>
                  {CRITIQUE_RULE_COUNT} rules check layout, labels and structure on your device and propose fixes; applying
                  one is a single undo. {DESIGN_CHECK_COUNT} design checks flag layout and routing defects.
                </p>
              </li>
              <li className="fx" {...rv(0)}>
                <span className="num">
                  <Ico name="sync" />
                  <i className="mono">E</i>
                </span>
                <h3>Same input, same layout</h3>
                <p>
                  The layout is deterministic: the same document and the same edits give the same drawing on every run,
                  machine and agent session, so diagrams diff cleanly in review.
                </p>
              </li>
              <li className="fx" {...rv(1)}>
                <span className="num">
                  <Ico name="layers" />
                  <i className="mono">F</i>
                </span>
                <h3>Frames that keep to their members</h3>
                <p>
                  Regions, VPCs and sections are drawn around the shapes they hold, and never over a shape they do not.
                  Big diagrams split into an overview page plus one page per section.
                </p>
              </li>
              <li className="fx" {...rv(2)}>
                <span className="num">
                  <Ico name="image" />
                  <i className="mono">G</i>
                </span>
                <h3>Photos into diagrams</h3>
                <p>
                  <code>plota import-image</code> turns a whiteboard photo or a screenshot of a diagram into an editable
                  one, on your machine.
                </p>
              </li>
              <li className="fx" {...rv(3)}>
                <span className="num">
                  <Ico name="ai" />
                  <i className="mono">H</i>
                </span>
                <h3>AI only if you ask</h3>
                <p>
                  Bring a model if you want one — Ollama, an OpenAI-compatible endpoint or WebLLM in the browser. Diagram
                  data is not sent to an AI provider unless you configure one and invoke it.
                </p>
              </li>
            </ul>

            <div className="io" {...rv()}>
              <div className="io-col">
                <h3 className="mono">In</h3>
                <ul>
                  <li>
                    <Ico name="code" />
                    <em>Mermaid</em> <span>{MERMAID_TYPE_COUNT} diagram types</span>
                  </li>
                  <li>
                    <Ico name="diagram" />
                    <em>draw.io</em> <span>.drawio files</span>
                  </li>
                  <li>
                    <Ico name="paste" />
                    <em>Lucidchart</em> <span>paste, or Lucid’s HTML export</span>
                  </li>
                  <li>
                    <Ico name="code" />
                    <em>PlantUML</em> <span>a focused, well-tested subset</span>
                  </li>
                  <li>
                    <Ico name="deck" />
                    <em>PowerPoint</em> <span>.pptx / .potx templates</span>
                  </li>
                  <li>
                    <Ico name="image" />
                    <em>SVG · PNG · JPEG</em> <span>a Plota SVG reopens as its document</span>
                  </li>
                </ul>
              </div>
              <div className="io-core" aria-hidden="true">
                <i className="pulse" />
                <img src="/brand/logo-mark.svg" alt="" width="222" height="222" loading="lazy" />
              </div>
              <div className="io-col">
                <h3 className="mono">Out</h3>
                <ul>
                  <li>
                    <Ico name="vector" />
                    <em>SVG · PNG · PDF</em> <span>fonts embedded</span>
                  </li>
                  <li>
                    <Ico name="deck" />
                    <em>PowerPoint</em> <span>editable .pptx</span>
                  </li>
                  <li>
                    <Ico name="play" />
                    <em>HTML</em> <span>one offline, interactive page</span>
                  </li>
                  <li>
                    <Ico name="diagram" />
                    <em>draw.io</em> <span>.drawio</span>
                  </li>
                  <li>
                    <Ico name="code" />
                    <em>Mermaid</em> <span>back to text</span>
                  </li>
                  <li>
                    <Ico name="braces" />
                    <em>Plota JSON</em> <span>the whole multi-page document</span>
                  </li>
                </ul>
              </div>
            </div>
            <SkillLink name="plota-diagramming" />
          </div>
        </section>

        {/* ───────────────────────── presentations */}
        <section className="block show" id="decks" aria-labelledby="decks-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">
                  <Ico name="deck" /> Presentations &amp; PowerPoint templates
                </p>
                <h2 id="decks-title">An outline in. A finished deck out — on your template.</h2>
              </div>
              <p className="sec-lede">
                Write the points; Plota picks a layout for each slide, fits the text and checks every slide before it hands
                the deck over. Use one of its themes, or import your company’s PowerPoint template and build on its own
                layouts.
              </p>
            </header>
            <div className="show-grid">
              <figure className="deck-fig" {...rv()}>
                <div className="deck-main">
                  <Shot
                    src="/landing/deck-studio-chart.webp"
                    alt="A slide on the studio theme titled Partner API calls overtook mobile in May: a line chart with the API series highlighted, and an insight panel reading 4.6x API growth since January."
                    w={1280}
                    h={720}
                  />
                </div>
                <ul className="deck-thumbs" aria-label="The same deck on other themes">
                  <li>
                    <Shot
                      src="/landing/deck-midnight-cover.webp"
                      alt="The deck's cover slide on the midnight theme: Checkout got faster and cheaper to run this quarter."
                      w={720}
                      h={405}
                    />
                    <span className="mono">midnight · cover</span>
                  </li>
                  <li>
                    <Shot
                      src="/landing/deck-paper-kpis.webp"
                      alt="A results slide on the paper theme with three KPI cards: -38% p95 checkout latency, 99.97% availability, -21% cost per order."
                      w={720}
                      h={405}
                    />
                    <span className="mono">paper · kpis</span>
                  </li>
                  <li>
                    <Shot
                      src="/landing/deck-midnight-process.webp"
                      alt="A process slide on the midnight theme: three steps to one-click refunds, Event log, Refund API and Self-serve."
                      w={720}
                      h={405}
                    />
                    <span className="mono">midnight · process</span>
                  </li>
                </ul>
                <figcaption>
                  <span className="mono fig-no">Fig. {figDeck}</span>
                  <span>
                    One deck spec, built by <code>plota deck</code> on three of the {THEME_COUNT} themes. Every slide came
                    out lint-clean.
                  </span>
                </figcaption>
              </figure>
              <div className="show-side" {...rv(1)}>
                <Points
                  items={[
                    <>
                      <b>{LAYOUT_COUNT} layouts, {THEME_COUNT} themes,</b> a brand kit, and text capacities measured per layout,
                      so nothing overflows.
                    </>,
                    <>
                      <b>Any PowerPoint template, reproduced:</b> masters, layouts and embedded fonts, with a fidelity line.
                      Decks are then built on its layouts.
                    </>,
                    <>
                      <b>A template library:</b> save, version and reuse templates, or turn one into an agent skill for
                      your brand.
                    </>,
                    <>
                      <b>Editable .pptx out,</b> on the template’s own masters: native text, shapes, tables and charts.
                    </>,
                    <>
                      <b>An offline HTML deck</b> to present from, with speaker notes.
                    </>,
                    <>
                      <b>Morph transitions, a guided tour of each diagram and presenter view</b>: flows play step by step, and the .pptx keeps PowerPoint's own Morph.
                    </>,
                  ]}
                />
                <Snip
                  s={{
                    where: "Terminal",
                    lang: "bash",
                    text: `${NPX} deck outline.json \\\n  -o talk.html --theme midnight\n${NPX} template import brand.pptx \\\n  --out brand --skill\n${NPX} deck talk.json \\\n  --template brand/template.diagram.json -o talk.pptx`,
                  }}
                  label="Build a deck, import a PowerPoint template, export to PowerPoint"
                />
                <SkillLink name="plota-presentation" />
                <DocLink slug="presentations" title="Presentations" />
                <p className="fine">The skill carries 12 tested deck recipes, a storytelling guide and a review checklist.</p>
              </div>
            </div>
          </div>
        </section>

        {/* ───────────────────────── charts */}
        <section className="block show" id="charts" aria-labelledby="charts-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">
                  <Ico name="chart" /> Charts
                </p>
                <h2 id="charts-title">Charts that say what the data means.</h2>
              </div>
              <p className="sec-lede">
                {CHART_TYPE_COUNT} types, from bar and line to sankey, slope, bullet and KPI tiles. Put the insight in the
                title, highlight what matters, pin the peak, and let it animate in — from a CSV file, a short spec or one
                agent call.
              </p>
            </header>
            <figure className="chart-fig" {...rv()}>
                <ul className="chart-grid" aria-label={`One chart per design preset (${CHART_PRESETS.join(", ")})`}>
                  <li>
                    <Shot
                      src="/landing/chart-bold.webp"
                      alt="A bar chart titled Q4 was the best quarter yet: quarterly revenue in $M with Q4 highlighted in colour, the others muted, and a Peak 97 $M marker."
                      w={960}
                      h={612}
                    />
                    <span className="preset mono">bold · bar · highlight + peak</span>
                  </li>
                  <li>
                    <Shot
                      src="/landing/chart-editorial.webp"
                      alt="A line chart titled API calls overtook mobile in May: web, mobile and API series with API highlighted and labelled at the line ends."
                      w={960}
                      h={612}
                    />
                    <span className="preset mono">editorial · line · end labels</span>
                  </li>
                  <li>
                    <Shot
                      src="/landing/chart-minimal.webp"
                      alt="A slope chart titled Incident hours fell in three teams, comparing 2025 and 2026 per team with Mobile and Platform highlighted."
                      w={960}
                      h={612}
                    />
                    <span className="preset mono">minimal · slope</span>
                  </li>
                  <li>
                    <Shot
                      src="/landing/chart-clean.webp"
                      alt="A funnel chart titled Onboarding funnel: 12,400 visited, 5,200 signed up, 3,100 activated, 1,450 paid, with the share of each step."
                      w={960}
                      h={612}
                    />
                    <span className="preset mono">clean · funnel</span>
                  </li>
                </ul>
                <figcaption>
                  <span className="mono fig-no">Fig. {figDeck + 1}</span>
                  <span>
                    Four charts from <code>plota chart</code>, one per design preset, exactly as exported.
                  </span>
                </figcaption>
              </figure>
            <div className="show-grid repo-grid">
              <div {...rv()}>
                <Points
                  items={[
                    <>
                      <b>{CHART_PRESET_COUNT} design presets</b> — {listOf(CHART_PRESETS)} — over the theme or your brand
                      colours, and they read on dark themes too.
                    </>,
                    <>
                      <b>Annotations:</b> target lines, max / min / average markers, highlights and callouts.
                    </>,
                    <>
                      <b>Animation:</b> bars grow, lines draw, slices sweep; a story reveals one series or point per click.
                    </>,
                    <>
                      <b>Everywhere:</b> SVG, PNG or an animated HTML page; inside diagrams and slides; native, editable
                      charts in PowerPoint. In the editor, the Charts gallery inserts one and the Inspector edits it.
                    </>,
                  ]}
                />
              </div>
              <div className="show-side" {...rv(1)}>
                <Snip
                  s={{
                    where: "Terminal",
                    lang: "bash",
                    text: `${NPX} chart revenue.csv \\\n  --preset bold --highlight Q4 --mark max -o revenue.svg\n${NPX} chart traffic.csv --type line \\\n  --preset editorial --story series -o story.html`,
                  }}
                  label="Draw a chart with a preset, and an animated story"
                />
                <SkillLink name="plota-charts" />
                <DocLink slug="charts" title="Data charts" />
              </div>
            </div>
          </div>
        </section>

        {/* ───────────────────────── repo → architecture */}
        <section className="block show" id="repos" aria-labelledby="repos-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">
                  <Ico name="repo" /> Repo → architecture
                </p>
                <h2 id="repos-title">Your repository, drawn from its own code.</h2>
              </div>
              <p className="sec-lede">
                <code>plota analyze</code> reads manifests, infrastructure as code, Compose and Kubernetes files, CI
                workflows, schemas and routes, and draws the diagrams a codebase implies. Every shape and connector cites the
                file and line it came from. The command uploads nothing; an agent you ask to run it sees what it prints.
              </p>
            </header>
            <figure className="repo-fig shot" {...rv()}>
              <a className="repo-open" href="/landing/repo-aws.webp" aria-label="Open the AWS architecture diagram full size">
              <Shot
                src="/landing/repo-aws.webp"
                alt="An AWS architecture diagram drawn from a Terraform project: users reach a CloudFront site CDN and an HTTP API; a Create order Lambda in a VPC private subnet writes to a DynamoDB orders table and publishes to an SQS queue, which invokes a Send receipt Lambda that writes to an S3 receipts bucket. Numbered notes cite the Terraform file and line of each resource."
                w={1800}
                h={1186}
              />
              </a>
              <figcaption>
                <span className="mono fig-no">Fig. {figDeck + 2}</span>
                <span>
                  <code>plota analyze</code> on a sample Terraform project: real AWS icons, region and VPC frames, and an{" "}
                  <code>Evidence: infra/main.tf:59</code> line in every note.
                </span>
              </figcaption>
            </figure>
            <div className="show-grid repo-grid">
              <div {...rv()}>
                <Points
                  items={[
                    <>
                      <b>Cloud with real icons</b> — AWS, Azure and GCP from Terraform, CDK, CloudFormation / SAM, Serverless,
                      Pulumi, Bicep and ARM.
                    </>,
                    <>
                      <b>The whole set:</b> C4 context, Docker Compose, Kubernetes, CI, an ERD from SQL or ORM models, request
                      flows, sequences and module dependencies.
                    </>,
                    <>
                      <b>Kept in sync:</b> deterministic, no network and no model, so a CI job can redraw the diagrams on every
                      pull request and a diff means the architecture changed.
                    </>,
                  ]}
                />
              </div>
              <div className="show-side" {...rv(1)}>
                <Snip
                  s={{
                    where: "Terminal (in your repository)",
                    lang: "bash",
                    text: `${NPX} analyze . \\\n  -o docs/architecture --format svg,png\n${NPX} analyze . --kinds cloud,erd --json`,
                  }}
                  label="Draw a repository's architecture diagrams"
                />
                <p className="fine">
                  Over MCP: <code>create_repo_diagrams</code>, or <code>analyze_repository</code> on a local server.
                </p>
                <SkillLink name="plota-repo-architecture" />
                <SkillLink name="plota-aws-architecture-export" />
                <DocLink slug="repo-architecture" title="Repository to architecture diagrams" />
              </div>
            </div>
            <div className="shelf" {...rv()}>
              <div className="shelf-head">
                <p className="eyebrow mono">
                  <Ico name="globe" /> Real service icons
                </p>
                <p>
                  {aws.total} official AWS Architecture Icons ship with the editor — {aws.services} services, plus their
                  resources and groups. Ask for one by name, in the editor or from an agent, and the architecture diagram
                  carries the real mark.
                </p>
              </div>
              <ul className="tiles" aria-label="Some of the bundled AWS service icons">
                {services.map((sv, i) => (
                  <li key={sv.slug} style={{ "--d": i } as CSSProperties}>
                    <img src={serviceSrc(sv)} alt="" width="48" height="48" loading="lazy" decoding="async" />
                    <b>{sv.short}</b>
                    <code>{sv.word}</code>
                  </li>
                ))}
              </ul>
              <p className="fine tm">
                AWS service icons are AWS’s own artwork, unaltered. AWS and the service names are trademarks of
                Amazon.com, Inc. or its affiliates.
              </p>
            </div>
          </div>
        </section>

        {/* ───────────────────────── editor & CLI */}
        <section className="block doors" id="cli" aria-labelledby="doors-title">
          <div className="wrap">
            <header className="sec-head split" {...rv()}>
              <div>
                <p className="eyebrow mono">
                  <Ico name="terminal" /> Offline editor &amp; CLI
                </p>
                <h2 id="doors-title">Draw it, script it, or let an agent ask for it.</h2>
              </div>
              <p className="sec-lede">
                The same engine behind three doors. None of them needs an account, and two of them need no network at all.
              </p>
            </header>
            <ol className="door-list">
              <li className="fx" {...rv(0)}>
                <span className="door-top">
                  <span className="glyph">
                    <Ico name="cursor" />
                  </span>
                  <span className="num mono">01</span>
                </span>
                <h3>The editor</h3>
                <p>
                  A full canvas at editor.plota.live: 68 shape kinds, icons, numbered notes, charts, slides, a command
                  palette and a shortcut for everything. Saves in your browser; <code>plota editor</code> runs it offline.
                </p>
                <a className="more" href={editorUrl}>
                  Open the editor <Arrow />
                </a>
              </li>
              <li className="fx" {...rv(1)}>
                <span className="door-top">
                  <span className="glyph">
                    <Ico name="terminal" />
                  </span>
                  <span className="num mono">02</span>
                </span>
                <h3>
                  The <code>plota</code> CLI
                </h3>
                <p>
                  <code>render</code>, <code>critique</code>, <code>deck</code>, <code>chart</code>, <code>template</code>,{" "}
                  <code>analyze</code>, <code>import-image</code>, <code>editor</code>, <code>skill</code> and{" "}
                  <code>mcp</code>. Node.js 20+, nothing uploaded; <code>critique</code> can fail a CI build.
                </p>
                <a className="more" href={`${docsUrl}/cli/`}>
                  Every command <Arrow />
                </a>
              </li>
              <li className="fx" {...rv(2)}>
                <span className="door-top">
                  <span className="glyph">
                    <Ico name="plug" />
                  </span>
                  <span className="num mono">03</span>
                </span>
                <h3>The MCP server</h3>
                <p>
                  One URL gives any MCP client {MCP_TOOL_LABEL} tools, with an interactive viewer where the host supports
                  MCP Apps. Or run it on your machine over stdio.
                </p>
                <a className="more" href="#agents">
                  Connect your agent <Arrow />
                </a>
              </li>
            </ol>
            <div className="cli-snips" {...rv()}>
              <Snip
                s={{
                  where: "Render and check",
                  lang: "bash",
                  text: `${NPX} render flow.mmd -o flow.html\n${NPX} critique flow.mmd --max-score 1`,
                }}
                label="Render a diagram and check it"
              />
              <Snip
                s={{
                  where: "The editor, offline",
                  lang: "bash",
                  text: `${NPX} editor flow.mmd\n${NPX} editor -o plota.html`,
                }}
                label="Run the editor offline"
              />
            </div>
          </div>
        </section>

        {/* ───────────────────────── faq */}
        <section className="block faq-sec" id="faq" aria-labelledby="faq-title">
          <div className="wrap faq-grid">
            <header className="sec-head" {...rv()}>
              <p className="eyebrow mono">Questions</p>
              <h2 id="faq-title">Frequently asked questions</h2>
            </header>
            <div className="faq" {...rv()}>
              {FAQS.map(({ q, a }, i) => (
                <details key={q}>
                  <summary>
                    <span className="q-ico">
                      <Ico name={FAQ_ICONS[i] ?? "info"} />
                    </span>
                    <h3>{q}</h3>
                    <span className="plus" aria-hidden="true" />
                  </summary>
                  <p>{a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="final" aria-labelledby="final-title">
          <div className="wrap">
            <h2 id="final-title" {...rv()}>
              Draw less. <em>Explain more.</em>
            </h2>
            <div className="cta-row" {...rv(1)}>
              <a className="btn btn-primary btn-lg mag" href="#agents">
                Give your AI agent Plota skills <Arrow />
              </a>
              <a className="btn btn-ghost btn-lg mag" href={editorUrl}>
                Launch the editor
              </a>
            </div>
            <p className="fine">
              Free and open source under the <a href="/license.txt">AGPL-3.0</a>, including commercial use. Diagrams saved in
              browser storage are removed when site data is cleared — export Plota JSON for a portable backup.
            </p>
            <p className="fine">
              Plota is made by one person. If it saves you time, you can{" "}
              <a href={sponsorUrl}>sponsor it on GitHub</a>.
            </p>
          </div>
        </section>
      </main>

      <footer className="foot">
        <div className="wrap foot-row">
          <a className="brand" href="/" aria-label="Plota home">
            <Logo />
          </a>
          <nav aria-label="Footer">
            <a href={editorUrl}>Editor</a>
            <a href={docsUrl}>Docs</a>
            <a href={`${docsUrl}/presentations/`}>Presentations guide</a>
            <a href={`${docsUrl}/charts/`}>Charts guide</a>
            <a href={`${docsUrl}/agent-skills/`}>Agent skills</a>
            <a href="/llms.txt">llms.txt</a>
            <a href="/llms-full.txt">llms-full.txt</a>
            <a href={`${docsUrl}/known-limitations/`}>Known limitations</a>
            <a href="/license.txt">Licence</a>
            <a href={sponsorUrl}>Sponsor</a>
          </nav>
          <p className="mono copy">© 2026 Plota</p>
        </div>
      </footer>
    </div>
  )
}
