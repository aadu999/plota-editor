/**
 * Facts the landing page (src/Dashboard.tsx) states in more than one place —
 * the visible page and the JSON-LD the build writes into its HTML
 * (scripts/prerender-landing.mjs). One list, so the structured data can never
 * say something the page does not.
 *
 * Every answer here is checked against the product as it is today; keep it
 * that way (no numbers that are not measured or counted from the code).
 */

import { AGENT_SETUPS } from "./agents/setup.ts"
import { CHART_PRESETS, CHART_TYPES } from "./chart/types.ts"
import { LAYOUT_NAMES } from "./present/layouts.ts"
import { THEME_IDS } from "./present/themes.ts"

/**
 * The Mermaid diagram types the app reads into editable diagrams: the set the
 * conformance harness checks (PROGRESS.md CONFORMANCE-1; SUPPORTED_TYPES in
 * src/io/mermaidTypes.ts). Charts (gantt, pie, quadrantChart, xychart,
 * sankey, …) are recognised and refused by name, so they are not listed — the
 * page once claimed 22 "dialects compiled natively", five of which the app
 * refuses.
 */
export const MERMAID_TYPES: readonly string[] = [
  "flowchart / graph",
  "sequenceDiagram",
  "classDiagram",
  "stateDiagram-v2",
  "erDiagram",
  "C4 (Context … Deployment)",
  "architecture-beta",
  "block-beta",
  "gitGraph",
  "mindmap",
  "timeline",
  "journey",
  "requirementDiagram",
]

/** Counted from the code, never typed: what the page and its JSON-LD quote. */
export const CHART_TYPE_COUNT = CHART_TYPES.length
export const CHART_PRESET_COUNT = CHART_PRESETS.length
export const LAYOUT_COUNT = LAYOUT_NAMES.length
export const THEME_COUNT = THEME_IDS.length

/**
 * How the page names an agent where its setup label (src/agents/setup.ts) is
 * not the name people now know it by. The setup table, the CLI and llms.txt
 * keep the setup label (it is what `--agent` takes).
 */
const AGENT_DISPLAY: Record<string, string> = {
  cursor: "Grok Build (formerly Cursor)",
}
export const agentName = (id: string, label: string): string => AGENT_DISPLAY[id] ?? label

/**
 * The coding agents `plota skill install` writes a skill for (those with a
 * skills folder in src/agents/setup.ts), by the names the page uses.
 */
export const SKILL_AGENTS: readonly string[] = AGENT_SETUPS
  .filter((a) => a.skills)
  .map((a) => agentName(a.id, a.label).replace(/ \(VS Code, CLI\)$/, "").replace(/^Codex CLI$/, "Codex"))
export const SKILL_AGENT_COUNT = SKILL_AGENTS.length

/** "a, b and c" */
export const listOf = (xs: readonly string[]): string =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`

export interface LandingSkill {
  /** the skill's name: /skills/<name>.md and /skills/<name>.zip (src/agentDocs.ts) */
  name: string
  /** what it is for, in a few words */
  what: string
  /** the section of this page that shows it */
  anchor: string
}

/**
 * The published agent skills, in the order the page shows them. The build
 * (scripts/prerender-landing.mjs) fails when a skill it publishes is missing
 * here, or one listed here is not published.
 */
export const LANDING_SKILLS: readonly LandingSkill[] = [
  { name: "plota", what: "The router: when to use Plota, and which skill or command fits", anchor: "#agents" },
  { name: "plota-diagramming", what: "Mermaid, flowcharts, sequence, ERD, C4 and more, each in one call", anchor: "#diagrams" },
  { name: "plota-aws-architecture-export", what: "AWS, Azure or GCP architecture with real icons, notes and badges", anchor: "#repos" },
  { name: "plota-presentation", what: "Storyline, layouts, themes, your template, and 12 tested deck recipes", anchor: "#decks" },
  { name: "plota-charts", what: `${CHART_TYPE_COUNT} chart types, presets, annotations and animation`, anchor: "#charts" },
  { name: "plota-repo-architecture", what: "A whole repository into its evidence-cited diagram set", anchor: "#repos" },
  { name: "plota-vision-import", what: "Photos and screenshots of diagrams into editable ones", anchor: "#diagrams" },
]

export interface Faq {
  q: string
  a: string
}

export const FAQS: readonly Faq[] = [
  {
    q: "What is Plota?",
    a:
      "Plota makes diagrams, slide decks and data charts, for people and for AI agents. It is a free editor in your " +
      "browser at editor.plota.live that lays out shapes and routes connectors around them; the same engine runs as " +
      "the offline plota command-line tool (npx -y @plota/cli) and as an MCP server, and it ships agent skills that " +
      "teach coding agents to use it. Every result is a file you can open and edit: SVG, PNG, PDF, HTML, PowerPoint " +
      "or Plota JSON.",
  },
  {
    q: "Is Plota free? What is the licence?",
    a:
      "Yes. The editor needs no account, and Plota is open source under the AGPL-3.0: use it at work and in commercial " +
      "projects, in CI and with coding agents. What you make with Plota is yours. If you change Plota and distribute " +
      "it, or run your changed version as a service for others, you must offer them its source under the same " +
      "licence. The full text is at plota.live/license.txt.",
  },
  {
    q: "Which AI agents does Plota work with?",
    a:
      `The Plota skills install into ${listOf(SKILL_AGENTS)}, and into any agent that reads AGENTS.md. ` +
      "Claude Desktop and claude.ai use the hosted MCP connector, which serves the same skills. Any MCP client can " +
      "connect to https://mcp.plota.live/mcp, or run the server on your machine over stdio; agents without MCP use " +
      "the CLI. plota.live/llms.txt and plota.live/llms-full.txt describe all of it for agents.",
  },
  {
    q: "How do I give my AI agent the Plota skills?",
    a:
      "Run npx -y @plota/cli skill install. It finds the coding agents on your machine and installs the Plota skill " +
      "into each one; it works offline, needs no token, and --dry-run lists every file first. Add --mcp to also " +
      "write the hosted MCP server into each agent's config. Each skill is also published as Markdown and as a .zip " +
      "folder at plota.live/skills/.",
  },
  {
    q: "Does Plota work offline?",
    a:
      "Yes. The plota CLI renders diagrams, builds decks and charts, imports PowerPoint templates and analyses " +
      "repositories in Node.js 20+ with no network, and plota editor serves the whole editor on 127.0.0.1 or writes " +
      "it as one HTML file that opens from disk. Only the hosted MCP server needs a connection.",
  },
  {
    q: "Does Plota work with PowerPoint?",
    a:
      "Yes, both ways. plota template import reproduces a .pptx or .potx template, with its masters, layouts and " +
      "embedded fonts, and decks are then built on its layouts; templates can be saved in a library, versioned and " +
      "turned into an agent skill. Decks export to editable PowerPoint on the template's own masters, with native " +
      `text, shapes, tables and charts. Without a template there are ${LAYOUT_COUNT} slide layouts and ${THEME_COUNT} themes, ` +
      "and an outline is enough to start.",
  },
  {
    q: "What charts can Plota draw?",
    a:
      `${CHART_TYPE_COUNT} types, from bar, line and pie to sankey, waterfall, slope, bullet and KPI tiles, from CSV or a ` +
      `short spec. ${CHART_PRESET_COUNT} design presets (clean, bold, editorial, minimal), annotations such as a target ` +
      "line, a peak marker, highlights and callouts, and animation that can reveal a story step by step. Charts " +
      "export as SVG, PNG or an animated HTML page, sit inside diagrams and slides, and become native, editable " +
      "charts in PowerPoint.",
  },
  {
    q: "Can Plota diagram my code repository?",
    a:
      "Yes. plota analyze reads a repository and draws its architecture: a C4 context view; AWS, Azure or GCP with " +
      "real service icons from Terraform, CDK, CloudFormation/SAM, Serverless, Pulumi, Bicep or ARM; Docker Compose, " +
      "Kubernetes, CI, an ERD, request flows, sequences and module dependencies. Every shape and connector cites the " +
      "file and line it came from, and the analysis is deterministic, so it can regenerate the diagrams in CI.",
  },
  {
    q: "Is my data sent to a server?",
    a:
      "Not unless you choose a hosted service. The editor runs in your browser and saves in its storage; the CLI and " +
      "the local MCP server upload nothing. Diagram data goes to an AI provider only if you configure one (Ollama, an " +
      "OpenAI-compatible endpoint or WebLLM in the browser) and invoke it. The hosted MCP server processes what your " +
      "agent sends it, and its download links expire after 24 hours.",
  },
  {
    q: "Which formats can Plota import?",
    a:
      `Mermaid (${MERMAID_TYPES.length} diagram types become editable shapes and connectors), draw.io files, Lucidchart ` +
      "content, a well-tested subset of PlantUML, SVG, images and PowerPoint templates. It exports SVG, PNG, PDF, " +
      "draw.io, Mermaid, PowerPoint, HTML and Plota JSON, and an SVG exported by Plota imports back as the original " +
      "document.",
  },
]
