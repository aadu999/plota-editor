/**
 * The diagrams on plota.live, drawn by the app's own engine (LANDING-V4).
 *
 * Nothing here is a hand-made picture: each figure is a Mermaid source run
 * through `compile` and `docToSvg`, the same calls the editor's import and
 * export and the `plota` CLI make. The build (scripts/prerender-landing.mjs)
 * calls `buildFigures()` once, in Node, so the page ships the result as static
 * markup — the hero inline, the specimen plates as the exported .svg files.
 *
 *   - hero: one flowchart, laid out twice (left-to-right for wide screens,
 *     top-down for phones) and rendered with Smart Route on and off. The page
 *     restyles it for its own light and dark themes and animates it; the
 *     geometry (every shape box, every connector path, every label position)
 *     is the engine's, unchanged.
 *   - plates: the export exactly as the editor would save it (fonts embedded,
 *     "Made with Plota" mark, the editable document in <metadata>), so a
 *     visitor can open one and drop it back into the editor.
 *
 * Counts quoted on the page (shapes, connectors, connectors through a shape)
 * are measured from these results, never typed.
 */
import { compile } from "../layout/compiler/index"
import { docToSvg } from "../io/exportSvg"
import { AWS_CORE_ART } from "../assets/icons/awsCoreArt"
import { AWS_ICONS } from "../assets/icons/awsIndex"

type Dir = "LR" | "TD"

export interface HeroLayout {
  /** the SVG's own attributes */
  width: number
  height: number
  /** inner markup: edges (on + off), nodes, labels, travelling dots */
  body: string
  /** connectors that cross a shape they do not connect, Smart Route on / off */
  cutOn: number
  cutOff: number
}

export interface HeroFigure {
  source: string
  /** the engine's own one-line description of the result (its SVG <desc>) */
  desc: string
  shapes: number
  connectors: number
  wide: HeroLayout
  tall: HeroLayout
}

export interface Plate {
  slug: string
  /** what the visitor reads as the plate's name */
  title: string
  /** the Mermaid keyword the source starts with */
  keyword: string
  source: string
  /** the complete exported SVG file */
  svg: string
  width: number
  height: number
  /** the engine's <desc> */
  alt: string
}

/** One of the official AWS service icons the editor ships, as its own file. */
export interface ServiceIcon {
  slug: string
  /** the service's name, as the icon package spells it */
  name: string
  /** the short caption the editor's icon panel shows */
  short: string
  /** the `[icon: …]` word that draws it */
  word: string
  /** the artwork, unaltered (AWS Architecture Icons) */
  svg: string
}

export interface LandingFigures {
  hero: HeroFigure
  plates: Plate[]
  services: ServiceIcon[]
  /** AWS icons bundled with the editor: all of them, and the service icons among them */
  aws: { total: number; services: number }
}

/** The service icons shown on the page (keys of the AWS icon package). */
const SERVICE_KEYS = [
  "svc/Amazon-API-Gateway",
  "svc/AWS-Lambda",
  "svc/Amazon-DynamoDB",
  "svc/Amazon-Simple-Storage-Service",
  "svc/Amazon-Simple-Queue-Service",
  "svc/Amazon-CloudFront",
  "svc/Amazon-Cognito",
  "svc/Amazon-EventBridge",
]

export const HERO_SOURCE = `flowchart LR
  user([Customer]) --> web[Web app]
  web --> api{API gateway}
  api -->|token| auth[Auth service]
  api -->|order| orders[Orders service]
  auth --> db[(Postgres)]
  orders --> db
  orders -.-> q[Event queue]
  q -.-> worker[Fulfilment worker]
  worker --> db
  worker --> done([Shipped])
  auth -.->|audit| q`

const PLATES: Omit<Plate, "svg" | "width" | "height" | "alt" | "keyword">[] = [
  {
    slug: "c4-context",
    title: "C4 context",
    source: `C4Context
  title Checkout system
  Person(shopper, "Shopper", "Buys things online")
  System(shop, "Web shop", "Takes orders")
  System_Ext(pay, "Payment provider", "Card payments")
  System_Ext(mail, "Email service", "Receipts")
  Rel(shopper, shop, "Places orders")
  Rel(shop, pay, "Charges card")
  Rel(shop, mail, "Sends receipt")`,
  },
  {
    slug: "cloud-architecture",
    title: "Architecture",
    source: `architecture-beta
  group vpc(cloud)[Production VPC]
  service gw(internet)[API Gateway]
  service fn(server)[Lambda] in vpc
  service tbl(database)[DynamoDB] in vpc
  service bucket(disk)[S3 bucket] in vpc
  service q(server)[SQS queue] in vpc
  gw:R --> L:fn
  fn:R --> L:tbl
  fn:B --> T:bucket
  fn:T --> B:q`,
  },
  {
    slug: "order-er",
    title: "Entity relationship",
    source: `erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ LINE_ITEM : contains
  PRODUCT ||--o{ LINE_ITEM : "ordered as"
  CUSTOMER }o--o{ ADDRESS : "ships to"`,
  },
  {
    slug: "publish-state",
    title: "State machine",
    source: `stateDiagram-v2
  [*] --> Draft
  Draft --> Review: submit
  Review --> Draft: changes requested
  Review --> Approved: approve
  Approved --> Published: publish
  Published --> Archived: retire
  Archived --> [*]`,
  },
  {
    slug: "agent-sequence",
    title: "Sequence",
    source: `sequenceDiagram
  participant U as User
  participant A as Agent
  participant P as Plota MCP
  U->>A: Draw our checkout flow
  A->>P: render_diagram(mermaid)
  P-->>A: SVG + editable Plota JSON
  A-->>U: Here is the diagram
  U->>A: Make the retry path red
  A->>P: edit + review_diagram
  P-->>A: Updated SVG`,
  },
]

interface Box { x: number; y: number; w: number; h: number }
// The compiled document, read loosely: only ids, boxes and endpoints are used here.
interface LooseDoc {
  width: number
  height: number
  nodes: Record<string, Box & { kind?: string }>
  edges: Record<string, { from?: { node?: string }; to?: { node?: string } }>
}

function compileDoc(source: string, direction?: Dir): LooseDoc {
  const res = compile({ format: "mermaid", source, direction })
  if (!res.ok || !res.doc) {
    const why = res.diagnostics.map((d) => d.message).join("; ")
    throw new Error(`landing figure failed to compile: ${why}`)
  }
  return res.doc as unknown as LooseDoc
}

const svgOf = (doc: LooseDoc, o: Parameters<typeof docToSvg>[1]): string =>
  docToSvg(doc as unknown as Parameters<typeof docToSvg>[0], o)

/** Points of an exported connector path (M/L/Q/H/V, absolute), corners kept. */
function pathPoints(d: string): [number, number][] {
  const pts: [number, number][] = []
  const re = /([MLQHV])\s*([^MLQHV]*)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(d))) {
    const nums = (m[2].match(/-?\d*\.?\d+(?:e-?\d+)?/gi) ?? []).map(Number)
    const last = pts[pts.length - 1] ?? [0, 0]
    if (m[1] === "H") pts.push([nums[0], last[1]])
    else if (m[1] === "V") pts.push([last[0], nums[0]])
    else if (m[1] === "Q") pts.push([nums[2], nums[3]])
    else pts.push([nums[0], nums[1]])
  }
  return pts
}

/** Does the segment a→b enter the box (shrunk by `inset`)? Liang–Barsky clip. */
function segmentHitsBox(a: [number, number], b: [number, number], r: Box, inset = 3): boolean {
  const x0 = r.x + inset, y0 = r.y + inset, x1 = r.x + r.w - inset, y1 = r.y + r.h - inset
  const dx = b[0] - a[0], dy = b[1] - a[1]
  let t0 = 0, t1 = 1
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0
    const t = q / p
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t }
    else { if (t < t0) return false; if (t < t1) t1 = t }
    return true
  }
  return clip(-dx, a[0] - x0) && clip(dx, x1 - a[0]) && clip(-dy, a[1] - y0) && clip(dy, y1 - a[1]) && t1 - t0 > 1e-6
}

interface EdgePath { id: string; d: string; cls: string }

const EDGE_RE = /<g data-edge-id="([^"]+)"><path d="([^"]+)" class="(e-[\w-]+)"[^>]*\/><\/g>/g

function edgePaths(svg: string): EdgePath[] {
  return [...svg.matchAll(EDGE_RE)].map((m) => ({ id: m[1], d: m[2], cls: m[3] }))
}

/** Connectors whose path enters a shape other than its own two ends. */
function cuttingEdges(doc: LooseDoc, edges: EdgePath[]): Set<string> {
  const cut = new Set<string>()
  for (const e of edges) {
    const ends = new Set([doc.edges[e.id]?.from?.node, doc.edges[e.id]?.to?.node])
    const pts = pathPoints(e.d)
    for (const [id, box] of Object.entries(doc.nodes)) {
      if (ends.has(id)) continue
      if (pts.some((p, i) => i > 0 && segmentHitsBox(pts[i - 1], p, box))) { cut.add(e.id); break }
    }
  }
  return cut
}

/**
 * The hero layout's markup: the engine's shapes and paths, with its paint
 * (inline fills, the export's <style>) taken off so the page's own CSS can
 * theme them — `n-<kind>` / `e-<style>` classes are kept for that.
 */
export function heroLayout(direction: Dir, prefix: string, source = HERO_SOURCE): { layout: HeroLayout; doc: LooseDoc; on: string } {
  const doc = compileDoc(source, direction)
  const on = svgOf(doc, { embedFonts: false, watermark: false, smartRoute: true })
  const off = svgOf(doc, { embedFonts: false, watermark: false, smartRoute: false })
  const onEdges = edgePaths(on)
  const offEdges = edgePaths(off)
  if (onEdges.length !== Object.keys(doc.edges).length) throw new Error("hero: could not read every connector from the export")
  const cutOn = cuttingEdges(doc, onEdges)
  const cutOff = cuttingEdges(doc, offEdges)

  const nodes = [...on.matchAll(/<g data-node-id="([^"]+)" data-kind="([^"]+)">([\s\S]*?<\/text>)<\/g>/g)]
  if (nodes.length !== Object.keys(doc.nodes).length) throw new Error("hero: could not read every shape from the export")
  const nodeMarkup = nodes.map((m, i) => {
    const inner = m[3]
      .replace(/ color="[^"]*"/g, "")
      .replace(/ style="fill:none"/g, ' fill="none"')
      .replace(/style="font-family:[^;]*;/g, 'style="')
      .replace(/;fill:#[0-9A-Fa-f]{3,8}"/g, '"')
    return `<g class="nd k-${m[2]}" style="--i:${i}">${inner}</g>`
  }).join("")

  const marker = `url(#${prefix}-ah)`
  const dashed = (cls: string): boolean => cls === "e-retry" || cls === "e-async" || cls === "e-return"
  const onMarkup = onEdges.map((e, i) =>
    `<path class="ed ${e.cls}${dashed(e.cls) ? " dash" : ""}" d="${e.d}"${dashed(e.cls) ? "" : ' pathLength="1"'} style="--i:${i}" marker-end="${marker}"/>`,
  ).join("")
  const offMarkup = offEdges.map((e) =>
    `<path class="ed-off ${e.cls}${cutOff.has(e.id) ? " cut" : ""}" d="${e.d}" marker-end="url(#${prefix}-${cutOff.has(e.id) ? "aw" : "ah"})"/>`,
  ).join("")
  const labels = [...on.matchAll(/<g data-edge-label="[^"]+">([\s\S]*?<\/text>)<\/g>/g)]
    .map((m) => `<g class="el">${m[1]}</g>`).join("")
  // a dot travels each solid connector once the drawing is in (SMIL, so it
  // needs no script; hidden under reduced motion by the stylesheet)
  const dots = onEdges.filter((e) => !dashed(e.cls)).map((e, i) => {
    const pts = pathPoints(e.d)
    let len = 0
    for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])
    const dur = Math.max(1.2, len / 110).toFixed(2)
    // three trips, then the dot fades out: the drawing settles instead of
    // asking the page to repaint for as long as it is open
    const life = (3 * Number(dur)).toFixed(2)
    return `<circle class="pkt" r="3.2" style="--i:${i};--life:${life}s"><animateMotion begin="${(2 + i * 0.12).toFixed(2)}s" dur="${dur}s" repeatCount="3" fill="freeze" path="${e.d}"/></circle>`
  }).join("")

  const defs = `<defs>`
    + `<marker id="${prefix}-ah" viewBox="0 0 10 10" refX="9.6" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="mk" d="M0,1.6 L9.6,5 L0,8.4 z"/></marker>`
    + `<marker id="${prefix}-aw" viewBox="0 0 10 10" refX="9.6" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="mk-cut" d="M0,1.6 L9.6,5 L0,8.4 z"/></marker>`
    + `<linearGradient id="${prefix}-trace" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${doc.width}" y2="${doc.height}">`
    + `<stop offset="0" class="tr0"/><stop offset=".5" class="tr1"/><stop offset="1" class="tr2"/></linearGradient>`
    + `</defs>`
  const body = defs
    + `<g class="edges-off">${offMarkup}</g>`
    + `<g class="edges" style="--trace:url(#${prefix}-trace)">${onMarkup}</g>`
    + `<g class="nodes">${nodeMarkup}</g>`
    + `<g class="labels">${labels}</g>`
    + `<g class="dots">${dots}</g>`
  return { layout: { width: doc.width, height: doc.height, body, cutOn: cutOn.size, cutOff: cutOff.size }, doc, on }
}

const descOf = (svg: string): string => {
  const m = /<desc[^>]*>([\s\S]*?)<\/desc>/.exec(svg)
  return m ? m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"') : ""
}

let cached: LandingFigures | null = null

export function buildFigures(): LandingFigures {
  if (cached) return cached
  const wide = heroLayout("LR", "hw")
  const tall = heroLayout("TD", "ht")
  const hero: HeroFigure = {
    source: HERO_SOURCE,
    desc: descOf(wide.on),
    shapes: Object.keys(wide.doc.nodes).length,
    connectors: Object.keys(wide.doc.edges).length,
    wide: wide.layout,
    tall: tall.layout,
  }
  const plates: Plate[] = PLATES.map((p) => {
    const doc = compileDoc(p.source)
    // exactly what Export → SVG writes (fonts embedded, default mark)
    const svg = svgOf(doc, { embedFonts: true })
    return { ...p, keyword: p.source.split(/\s/, 1)[0], svg, width: doc.width, height: doc.height, alt: descOf(svg) }
  })
  const services: ServiceIcon[] = SERVICE_KEYS.map((key) => {
    const meta = AWS_ICONS.find((i) => i.key === key)
    const svg = AWS_CORE_ART[key]
    if (!meta || !svg) throw new Error(`landing: no bundled AWS icon ${key}`)
    return { slug: key.slice(4).toLowerCase(), name: meta.name, short: meta.short, word: meta.word, svg }
  })
  const aws = { total: AWS_ICONS.length, services: AWS_ICONS.filter((i) => i.kind === "service").length }
  cached = { hero, plates, services, aws }
  return cached
}

