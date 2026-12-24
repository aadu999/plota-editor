/**
 * Copilot requests that are actions rather than document edits. They are not
 * ops — an op edits one Doc; these download a file or add pages — so the
 * copilot recognises them before planning. Pure, so it is testable headless.
 */
import type { ExportFormat } from '../io/index.ts';

const MERMAID_HEAD = /^\s*(?:---[\s\S]*?---\s*)?(?:flowchart|graph)\b/im;
const EXPORT_WORDS: [RegExp, ExportFormat][] = [
  [/\bsvg\b/i, 'svg'], [/\bpng\b|\bimage\b/i, 'png'], [/\bpdf\b/i, 'pdf'],
  [/\bdraw\.?io\b|\bdiagrams\.net\b/i, 'drawio'], [/\bmermaid\b/i, 'mermaid'], [/\bjson\b/i, 'json'],
];

/**
 * The copilot requests that are actions rather than edits: "export as PNG",
 * "download the svg", or Mermaid source with "overview" / "split" / "detail
 * pages" in the request. Anything else returns null and goes to the planner.
 * Exported for tests.
 */
export function directIntent(text: string):
  | { kind: 'export'; format: ExportFormat }
  | { kind: 'mermaid-views'; source: string }
  | { kind: 'review'; improve: boolean }
  | null {
  const firstLine = text.split('\n')[0];
  if (/^\s*(?:please\s+)?(?:export|download|save)\b/i.test(firstLine) && firstLine.length < 120) {
    const hit = EXPORT_WORDS.find(([re]) => re.test(firstLine));
    return { kind: 'export', format: hit ? hit[1] : 'dialog' };
  }
  const m = MERMAID_HEAD.exec(text);
  if (m && /\b(overview|split|detail pages?|per section|views)\b/i.test(text.slice(0, m.index) + firstLine)) {
    return { kind: 'mermaid-views', source: text.slice(m.index).trim() };
  }
  // the quality ruler: "explain this layout", "how good is the layout", "improve the layout"
  if (firstLine.length < 120 && !MERMAID_HEAD.test(text)) {
    const explain = /\b(?:explain|review|rate|score|grade|assess|evaluate|judge)\b[^.?!\n]{0,40}\b(?:layout|diagram|drawing|chart|routing)\b/i.test(firstLine)
      || /\bhow\s+(?:good|clean|messy|readable|tidy)\s+is\s+(?:this|the|my)\s+(?:layout|diagram|drawing|chart)\b/i.test(firstLine)
      || /\bwhy\s+(?:is|does)\s+(?:this|the|my)\s+(?:layout|diagram|drawing|chart)\b[^.?!\n]{0,30}\b(?:messy|bad|ugly|cluttered|confusing|hard to read)\b/i.test(firstLine)
      || /\b(?:layout|review)\s+score\b/i.test(firstLine);
    if (explain) return { kind: 'review', improve: false };
    if (/^\s*(?:please\s+)?(?:improve|better|fix|clean\s*up|tidy)\b[^.?!\n]{0,30}\b(?:the\s+|this\s+|my\s+)?layout\b/i.test(firstLine)) return { kind: 'review', improve: true };
  }
  return null;
}
