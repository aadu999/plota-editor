/**
 * The Plota agent skill and where each coding agent reads it from.
 * `plota skill install --agent …` writes it; `skills/plota/SKILL.md` at the
 * repository root is this same text (pinned by tests/cli.test.mjs) so
 * `npx skills add` installs exactly what the CLI would.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeFileSafely } from './mcp.ts';
import { symlinkProblem } from './safePath.ts';
import { AGENT_SETUPS } from '../agents/setup.ts';

const BODY = `# Plota: diagrams, decks and charts that come back as files

Plota draws architecture, flowchart, sequence, ERD, state, class and C4
diagrams, slide decks and data charts, and hands back files people open and
edit: a self-contained \`.html\`, \`.svg\`/\`.png\`, or an editable
\`.plota.json\`/\`.diagram.json\`.

## Pick the path

- **Plota MCP tools are connected** (\`render_diagram\`, \`create_architecture_spec\`…):
  use them, after reading the one skill below that fits. **1-call rule:** build
  each diagram in ONE call, with \`title\` and \`export:{path}\` in it. Never add
  nodes one by one, call \`search_icons\` first, pass x/y, or re-check with
  \`describe_diagram\`/\`review_diagram\`: the reply carries \`review\`, and clean or
  fair is done.
- **Several diagrams in one document:** one page each. Pass \`page:"Name"\` in every
  build call; without it a build starts a new document.
- **A diagram already exists** (a file, or one you built): edit it, never
  rebuild. \`describe_diagram\` for the ids, then one \`apply_batch\` (or
  \`run_script\`) with only the changes asked for.
- **It is open in the user's Plota editor** (\`plota-live\` tools connected): look first,
  act on what the user has selected, make one small undoable batch, and never
  replace or re-lay out their page unasked. Read \`plota-diagramming\`'s
  \`references/live-canvas.md\` first.
- **No MCP:** use the CLI. It runs offline, uploads nothing and needs no token
  (Node.js 20+). Run every command as \`npx -y @plota/cli …\`; \`--help\` after
  any command shows its options and examples.

## Specialised skills

Read only the one the task needs: \`skill://<name>\` over MCP, or
\`https://plota.live/skills/<name>.md\` (as a skill folder: \`<name>.zip\`).

| Task | Skill |
|---|---|
| Any diagram, Mermaid, check or fix one | \`plota-diagramming\` |
| AWS / Azure / GCP architecture, exported | \`plota-aws-architecture-export\` |
| Slide deck, company PowerPoint template | \`plota-presentation\` |
| Data chart (20 types, animated) | \`plota-charts\` |
| Picture of a diagram → editable | \`plota-vision-import\` |
| Codebase → architecture diagrams | \`plota-repo-architecture\` |

## CLI workflow

1. **Write Mermaid** to a \`.mmd\` file. Labels 2–6 words; tiers and boundaries
   (edge, VPC, services, data) as \`subgraph\`s; edge labels \`-->|≤14 chars|\`;
   edges in the order a request flows (that order drives the animation). Cloud
   icons come from service names (Lambda, S3, DynamoDB…). For a repository,
   start from \`npx -y @plota/cli bootstrap . -o docs/architecture.mmd\`.
2. **Render:** \`npx -y @plota/cli render docs/architecture.mmd -o docs/architecture.html\`:
   one offline page with animated request flow, zoom, guided tour, light/dark
   and SVG/PNG/JSON downloads. \`-o x.svg\` for READMEs, \`-o x.png\` (needs
   optional \`sharp\`), \`-o x.plota.json\` editable; \`--views auto --out-dir out/\`
   writes one file per page, overview first (one input at a time; several inputs
   need \`--out-dir\`).
3. **Check:** \`npx -y @plota/cli critique docs/architecture.mmd --json\` (lower is
   better). Fix crossings, overlaps or \`D7\` (empty page) by restructuring the
   Mermaid and render again. Never hand-edit coordinates or SVG.
4. **Hand back** (below).

## Clean on the first call

- **Diagrams:** about 9 boxes and 12 arrows per page read at a glance; past about
  14 services or 20 steps, split into an overview plus detail pages. A box is
  something the request or the data passes through: monitoring, secrets, IAM,
  NAT and DNS are notes on the boundary, not boxes with an arrow from every
  service. Labels 2–6 words with no word over 14 characters, edge labels ≤ 14;
  \`LR\` for pipelines and tiers, \`TD\` for decision trees; always a title.
- **Decks:** titles ≤ 70 characters; 3–5 bullets under 100; 3, 4, 6 or 8 cards;
  3–5 KPIs with values ≤ 7 characters and a note on every tile or none; tables
  ≤ 8 rows × 6 columns; ≤ 12 nodes on a diagram slide.
- **Charts:** one message; ≤ 12 bars, ≤ 6 slices, ≤ 4 lines; category names
  ≤ 20 characters; \`--unit\` a symbol (\`%\`, \`ms\`, \`$M\`): it prints on every tick.
- **Before handing back:** the deck lint at 0 errors and 0 warnings and
  \`critique --json\` (or the MCP \`review\`) clean or fair; fix by cutting,
  splitting or restructuring the source, never by coordinates; then look at the
  rendered output once (lint checks text, not lines through boxes or chart labels).

## Hand back

- Name each file you wrote with one line on how to open it; over hosted MCP give
  \`export.downloadUrl\` links instead. Never paste SVG or JSON into the chat.
- \`.html\` opens offline in any browser; \`.svg\` embeds in docs; an editable file
  opens at https://editor.plota.live (Import) or with
  \`npx -y @plota/cli editor <file>\` (\`-o editor.html\`: one file that opens from disk).

## When something fails

- CLI exit 2 (\`plota: … see plota <cmd> --help\`): a wrong flag or value; the
  message names the fix. Exit 1: bad input; fix the line it names and rerun once.
- Mermaid \`pie\`, \`xychart\`, \`quadrantChart\`, \`sankey\`, \`radar\`: use \`plota chart\` /
  \`create_chart\`. \`gantt\`: write a Mermaid \`timeline\`. BPMN: only over MCP
  (\`create_architecture_spec\`, a container per lane); in Mermaid, draw a
  flowchart with one \`subgraph\` per lane. PNG fails without \`sharp\`: hand back \`.svg\` or \`.html\`.
- MCP \`ok:false\`: read \`hint\`, correct the arguments, retry the same one call.
  \`argumentNotes\` lists what was ignored. A \`review\` of rough: simplify the
  source or run its \`next\` tool once, then stop and report the verdict.
- Hosted MCP 401: no token (\`PLOTA_TOKEN\`); switch to the CLI rather than stall.

## Rules

- Keep the user's code and diagrams local; every CLI command runs offline.
- Batch: \`npx -y @plota/cli render docs/diagrams --out-dir build/diagrams -f html\`.
- CI gate: \`npx -y @plota/cli critique 'docs/**/*.mmd' --max-score 1 --fail-on crossings,D7\` exits 1 on a regression.
- Image of a diagram → editable: \`npx -y @plota/cli import-image shot.png -o shot.plota.json\` (local; the model downloads once).

## Repository diagrams

To diagram a whole repository ("diagram this repo", "document the system"),
run the analyzer once instead of writing Mermaid by hand:
\`npx -y @plota/cli analyze . -o docs/architecture --format svg,html\`. It reads
the code, manifests, IaC (Terraform, CDK, CloudFormation/SAM, Serverless,
Pulumi, Bicep, ARM), compose files, Kubernetes manifests, CI workflows and
schemas, and writes every diagram it supports: \`context\` (C4 containers),
\`cloud-aws|azure|gcp\` (real service icons, region/VPC/subnet frames),
\`docker\`, \`k8s\`, \`flow\`, \`sequence\`, \`erd\`, \`ci\`, \`deps\`; each as
\`.diagram.json\` plus the formats asked for, with \`repo-model.json\` (every node
and edge with its file:line evidence) and \`README.md\` (the index).

- \`--kinds cloud,erd\` limits the set; \`--json\` prints the model and each
  diagram's builder call for an agent to read.
- Verify before handing over: spot-check nodes and edges against the
  \`Evidence:\` lines in each diagram's notes. To fix or add something, edit the
  model (\`analyze . --json\` writes it) and redraw with
  \`npx -y @plota/cli analyze --model model.json -o docs/architecture\`; never
  edit the SVG.
- Keep it in sync: run the same analyze line in CI, then
  \`git diff --exit-code -- docs/architecture\` (the output is deterministic).

## Presentations

\`npx -y @plota/cli deck talk.json -o talk.html\` builds a 16:9 deck (one offline HTML
file; \`-o talk.pptx\` an editable PowerPoint with speaker notes; \`-o talk.diagram.json\`
opens in the editor, F5 presents). For any deck, read the full presentation skill first:
https://plota.live/skills/plota-presentation.md (workflow, storytelling, every layout with
measured capacities, and 12 tested deck recipes: pitch, QBR, status, architecture review,
launch, training, research, proposal, postmortem, strategy, talk, executive summary).

1. **Story first**: audience, the decision or action wanted, minutes. Write every slide
   title as a full-sentence assertion ("Checkout errors fell 40% after the queue change",
   not "Errors"); the titles alone must argue the case. One idea per slide, about one
   slide per minute.
2. **Spec**: \`{"theme", "meta": {"title", "footer"}, "slides": [{"layout": "kpis", "kicker",
   "title", ..., "notes": "speaker notes"}]}\` with 26 layouts: cover agenda section
   statement quote metric kpis bullets cards process steps timeline roadmap comparison
   tradeoff table chart dashboard matrix architecture diagram sequence code team image
   closing. Main field per layout: \`points\` (bullets), \`items\` (kpis, cards, agenda), \`steps\`
   (process, steps), \`events\` (timeline), \`people\` (team), \`header\` + \`rows\` (table),
   \`mermaid\` (diagram). A KPI is \`{value, label, note}\`. Start from the closest recipe and replace its facts. An outline
   (\`{"title", "audience", "goal", "points": [...], "next_steps", "cta"}\`, layouts picked
   for you) is fine for a first draft.
3. **Lint**: \`--lint\` (with \`-o\` it writes the file too) must report 0 error(s) and 0 warning(s); OVERFLOW means cut words
   or split the slide, never shrink type. Keep text within each layout's full-size
   capacity (3-6 bullets under 100 chars, 2-5 KPIs, tables up to 8 rows and 6 columns).
4. \`--theme aero|studio|midnight|paper|ember|ocean|mono\`: light themes to read and
   share, midnight or ember for a stage.

- **The company's PowerPoint template** (.pptx/.potx): never imitate it with a theme.
  \`npx -y @plota/cli template import brand.pptx --out brand --skill\` reproduces every
  layout and writes a skill for that brand (\`brand/SKILL.md\`: which layout each spec
  layout lands on, what each placeholder takes, a clean \`example.deck.json\`). Read it, then
  \`npx -y @plota/cli deck talk.json --template brand/template.diagram.json -o talk.pptx\`:
  the .pptx uses the template's own masters and layouts.
- **Brand kit**: \`--brand brand.json\` (colours, chart palette, fonts, logos, footer,
  disclaimer, element styles); a spec may carry a \`"brand"\` patch.

## Charts

\`npx -y @plota/cli chart data.csv --type bar --title "APAC grew fastest" -o chart.html\`
draws a data chart (Apache ECharts) from CSV/TSV or a JSON spec; \`-o\` .html is an
animated page (bars grow, lines draw; \`--story series\` reveals a step per click or →),
.svg / .png / .diagram.json the final frame. Pick the chart from the question: rank → bar
(\`--horizontal\` for long names) or lollipop, change over time → line/area, before/after →
slope, share of a whole (≤ 6 parts) → donut, shares compared → bar \`--percent\`, actual vs
target → bullet, one headline number → kpi, stages → funnel, flows → sankey
(source,target,value rows), hierarchy → treemap, how a total moves → waterfall. Title = the
finding, not the topic; \`--unit %\`; point at it with \`--highlight APAC\`, \`--target 90:Plan\`,
\`--mark max\` or \`--callout "APAC=+42%"\`; \`--preset clean|bold|editorial|minimal\`;
\`--palette vivid\`; \`--still\` for no motion. In a deck: \`{"layout": "chart", "chart": {"type",
"data", "animation"}}\` or \`{"layout": "dashboard", "kpis": [...], "charts": [...]}\`. MCP:
\`create_chart\` takes the same spec (skill \`plota-charts\`).
`;

const DESCRIPTION = 'Draws and edits diagrams (architecture, AWS/Azure/GCP cloud, flowchart, sequence, ERD, state, class, C4, any Mermaid), slide decks (also in a company PowerPoint template) and data charts (CSV to bar, line, pie, sankey…), and hands back files people can open and edit: interactive HTML, SVG/PNG, editable Plota JSON. Use when the user asks to draw, diagram, visualise, sketch, render, edit or review an architecture, a flow or a codebase, to convert Mermaid or a picture of a diagram, or to make a presentation, slides or a chart. Uses the Plota MCP tools when connected (one call per diagram), otherwise the offline CLI npx -y @plota/cli.';

export const SKILL_MD = `---
name: plota
description: ${JSON.stringify(DESCRIPTION)}
license: AGPL-3.0-only
metadata:
  homepage: https://plota.live
---

${BODY}`;

const MARK_START = '<!-- plota:start -->';
const MARK_END = '<!-- plota:end -->';

export type Scope = 'global' | 'project';
interface Target {
  id: string;
  label: string;
  /** file to write for a scope, or null when the agent has no such scope */
  path: (scope: Scope, cwd: string, home: string) => string | null;
  content: (scope: Scope) => string;
  /** append a marked block instead of replacing the file */
  block?: boolean;
}

const expand = (p: string, home: string): string => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);

/** The AGENTS.md block: a pointer, not the whole skill (every agent reads AGENTS.md on every turn). */
const AGENTS_BLOCK = `${MARK_START}\n## Diagrams, decks and charts\n\nUse Plota: with the Plota MCP tools connected, build each diagram in one call (\`render_diagram\`, \`create_architecture_spec\`) with \`export:{path}\`; otherwise write Mermaid and run \`npx -y @plota/cli render <file>.mmd -o <file>.html\` (offline, one file), check it with \`npx -y @plota/cli critique <file>.mmd\`, and never hand-write SVG. Full guide: https://plota.live/skills/plota.md; \`npx -y @plota/cli --help\` lists every command.\n${MARK_END}\n`;

/**
 * Every agent that reads Agent Skills gets the same `plota/SKILL.md`, in the
 * folders src/agents/setup.ts lists for it (each one checked against the
 * agent's own documentation; the URLs are there), plus AGENTS.md for the rest.
 */
export const AGENT_TARGETS: Target[] = [
  ...AGENT_SETUPS.filter((a) => a.skills).map((a): Target => ({
    id: a.id,
    label: a.label,
    content: () => SKILL_MD,
    path: (scope, cwd, home) => {
      const dir = scope === 'global' ? a.skills!.global : a.skills!.project;
      return dir ? join(scope === 'global' ? expand(dir, home) : join(cwd, dir), 'plota', 'SKILL.md') : null;
    },
  })),
  { id: 'agents-md', label: 'AGENTS.md (any agent that reads it)', block: true,
    path: (s, cwd) => (s === 'project' ? join(cwd, 'AGENTS.md') : null),
    content: () => AGENTS_BLOCK },
];

export interface InstallResult { agent: string; path?: string; skipped?: string; unchanged?: boolean; /** another agent in this run writes the same file */ sharedWith?: string }

/**
 * Write the skill for each agent. With `dryRun`, nothing is written and the
 * result lists the files that would be. A file that already holds exactly
 * this text is left alone (`unchanged`), so running twice changes nothing.
 */
export function installSkill(agents: string[], scope: Scope, cwd = process.cwd(), home = homedir(), dryRun = false): InstallResult[] {
  const out: InstallResult[] = [];
  const seen = new Map<string, string>();
  for (const id of agents) {
    const t = AGENT_TARGETS.find((a) => a.id === id);
    if (!t) { out.push({ agent: id, skipped: 'unknown agent' }); continue; }
    const p = t.path(scope, resolve(cwd), home);
    if (!p) { out.push({ agent: id, skipped: `${t.label} has no ${scope === 'global' ? 'user-wide' : 'per-project'} location; ${scope === 'global' ? 'add --project in the repository' : 'drop --project'}` }); continue; }
    const unsafe = scope === 'project' ? symlinkProblem(resolve(cwd), p) : null;
    if (unsafe) { out.push({ agent: id, path: p, skipped: `left unchanged: ${unsafe}` }); continue; }
    const prev = existsSync(p) ? readFileSync(p, 'utf8') : null;
    let next = t.content(scope);
    if (t.block) {
      const re = new RegExp(`${MARK_START}[\\s\\S]*?${MARK_END}\\n?`);
      next = prev === null ? next
        : re.test(prev) ? prev.replace(re, next)
          : prev + (prev && !prev.endsWith('\n\n') ? (prev.endsWith('\n') ? '\n' : '\n\n') : '') + next;
    }
    // two agents can share a folder (e.g. Codex and Antigravity both read .agents/skills)
    if (seen.has(p)) { out.push({ agent: id, path: p, sharedWith: seen.get(p) }); continue; }
    seen.set(p, id);
    if (prev === next) { out.push({ agent: id, path: p, unchanged: true }); continue; }
    if (!dryRun) {
      mkdirSync(dirname(p), { recursive: true });
      // in a repository, a temp file and a rename: never write through a link
      if (scope === 'project') writeFileSafely(p, next);
      else writeFileSync(p, next);
    }
    out.push({ agent: id, path: p });
  }
  return out;
}

/** Agents whose user-wide config folder exists on this machine (for `--agent auto`). */
export function detectAgents(home = homedir()): string[] {
  const has = (...p: string[]): boolean => existsSync(join(home, ...p));
  return [
    has('.claude') && 'claude-code',
    (has('.codex') || has('.agents')) && 'codex',
    (has('.gemini', 'settings.json') || has('.gemini', 'oauth_creds.json')) && 'gemini',
    (has('.gemini', 'config') || has('.gemini', 'antigravity') || has('.gemini', 'antigravity-cli')) && 'antigravity',
    has('.config', 'opencode') && 'opencode',
    has('.cursor') && 'cursor',
    (has('.copilot') || has('.vscode')) && 'copilot',
    has('.codeium', 'windsurf') && 'windsurf',
    has('.config', 'devin') && 'devin',
  ].filter(Boolean) as string[];
}

/** Agents a repository is set up for (its own config folders), for `--project --agent auto`. */
export function detectProjectAgents(cwd = process.cwd()): string[] {
  const has = (...p: string[]): boolean => existsSync(join(cwd, ...p));
  return [
    (has('.claude') || has('CLAUDE.md') || has('.mcp.json')) && 'claude-code',
    has('.cursor') && 'cursor',
    (has('.github', 'copilot-instructions.md') || has('.github', 'instructions') || has('.github', 'skills') || has('.vscode')) && 'copilot',
    has('.windsurf') && 'windsurf',
    has('.devin') && 'devin',
    (has('.gemini') || has('GEMINI.md')) && 'gemini',
    (has('.opencode') || has('opencode.json') || has('opencode.jsonc')) && 'opencode',
    has('.codex') && 'codex',
  ].filter(Boolean) as string[];
}
