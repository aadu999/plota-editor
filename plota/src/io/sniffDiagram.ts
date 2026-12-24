/**
 * Payload sniffing — the one place that decides "what kind of diagram is this
 * blob of text?".
 *
 * Both entry points share it, which is the point: the global paste handler
 * (`src/ui/clipboardDiagram` re-exports this) and the file importer
 * (`src/io/importFile`) can never disagree about what a payload is.
 *
 * It only *classifies*; the readers live in `src/io/import*`. Keeping it
 * dependency-free means the paste handler can decide whether to call
 * `preventDefault()` before any parser is loaded.
 */
export type ClipboardDiagramKind =
  'drawio' | 'lucid' | 'svg' | 'mermaid' | 'plantuml' | 'sql' | 'iac' | 'json' | 'markdown' | 'csv';

export interface ClipboardDiagramPayload {
  kind: ClipboardDiagramKind;
  /** the flavour the reader should be handed */
  text: string;
  /** the html flavour, when it is the one carrying the diagram */
  html?: string;
}

/**
 * Every word Mermaid opens a diagram with.
 *
 * It lists the types this app cannot draw as well as the ones it can, on
 * purpose: a payload classified as `mermaid` reaches `mermaidToDoc`, which
 * refuses it *by name* ("Mermaid \"gantt\" diagrams are not supported yet").
 * Left unclassified, the same paste used to end at "not recognised as a
 * diagram", which no user can turn into a bug report. `flowchart`/`graph` still
 * require a direction word so the English noun "graph" cannot hijack a paste.
 */
const MERMAID_HEADER =
  /^(?:flowchart|graph)\s+[A-Za-z]{2}\b|^(?:sequenceDiagram|mindmap|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|journey|timeline|gantt|pie\b|quadrantChart|gitGraph|C4(?:Context|Container|Component|Dynamic|Deployment)|requirementDiagram|block-beta|xychart-beta|sankey-beta|packet-beta|architecture-beta|zenuml|radar-beta|treemap-beta|xychart(?=[ \t]*(?:horizontal|vertical)?[ \t]*(?:\r?\n|$))|(?:sankey|packet|kanban|treemap)(?=[ \t]*(?:\r?\n|$)))\b/i;
const MERMAID_LINK = /^\s*[A-Za-z_][\w.-]*(?:\s*(?:\[[^\n]*?\]|\([^\n]*?\)|\{[^\n]*?\}))?\s*(?:-->|-.->|==>|-->>|->>)/m;
export const DRAWIO_RE = /<(?:mxGraphModel|mxfile|mxlibrary)\b/i;
export const LUCID_RE = /data-[\w-]*lucid[\w-]*\s*=|lucidchart\.com|lucid\.app|lucid-clipboard/i;

/** Strip a ``` fence, if the whole payload is one. */
export function stripFence(value: string): string {
  const fence = /^```(?:mermaid|plantuml|puml|xml|json|svg|tf|hcl|terraform|yaml|yml|sql|ddl)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(value.trim());
  return fence ? fence[1].trim() : value;
}

export function clipboardDiagramPayload(text: string, html: string): ClipboardDiagramPayload | null {
  const plain = (text ?? '').trim();
  const markup = html ?? '';

  // draw.io ships its XML as text/plain, but some hosts wrap it in html
  if (DRAWIO_RE.test(plain)) return { kind: 'drawio', text: plain, html: markup };
  if (DRAWIO_RE.test(markup)) return { kind: 'drawio', text: markup, html: markup };

  // Lucid ships a structured payload on the text/html flavour
  if (LUCID_RE.test(markup)) return { kind: 'lucid', text: plain, html: markup };

  const svg = markup.match(/<svg[\s\S]*?<\/svg>/i)?.[0] ?? plain.match(/<svg[\s\S]*?<\/svg>/i)?.[0];
  if (svg) return { kind: 'svg', text: svg, html: markup };

  let value = plain;
  const fence = /^```(?:mermaid|plantuml|puml|markdown|md|tf|hcl|terraform|yaml|yml|sql|ddl)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(value);
  if (fence) value = fence[1].trim();
  if (!value) return null;
  if (/@startuml\b/i.test(value)) return { kind: 'plantuml', text: value };
  if (value.startsWith('{')) return { kind: 'json', text: value };

  const withoutFrontmatter = value.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trimStart();
  const first = withoutFrontmatter.split(/\r?\n/, 1)[0].trim();
  if (MERMAID_HEADER.test(first) || MERMAID_LINK.test(withoutFrontmatter)) return { kind: 'mermaid', text: value };
  if (/^\s*CREATE\s+(?:OR\s+REPLACE\s+)?TABLE\b/im.test(value)) return { kind: 'sql', text: value };
  if (/^\s*resource\s+"[a-z0-9_]+"/im.test(value) || (/^\s*services\s*:/im.test(value) && /\b(?:image|build|ports|depends_on)\s*:/im.test(value))) {
    return { kind: 'iac', text: value };
  }
  // a CSV / TSV table of numbers (a spreadsheet copy) becomes a chart
  if (looksLikeChartData(value)) return { kind: 'csv', text: value };
  // last, and deliberately the strictest test in this file: indented Markdown
  // is what people paste when they are *not* pasting a diagram
  if (looksLikeMarkdownMindmap(value)) return { kind: 'markdown', text: value };
  return null;
}

// ═════════════════════════════════════════════════ markdown mind maps

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/;
const TABLE_RULE = /^\s*\|?[\s:-]*\|[\s:|-]*$/;

/** Content lines, with `---` front matter and ``` fences removed. */
export function outlineBody(text: string): string[] {
  let lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
    if (close > 0) lines = lines.slice(close + 1);
  }
  const out: string[] = [];
  let fenced = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; continue; }
    if (!fenced) out.push(l);
  }
  return out;
}

export interface OutlineStats {
  /** lines that are a heading or a list item */
  outline: number;
  /** non-blank lines, fenced code and front matter excluded */
  lines: number;
  /** distinct nesting levels the outline lines occupy */
  levels: number;
  table: boolean;
}

/**
 * How outline-shaped is this Markdown?
 *
 * Separated from the verdict so the numbers can be asserted directly. Measured
 * on `tests/mermaidCorpus.mjs`: the markmap editor's own default document is 12
 * outline lines of 13 at 5 levels, a headings-only map 7 of 7 at 3, a
 * bullets-only outline 7 of 7 at 3 — against 0 of 2 for a plain paragraph, 1 of
 * 5 for a `# heading` over a table and 1 of 3 for a `# heading` over prose.
 */
export function outlineStats(text: string): OutlineStats {
  let outline = 0;
  let lines = 0;
  let table = false;
  const levels = new Set<number>();
  let heading = 0;
  for (const raw of outlineBody(text)) {
    if (!raw.trim()) continue;
    lines++;
    if (raw.includes('|') && TABLE_RULE.test(raw)) table = true;
    const h = HEADING.exec(raw.trim());
    if (h) { outline++; heading = h[1].length; levels.add(heading); continue; }
    const b = BULLET.exec(raw);
    if (b) { outline++; levels.add(heading * 100 + Math.floor(b[1].replace(/\t/g, '  ').length / 2) + 1); }
  }
  return { outline, lines, levels: levels.size, table };
}

/**
 * Is this pasted Markdown a mind map (the markmap editor's clipboard flavour)?
 *
 * Three conditions, each earning its place against a measured negative:
 *
 *   • ≥ 3 outline lines — `# Release notes` over two paragraphs has 1.
 *   • ≥ 2 distinct nesting levels — a flat shopping list is a list, not a map.
 *   • ≥ 60 % of the non-blank lines are outline lines, and no table rule —
 *     this rejects a heading over prose (33 %) and a heading over a Markdown
 *     table (20 %), while the markmap default document, which does carry a
 *     prose sentence of its own, sits at 92 %.
 *
 * Deliberately conservative: a false positive silently turns someone's pasted
 * notes into shapes, which is worse than a paste that does nothing.
 */
export function looksLikeMarkdownMindmap(text: string): boolean {
  const s = outlineStats(text);
  if (s.table) return false;
  if (s.outline < 3 || s.levels < 2) return false;
  return s.outline / Math.max(1, s.lines) >= 0.6;
}
import { looksLikeChartData } from '../chart/data.ts';
